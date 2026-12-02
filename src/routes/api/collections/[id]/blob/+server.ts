import type { RequestHandler } from './$types';
import { apiError, checkSameOrigin } from '$lib/server/api';
import { checkRateLimit } from '$lib/server/rate-limit';
import { requireMembership, isEntitled } from '$lib/server/collections';
import { b64urlEncode, b64urlDecode } from '$lib/base64url';

// Same AES-GCM wire format as api/sync/blob: [iv 12B][ciphertext], with the
// 16B GCM tag present even for empty plaintext.
const MIN_BYTES = 12 + 16;
const MAX_BYTES = 2 * 1024 * 1024;

const GET_LIMIT = { max: 60, windowSeconds: 300 };
// Deliberately higher than sync/blob's 30: that limit assumes one person's
// devices, which rarely write at once. A shared collection has several people
// writing concurrently, and 409-retries draw on the same budget — hitting 429
// during a shared watch night would be an unforced error. Revisit alongside
// the merge work in #188, which may reduce write frequency instead.
const PUT_LIMIT = { max: 60, windowSeconds: 300 };

// The blob format the writer speaks (#336). Every app version before this
// header existed writes format 1, so a missing header means 1. The ceiling is
// only a sanity bound on a hand-built request, not a statement about the
// current format.
const MAX_FORMAT = 1000;

interface CollectionBlobRow {
	blob: string;
	version: number;
	dek_version: number;
	updated_at: string;
}

export const GET: RequestHandler = async ({ params, platform, locals }) => {
	const user = locals.user;
	if (!user) return apiError(401, 'Sign in required');

	const db = platform?.env?.DB;
	if (!db) return apiError(503, 'Collections unavailable');

	const allowed = await checkRateLimit(
		`coll-blob-get:${user.id}`,
		GET_LIMIT.max,
		GET_LIMIT.windowSeconds
	);
	if (!allowed) return apiError(429, 'Too many requests');

	// Authentication is the easy half; this is the half that matters. A valid
	// session does not authorise an arbitrary collection id. Null covers
	// "no such collection", "never a member", and "removed" alike, and all
	// three must render identically — see requireMembership's contract.
	const membership = await requireMembership(db, params.id, user.id);
	if (!membership) return apiError(404, 'Not found');

	// Reads are not entitlement-gated (see api/sync/blob GET).
	const row = await db
		.prepare(
			'SELECT blob, version, dek_version, updated_at FROM collection_blobs WHERE collection_id = ?'
		)
		.bind(params.id)
		.first<CollectionBlobRow>();

	if (!row) {
		return new Response(null, {
			status: 200,
			headers: {
				'X-Sync-Version': '0',
				'X-Collection-Dek-Version': String(membership.collectionDekVersion)
			}
		});
	}

	return new Response(b64urlDecode(row.blob), {
		headers: {
			'Content-Type': 'application/octet-stream',
			'X-Content-Type-Options': 'nosniff',
			'Content-Disposition': 'attachment',
			'X-Sync-Version': String(row.version),
			// Lets the client tell "encrypted under a generation I don't hold"
			// (re-fetch my wrapped key) from "corrupt" — without it, a partial
			// key rotation surfaces to the user as data loss.
			'X-Collection-Dek-Version': String(row.dek_version),
			'X-Sync-Updated-At': row.updated_at
		}
	});
};

export const PUT: RequestHandler = async ({ request, params, url, platform, locals }) => {
	const originError = checkSameOrigin(request);
	if (originError) return originError;

	const user = locals.user;
	if (!user) return apiError(401, 'Sign in required');

	const db = platform?.env?.DB;
	if (!db) return apiError(503, 'Collections unavailable');

	const allowed = await checkRateLimit(
		`coll-blob-put:${user.id}`,
		PUT_LIMIT.max,
		PUT_LIMIT.windowSeconds
	);
	if (!allowed) return apiError(429, 'Too many requests');

	const membership = await requireMembership(db, params.id, user.id);
	if (!membership) return apiError(404, 'Not found');
	if (membership.deletedAt) return apiError(410, 'This list was deleted');

	// Read-only fallback for an unentitled member (decided on #187): they keep
	// seeing the collection — the GET above is ungated — but cannot write to
	// it. Entitlement is per-account, so an entitled member keeps writing even
	// if the collection's owner has lapsed.
	if (!(await isEntitled(db, user.id))) {
		return apiError(402, 'Writing to collections requires an active subscription');
	}

	// A client holding a stale wrapped key would otherwise encrypt under the
	// old generation and overwrite the blob with something the other members
	// can't read. Refuse, and tell it to re-fetch.
	if (membership.memberDekVersion !== membership.collectionDekVersion) {
		return apiError(409, 'Key rotated — re-fetch your collection key and retry');
	}

	// Which blob format is this writer on? A missing header is format 1: every
	// app in use before this guard existed.
	const formatHeader = request.headers.get('X-Collection-Format');
	const format = formatHeader === null ? 1 : Number(formatHeader);
	if (!Number.isInteger(format) || format < 1 || format > MAX_FORMAT) {
		return apiError(400, 'Invalid collection format');
	}

	const expectedVersionParam = url.searchParams.get('version');
	const expectedVersion = Number(expectedVersionParam);
	if (!expectedVersionParam || !Number.isInteger(expectedVersion) || expectedVersion < 0) {
		return apiError(400, 'Missing or invalid version');
	}

	const body = await request.arrayBuffer();
	if (body.byteLength < MIN_BYTES) return apiError(400, 'Payload too small to be valid');
	if (body.byteLength > MAX_BYTES) return apiError(413, 'Payload too large');

	const blob = b64urlEncode(new Uint8Array(body) as Uint8Array<ArrayBuffer>);

	// Two preconditions baked into ON CONFLICT, so neither can race: the version
	// (a concurrent write bumps it, the WHERE fails, RETURNING yields no row —
	// the 409 signal), and the format (a writer below the list's min_format
	// must not overwrite fields it would strip — #336). A successful write also
	// raises min_format to this writer's, in the same statement, so the first
	// newer-format write locks older writers out. `version` starts at 1, so a
	// first-ever push must pass ?version=0.
	const result = await db
		.prepare(
			`INSERT INTO collection_blobs (collection_id, blob, version, dek_version, min_format)
			 VALUES (?, ?, 1, ?, ?)
			 ON CONFLICT(collection_id) DO UPDATE SET
			   blob = excluded.blob,
			   version = collection_blobs.version + 1,
			   dek_version = excluded.dek_version,
			   min_format = MAX(collection_blobs.min_format, excluded.min_format),
			   updated_at = datetime('now')
			 WHERE collection_blobs.version = ?
			   AND collection_blobs.min_format <= excluded.min_format
			 RETURNING version`
		)
		.bind(params.id, blob, membership.collectionDekVersion, format, expectedVersion)
		.first<{ version: number }>();

	if (!result) {
		// Same "no row" for both failed preconditions, so ask which one it was.
		// 426, never 409: builds in use today retry a 409 until they give up,
		// whereas any other status stops them at once with their write refused
		// and nothing lost.
		const current = await db
			.prepare('SELECT min_format FROM collection_blobs WHERE collection_id = ?')
			.bind(params.id)
			.first<{ min_format: number }>();
		if (current && current.min_format > format) {
			return new Response(
				JSON.stringify({
					error: 'This list was updated by a newer version of Queuest. Reload to keep editing it.'
				}),
				{
					status: 426,
					headers: {
						'Content-Type': 'application/json',
						'X-Collection-Min-Format': String(current.min_format)
					}
				}
			);
		}
		return apiError(409, 'Version conflict — re-fetch and retry');
	}

	return Response.json({
		version: result.version,
		dekVersion: membership.collectionDekVersion
	});
};
