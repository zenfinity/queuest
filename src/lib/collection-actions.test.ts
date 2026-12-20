import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';
import { generateKeypair, importPrivateKey, generateShareKey } from './crypto';
import { setUserPrivateKey, setSyncDek, clearUserPrivateKey } from './db';
import { importDek } from './crypto';
import { COLLECTION_FORMAT, type CollectionItem } from './collection-sync';
import { expectJsonRequest } from './test-fixtures';
import { disableSync, getSyncStatus } from './sync';

vi.mock('./keypair', () => ({ ensureKeypair: vi.fn() }));
import { ensureKeypair } from './keypair';
import {
	createCollection,
	createInvite,
	listInvites,
	revokeInvite,
	removeMemberAndRotate,
	joinCollection,
	promoteCollection,
	loadCollectionItems,
	toggleCollectionWatched,
	setCollectionSeasons,
	setCollectionEpisode,
	setCollectionWatchedMany,
	setCollectionWatchState,
	removeItemsFromSharedCollection,
	markSharedInLibrary,
	setCollectionInLibrary,
	renameSharedCollection,
	setSharedCollectionColor,
	addItemsToSharedCollection,
	removeItemFromSharedCollection,
	requestRemoval,
	withdrawRemovalRequest,
	keepRequestedTitle,
	setMyBallot,
	listCollections,
	leaveSharedCollection,
	keepTitlesAsPersonalList,
	takeDemotedListNotices
} from './collection-actions';

const noop = { setBusy: () => {}, setError: () => {} };
function capture() {
	let error = '';
	return { deps: { setBusy: () => {}, setError: (e: string) => (error = e) }, err: () => error };
}

const ALICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BOB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CAROL = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const COLL = '11111111-1111-4111-8111-111111111111';

let alice: Awaited<ReturnType<typeof generateKeypair>>;
let collectionDek: string;
let aliceWrapped: string;

beforeEach(async () => {
	vi.restoreAllMocks();
	alice = await generateKeypair();
	collectionDek = await generateShareKey();
	const { wrapKeyForMember } = await import('./crypto');
	aliceWrapped = await wrapKeyForMember(collectionDek, alice.publicKey);

	await setUserPrivateKey(await importPrivateKey(alice.privateKeyPkcs8));
	await setSyncDek(await importDek(await generateShareKey(), false));
	vi.mocked(ensureKeypair).mockResolvedValue(alice.publicKey);

	// promoteCollection writes real tombstones, so each test needs a clean store.
	const { replaceAll } = await import('./db');
	await replaceAll([], { silent: true });
});

function collection(over = {}) {
	return {
		id: COLL,
		name: 'Date night',
		color: null as string | null,
		ownerUserId: ALICE,
		role: 'owner' as const,
		wrappedKey: aliceWrapped,
		dekVersion: 1,
		memberDekVersion: 1,
		...over
	};
}

describe('createCollection', () => {
	it('POSTs the name and a wrapped copy of the key, never the key itself', async () => {
		const fetchMock = vi.fn(async (..._args: unknown[]) =>
			Response.json({
				id: COLL,
				name: 'Date night',
				ownerUserId: ALICE,
				role: 'owner',
				wrappedKey: aliceWrapped,
				dekVersion: 1,
				memberDekVersion: 1
			})
		);
		vi.stubGlobal('fetch', fetchMock);

		const created = await createCollection('Date night', noop);

		expect(created?.id).toBe(COLL);
		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(url).toBe('/api/collections');
		const body = expectJsonRequest(init, 'POST') as { name: string; wrappedKey: string };
		expect(Object.keys(body).sort()).toEqual(['name', 'wrappedKey']);
		expect(body.name).toBe('Date night');
		expect(body.wrappedKey).toBeTruthy();
	});
});

describe('the JSON requests go out through the session-aware fetch (#386)', () => {
	// Each of these sends a JSON body; the server answering one with 401 must flag
	// the expired sign-in, as it does for the shared-list reads. (The sign-in and
	// sign-up calls deliberately do not: there a 401 is a wrong passphrase.)
	const sites: [string, () => Promise<unknown>][] = [
		['createCollection', () => createCollection('x', noop)],
		['promoteCollection', () => promoteCollection('x', [], noop)],
		['joinCollection', () => joinCollection('tok', collectionDek, noop)],
		['removeMemberAndRotate', () => removeMemberAndRotate(collection(), BOB, noop)],
		['renameSharedCollection', () => renameSharedCollection(collection(), 'y', noop)],
		['setSharedCollectionColor', () => setSharedCollectionColor(collection(), '#22c55e', noop)]
	];

	it.each(sites)('%s', async (_name, run) => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				// Only the request with a JSON body is refused; what it needs first is answered.
				if (typeof init?.body === 'string') return new Response(null, { status: 401 });
				if (String(url).endsWith('/members')) {
					return Response.json({
						members: [
							{
								userId: ALICE,
								email: 'a@x.com',
								role: 'owner',
								publicKey: alice.publicKey,
								dekVersion: 1,
								joinedAt: ''
							},
							{
								userId: BOB,
								email: 'b@x.com',
								role: 'member',
								publicKey: alice.publicKey,
								dekVersion: 1,
								joinedAt: ''
							}
						]
					});
				}
				if (String(url).endsWith('/blob')) return new Response(null, { status: 200 });
				return Response.json({});
			})
		);
		try {
			await run();
			await vi.waitFor(() => expect(getSyncStatus().sessionExpired).toBe(true));
		} finally {
			await disableSync();
		}
	});
});

describe('createInvite', () => {
	it('puts the collection key in the fragment, never in the request', async () => {
		const fetchMock = vi.fn(async (..._args: unknown[]) =>
			Response.json({ token: 'tok123', id: 'h', expiresAt: 'x' })
		);
		vi.stubGlobal('fetch', fetchMock);

		const link = await createInvite(collection(), 'https://queuest.app', noop);

		expect(link).toBe(`https://queuest.app/lists/join/tok123#${collectionDek}`);

		// The key must appear only after the '#'. Anything before it would be
		// sent to the server on the next navigation.
		const [, hash] = (link as string).split('#');
		expect(hash).toBe(collectionDek);
		expect((link as string).split('#')[0]).not.toContain(collectionDek);

		// And it must not have been in the POST body either.
		const body = fetchMock.mock.calls[0]?.[1];
		expect(JSON.stringify(body ?? {})).not.toContain(collectionDek);
	});
});

describe('listInvites', () => {
	it('GETs the collection invites endpoint and returns the outstanding invites', async () => {
		const invites = [
			{ id: 'h1', createdAt: '2026-01-01T00:00:00.000Z', expiresAt: '2026-01-08T00:00:00.000Z' }
		];
		const fetchMock = vi.fn(async (..._args: unknown[]) => Response.json({ invites }));
		vi.stubGlobal('fetch', fetchMock);

		const result = await listInvites(COLL, noop);

		expect(result).toEqual(invites);
		expect(fetchMock.mock.calls[0][0]).toBe(`/api/collections/${COLL}/invites`);
	});

	it('reports the error and returns an empty list on failure', async () => {
		const fetchMock = vi.fn(async (..._args: unknown[]) =>
			Response.json({ error: 'Only the owner can manage invites' }, { status: 403 })
		);
		vi.stubGlobal('fetch', fetchMock);
		const { deps, err } = capture();

		const result = await listInvites(COLL, deps);

		expect(result).toEqual([]);
		expect(err()).toBe('Only the owner can manage invites');
	});
});

describe('revokeInvite', () => {
	it('DELETEs the invite by id, scoped to the collection', async () => {
		const fetchMock = vi.fn(async (..._args: unknown[]) => Response.json({ revoked: true }));
		vi.stubGlobal('fetch', fetchMock);

		const ok = await revokeInvite(COLL, 'h1', noop);

		expect(ok).toBe(true);
		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(url).toBe(`/api/collections/${COLL}/invites?id=h1`);
		expect(init.method).toBe('DELETE');
	});

	it('reports the error and returns false on failure', async () => {
		const fetchMock = vi.fn(async (..._args: unknown[]) =>
			Response.json({ error: 'Not found' }, { status: 404 })
		);
		vi.stubGlobal('fetch', fetchMock);
		const { deps, err } = capture();

		const ok = await revokeInvite(COLL, 'h1', deps);

		expect(ok).toBe(false);
		expect(err()).toBe('Not found');
	});
});

describe('joinCollection', () => {
	it('sends only a wrapped copy of the key, never the key itself', async () => {
		const fetchMock = vi.fn(async (..._args: unknown[]) => Response.json({ collectionId: COLL }));
		vi.stubGlobal('fetch', fetchMock);

		await joinCollection('tok', collectionDek, noop);

		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(url).toBe('/api/collections/invites/tok');
		const sent = String(init.body);
		expect(sent).not.toContain(collectionDek);
		const body = expectJsonRequest(init, 'POST') as { wrappedKey: string };
		expect(Object.keys(body)).toEqual(['wrappedKey']);
		expect(body.wrappedKey).toBeTruthy();
	});
});

describe('removeMemberAndRotate', () => {
	function stubFetch(members: { userId: string; email: string; publicKey: string | null }[]) {
		return vi.fn(async (url: string, init?: RequestInit) => {
			if (String(url).endsWith('/members') && (!init || init.method !== 'DELETE')) {
				return Response.json({
					members: members.map((m) => ({ ...m, role: 'member', dekVersion: 1, joinedAt: '' }))
				});
			}
			if (String(url).endsWith('/blob')) return new Response(null, { status: 200 });
			return Response.json({ removed: BOB, dekVersion: 2 });
		});
	}

	it('re-keys every remaining member, including the owner doing the removal', async () => {
		const carol = await generateKeypair();
		const fetchMock = stubFetch([
			{ userId: ALICE, email: 'a@x.com', publicKey: alice.publicKey },
			{ userId: BOB, email: 'b@x.com', publicKey: (await generateKeypair()).publicKey },
			{ userId: CAROL, email: 'c@x.com', publicKey: carol.publicKey }
		]);
		vi.stubGlobal('fetch', fetchMock);

		expect(await removeMemberAndRotate(collection(), BOB, noop)).toBe(true);

		const del = fetchMock.mock.calls.find((c) => (c[1] as RequestInit)?.method === 'DELETE');
		const body = expectJsonRequest(del![1] as RequestInit, 'DELETE') as {
			userId: string;
			blob: unknown;
			wrappedKeys: Record<string, string>;
		};
		expect(del![0]).toBe(`/api/collections/${COLL}/members`);
		expect(Object.keys(body).sort()).toEqual(['blob', 'userId', 'wrappedKeys']);

		expect(Object.keys(body.wrappedKeys).sort()).toEqual([ALICE, CAROL].sort());
		expect(body.wrappedKeys[BOB]).toBeUndefined();
		expect(body.userId).toBe(BOB);
		// The new key is genuinely new, and is never sent unwrapped.
		expect(JSON.stringify(body)).not.toContain(collectionDek);
	});

	// A member with no published public key cannot be re-keyed. Rotating anyway
	// would lock them out permanently with no way back, so refuse up front.
	it('refuses to rotate when a remaining member has no public key', async () => {
		const fetchMock = stubFetch([
			{ userId: ALICE, email: 'a@x.com', publicKey: alice.publicKey },
			{ userId: BOB, email: 'b@x.com', publicKey: 'pk' },
			{ userId: CAROL, email: 'carol@x.com', publicKey: null }
		]);
		vi.stubGlobal('fetch', fetchMock);

		const c = capture();
		expect(await removeMemberAndRotate(collection(), BOB, c.deps)).toBe(false);
		expect(c.err()).toContain('carol@x.com');
		expect(fetchMock.mock.calls.some((x) => (x[1] as RequestInit)?.method === 'DELETE')).toBe(
			false
		);
	});

	it('surfaces a clear error when the device has no private key', async () => {
		await clearUserPrivateKey();
		vi.stubGlobal(
			'fetch',
			stubFetch([{ userId: ALICE, email: 'a@x.com', publicKey: alice.publicKey }])
		);

		const c = capture();
		expect(await removeMemberAndRotate(collection(), BOB, c.deps)).toBe(false);
		expect(c.err()).toMatch(/account key|sign in/i);
	});
});

describe('promoteCollection', () => {
	const dbMod = () => import('./db');

	/** Fake server: POST /api/collections mints one, then blob GET/PUT round-trip. */
	function stubPromoteFetch(opts: { failBlobPut?: boolean } = {}) {
		let version = 0;
		let stored: ArrayBuffer | null = null;
		const mock = vi.fn(async (url: string, init?: RequestInit) => {
			const u = String(url);
			if (u === '/api/collections' && init?.method === 'POST') {
				return Response.json({
					id: COLL,
					name: JSON.parse(String(init.body)).name,
					ownerUserId: ALICE,
					role: 'owner',
					wrappedKey: JSON.parse(String(init.body)).wrappedKey,
					dekVersion: 1,
					memberDekVersion: 1
				});
			}
			if (u.includes('/blob') && (!init || init.method === undefined)) {
				return new Response(stored ?? new ArrayBuffer(0), {
					status: 200,
					headers: {
						'X-Sync-Version': String(version),
						'X-Collection-Dek-Version': '1'
					}
				});
			}
			if (u.includes('/blob') && init?.method === 'PUT') {
				if (opts.failBlobPut) return new Response('nope', { status: 500 });
				stored = await new Response(init.body as BodyInit).arrayBuffer();
				version++;
				return Response.json({ version });
			}
			throw new Error(`unexpected request: ${u}`);
		});
		return { mock, seeded: () => stored };
	}

	async function seedLocal(entries: { tmdb_id: number; queue_tag: string | null }[]) {
		const { addItem } = await dbMod();
		for (const e of entries) {
			await addItem({
				tmdb_id: e.tmdb_id,
				media_type: 'movie',
				title: `Title ${e.tmdb_id}`,
				poster_path: null,
				overview: null,
				providers: [],
				runtime_minutes: 100,
				seasons: [],
				watched_seasons: [],
				queue_tags: e.queue_tag ? { [e.queue_tag]: { at: '2024-01-01T00:00:00.000Z' } } : undefined
			} as never);
		}
		const { getAll } = await dbMod();
		return getAll();
	}

	async function decryptSeeded(bytes: ArrayBuffer, wrappedKey: string) {
		const { unwrapKeyForMember, importDek, decryptBytesWithDek } = await import('./crypto');
		const priv = await importPrivateKey(alice.privateKeyPkcs8);
		const dek = await importDek(await unwrapKeyForMember(wrappedKey, priv), false);
		const { gunzip } = await import('./gzip');
		const plain = await decryptBytesWithDek(bytes, dek);
		return JSON.parse(new TextDecoder().decode(await gunzip(plain))) as {
			items: {
				tmdb_id: number;
				watch: Record<string, string>;
				added_by_account_id: string;
				notes?: string;
				in_library?: Record<string, string>;
				in_library_at?: string | null;
			}[];
		};
	}

	it('seeds only the tagged items, attributed to the promoter', async () => {
		const items = await seedLocal([
			{ tmdb_id: 1, queue_tag: 'Date night' },
			{ tmdb_id: 2, queue_tag: 'Date night' },
			{ tmdb_id: 3, queue_tag: 'Solo' },
			{ tmdb_id: 4, queue_tag: null }
		]);
		const { mock, seeded } = stubPromoteFetch();
		vi.stubGlobal('fetch', mock);

		const created = await promoteCollection('Date night', items, noop);
		expect(created?.name).toBe('Date night');

		// The list is created with its name and a wrapped key: one JSON request.
		const post = mock.mock.calls.find(
			([u, i]) => u === '/api/collections' && (i as RequestInit | undefined)?.method === 'POST'
		);
		const sent = expectJsonRequest(post![1] as RequestInit, 'POST') as {
			name: string;
			wrappedKey: string;
		};
		expect(Object.keys(sent).sort()).toEqual(['name', 'wrappedKey']);
		expect(sent.name).toBe('Date night');

		const { items: blob } = await decryptSeeded(seeded()!, created!.wrappedKey);
		expect(blob.map((i) => i.tmdb_id).sort()).toEqual([1, 2]);
		expect(blob.every((i) => i.added_by_account_id === ALICE)).toBe(true);
	});

	it("turns a personal media-server mark into the promoter's in_library entry", async () => {
		const seeded = await seedLocal([
			{ tmdb_id: 1, queue_tag: 'Date night' },
			{ tmdb_id: 2, queue_tag: 'Date night' }
		]);
		const db = await dbMod();
		await db.setInLibrary(seeded.find((i) => i.tmdb_id === 1)!.id, true);
		const items = await db.getAll();
		const { mock, seeded: blobOf } = stubPromoteFetch();
		vi.stubGlobal('fetch', mock);

		const created = await promoteCollection('Date night', items, noop);

		const { items: blob } = await decryptSeeded(blobOf()!, created!.wrappedKey);
		const one = blob.find((i) => i.tmdb_id === 1)!;
		const two = blob.find((i) => i.tmdb_id === 2)!;
		expect(Object.keys(one.in_library ?? {})).toEqual([ALICE]);
		expect(one.in_library_at).toBeUndefined();
		expect(two.in_library).toBeUndefined();
	});

	it('turns personal season progress into the list’s own season state, not the group array or a per-member entry (#329, #342)', async () => {
		const seeded = await seedLocal([{ tmdb_id: 1, queue_tag: 'Date night' }]);
		const db = await dbMod();
		await db.updateShowProgress(seeded[0].id, [2, 1]);
		const items = await db.getAll();
		const stamp = items[0].watched_seasons_at;
		const { mock, seeded: blobOf } = stubPromoteFetch();
		vi.stubGlobal('fetch', mock);

		const created = await promoteCollection('Date night', items, noop);

		const { items: blob } = await decryptSeeded(blobOf()!, created!.wrappedKey);
		const one = blob[0] as unknown as {
			watched_seasons: number[];
			season_watch?: unknown;
			shared_seasons?: { seasons: number[]; at: string };
		};
		expect(one.watched_seasons).toEqual([]);
		expect(one.season_watch).toBeUndefined();
		expect(one.shared_seasons).toEqual({ seasons: [1, 2], at: stamp });
	});

	// #274: promotion is additive now, not a move — the personal copy stays
	// exactly where it was, since under one-row-per-title there's nothing
	// membership-shaped left to remove.
	it('leaves the promoted items in the personal queue, alongside the rest', async () => {
		const items = await seedLocal([
			{ tmdb_id: 10, queue_tag: 'Date night' },
			{ tmdb_id: 11, queue_tag: 'Solo' }
		]);
		vi.stubGlobal('fetch', stubPromoteFetch().mock);

		await promoteCollection('Date night', items, noop);

		const { getAll } = await dbMod();
		const left = await getAll();
		expect(left.map((i) => i.tmdb_id).sort()).toEqual([10, 11]);
	});

	// The whole point of writing the blob first: a failure must not eat titles.
	it('leaves the personal collection intact when the blob write fails', async () => {
		const items = await seedLocal([{ tmdb_id: 20, queue_tag: 'Date night' }]);
		vi.stubGlobal('fetch', stubPromoteFetch({ failBlobPut: true }).mock);

		const c = capture();
		expect(await promoteCollection('Date night', items, c.deps)).toBeNull();
		expect(c.err()).toBeTruthy();

		const { getAll } = await dbMod();
		expect((await getAll()).map((i) => i.tmdb_id)).toEqual([20]);
	});

	it('carries a watched title across as the list’s watched state, with its time (#342)', async () => {
		const items = await seedLocal([{ tmdb_id: 30, queue_tag: 'Date night' }]);
		const { setWatched } = await dbMod();
		await setWatched(items[0].id, true);
		const { getAll } = await dbMod();
		const row = (await getAll())[0];

		const { mock, seeded } = stubPromoteFetch();
		vi.stubGlobal('fetch', mock);
		const created = await promoteCollection('Date night', await getAll(), noop);

		const { items: blob } = await decryptSeeded(seeded()!, created!.wrappedKey);
		expect((blob[0] as CollectionItem).shared_watch).toEqual({
			watched: true,
			at: row.watched_state_at
		});
		expect(blob[0].watch).toBeUndefined();
	});

	it('does not mark an unwatched title watched on the new list', async () => {
		await seedLocal([{ tmdb_id: 31, queue_tag: 'Date night' }]);
		const { getAll } = await dbMod();

		const { mock, seeded } = stubPromoteFetch();
		vi.stubGlobal('fetch', mock);
		const created = await promoteCollection('Date night', await getAll(), noop);

		const { items: blob } = await decryptSeeded(seeded()!, created!.wrappedKey);
		expect((blob[0] as CollectionItem).shared_watch).toBeUndefined();
	});

	// #342: a queue row's state-change stamps describe the row, not the shared
	// item, and the list's blob is read by builds that predate them.
	it("does not carry the queue row's state-change stamps into the shared blob", async () => {
		const items = await seedLocal([{ tmdb_id: 41, queue_tag: 'Date night' }]);
		const { setWatched, updateShowProgress, getAll } = await dbMod();
		await setWatched(items[0].id, true);
		await updateShowProgress(items[0].id, [1]);
		const stamped = (await getAll())[0];
		expect(stamped.watched_state_at).toBeDefined();
		expect(stamped.watched_seasons_at).toBeDefined();

		const { mock, seeded } = stubPromoteFetch();
		vi.stubGlobal('fetch', mock);
		const created = await promoteCollection('Date night', await getAll(), noop);

		const { items: blob } = await decryptSeeded(seeded()!, created!.wrappedKey);
		expect(blob[0]).not.toHaveProperty('watched_state_at');
		expect(blob[0]).not.toHaveProperty('watched_seasons_at');
	});

	it("turns the queue row's place inside a season into the list's own (#134)", async () => {
		const items = await seedLocal([{ tmdb_id: 42, queue_tag: 'Date night' }]);
		const { setEpisodeProgress, getAll } = await dbMod();
		await setEpisodeProgress(items[0].id, 2, 4);
		const stamped = (await getAll())[0];
		expect(stamped.current_episode_at).toBeDefined();

		const { mock, seeded } = stubPromoteFetch();
		vi.stubGlobal('fetch', mock);
		const created = await promoteCollection('Date night', await getAll(), noop);

		const { items: blob } = await decryptSeeded(seeded()!, created!.wrappedKey);
		// The pair and its stamp are the row's own; the list gets one value, one stamp.
		expect(blob[0]).not.toHaveProperty('current_season');
		expect(blob[0]).not.toHaveProperty('current_episode');
		expect(blob[0]).not.toHaveProperty('current_episode_at');
		expect((blob[0] as { shared_episode?: unknown }).shared_episode).toEqual({
			season: 2,
			episode: 4,
			at: stamped.current_episode_at
		});
	});

	it('writes no place for a row that has none (#134)', async () => {
		await seedLocal([{ tmdb_id: 43, queue_tag: 'Date night' }]);
		const { getAll } = await dbMod();

		const { mock, seeded } = stubPromoteFetch();
		vi.stubGlobal('fetch', mock);
		const created = await promoteCollection('Date night', await getAll(), noop);

		const { items: blob } = await decryptSeeded(seeded()!, created!.wrappedKey);
		expect(blob[0]).not.toHaveProperty('shared_episode');
	});

	// #155: toCollectionItem() carries every WatchlistItem field through via
	// object spread rather than an explicit allowlist, so a personal-queue
	// note should survive promotion with zero extra plumbing. This guards
	// against that silently regressing if toCollectionItem is ever rewritten.
	it('carries a personal-queue note across when promoting to a shared collection', async () => {
		const items = await seedLocal([{ tmdb_id: 40, queue_tag: 'Date night' }]);
		const { setNote, getAll } = await dbMod();
		await setNote(items[0].id, 'watch after the kids are asleep');

		const { mock, seeded } = stubPromoteFetch();
		vi.stubGlobal('fetch', mock);
		const created = await promoteCollection('Date night', await getAll(), noop);

		const { items: blob } = await decryptSeeded(seeded()!, created!.wrappedKey);
		expect(blob[0].notes).toBe('watch after the kids are asleep');
	});
});

describe('loadCollectionItems / toggleCollectionWatched', () => {
	function stubViewFetch(initialItems: unknown[]) {
		let version = 1;
		let stored: unknown[] = initialItems;
		const mock = vi.fn(async (url: string, init?: RequestInit) => {
			const u = String(url);
			if (u.includes('/blob') && (!init || init.method === undefined)) {
				const { gzip } = await import('./gzip');
				const { encryptBytesWithDek } = await import('./crypto');
				const dek = await importDek(collectionDek, false);
				const compressed = await gzip(new TextEncoder().encode(JSON.stringify({ items: stored })));
				const ciphertext = await encryptBytesWithDek(compressed, dek);
				return new Response(ciphertext, {
					status: 200,
					headers: {
						'X-Sync-Version': String(version),
						'X-Collection-Dek-Version': '1'
					}
				});
			}
			if (u.includes('/blob') && init?.method === 'PUT') {
				const { gunzip } = await import('./gzip');
				const { decryptBytesWithDek } = await import('./crypto');
				const dek = await importDek(collectionDek, false);
				const body = await new Response(init.body as BodyInit).arrayBuffer();
				const plain = await decryptBytesWithDek(body, dek);
				stored = (JSON.parse(new TextDecoder().decode(await gunzip(plain))) as { items: unknown[] })
					.items;
				version++;
				return Response.json({ version });
			}
			throw new Error(`unexpected request: ${u}`);
		});
		return { mock, stored: () => stored };
	}

	function seedItem(tmdb_id: number) {
		return {
			tmdb_id,
			media_type: 'movie',
			title: `Title ${tmdb_id}`,
			poster_path: null,
			overview: null,
			providers: [],
			runtime_minutes: 100,
			seasons: [],
			watched_seasons: [],
			added_at: '2026-08-01T00:00:00.000Z',
			watched_at: null,
			updated_at: '2026-08-01T00:00:00.000Z',
			watch: {},
			added_by_account_id: ALICE,
			notes: undefined as string | undefined
		};
	}

	it('loads and decrypts the collection blob', async () => {
		vi.stubGlobal('fetch', stubViewFetch([seedItem(1)]).mock);
		const { items } = await loadCollectionItems(collection(), noop);
		expect(items).toHaveLength(1);
		expect(items[0].tmdb_id).toBe(1);
	});

	it('sets the list-wide watched state, for everyone (#342)', async () => {
		const { mock, stored } = stubViewFetch([seedItem(5)]);
		vi.stubGlobal('fetch', mock);

		const { items } = await loadCollectionItems(collection(), noop);
		const result = await toggleCollectionWatched(collection(), items, items[0], true, noop);

		expect(result).not.toBeNull();
		expect(result![0].shared_watch?.watched).toBe(true);
		expect(result![0].shared_watch?.at).toBeTruthy();
		expect((stored()[0] as { shared_watch: { watched: boolean } }).shared_watch.watched).toBe(true);
	});

	it('an unwatch is written as a state of its own, newer than the watch it undoes', async () => {
		const seeded = seedItem(6);
		(seeded as Record<string, unknown>).shared_watch = {
			watched: true,
			at: '2026-08-01T00:00:00.000Z'
		};
		const { mock } = stubViewFetch([seeded]);
		vi.stubGlobal('fetch', mock);

		const { items } = await loadCollectionItems(collection(), noop);
		const result = await toggleCollectionWatched(collection(), items, items[0], false, noop);

		expect(result![0].shared_watch?.watched).toBe(false);
		expect(result![0].shared_watch!.at > '2026-08-01T00:00:00.000Z').toBe(true);
	});

	it('wins over a state from a clock that runs ahead, rather than silently doing nothing', async () => {
		const seeded = seedItem(6);
		const FUTURE = '2099-01-01T00:00:00.000Z';
		(seeded as Record<string, unknown>).shared_watch = { watched: true, at: FUTURE };
		const { mock } = stubViewFetch([seeded]);
		vi.stubGlobal('fetch', mock);

		const { items } = await loadCollectionItems(collection(), noop);
		const result = await toggleCollectionWatched(collection(), items, items[0], false, noop);

		expect(result![0].shared_watch?.watched).toBe(false);
		expect(result![0].shared_watch!.at > FUTURE).toBe(true);
	});

	it('leaves the old per-member marks in the blob untouched', async () => {
		const seeded = seedItem(6);
		seeded.watch = { [BOB]: '2026-08-02T00:00:00.000Z' };
		const { mock } = stubViewFetch([seeded]);
		vi.stubGlobal('fetch', mock);

		const { items } = await loadCollectionItems(collection(), noop);
		const result = await toggleCollectionWatched(collection(), items, items[0], false, noop);

		expect(result![0].watch).toEqual({ [BOB]: '2026-08-02T00:00:00.000Z' });
		expect(result![0].shared_watch?.watched).toBe(false);
	});

	describe('bulk actions on shared items (#335)', () => {
		it('marks several titles watched in one write, leaving other titles alone', async () => {
			const { mock, stored } = stubViewFetch([seedItem(20), seedItem(21), seedItem(22)]);
			vi.stubGlobal('fetch', mock);

			const { items } = await loadCollectionItems(collection(), noop);
			const putsBefore = mock.mock.calls.filter(
				([, i]) => (i as RequestInit)?.method === 'PUT'
			).length;
			const result = await setCollectionWatchedMany(
				collection(),
				items,
				[items[0], items[1]],
				true,
				noop
			);

			const byId = Object.fromEntries(
				(stored() as { tmdb_id: number; shared_watch?: { watched: boolean } }[]).map((i) => [
					i.tmdb_id,
					i.shared_watch
				])
			);
			expect(byId[20]?.watched).toBe(true);
			expect(byId[21]?.watched).toBe(true);
			expect(byId[22]).toBeUndefined();
			expect(result).toHaveLength(3);
			// One push for all of them.
			const putsAfter = mock.mock.calls.filter(
				([, i]) => (i as RequestInit)?.method === 'PUT'
			).length;
			expect(putsAfter - putsBefore).toBe(1);
		});

		it('marks them unwatched the same way', async () => {
			const seeded = seedItem(23);
			(seeded as Record<string, unknown>).shared_watch = {
				watched: true,
				at: '2026-08-01T00:00:00.000Z'
			};
			const { mock } = stubViewFetch([seeded]);
			vi.stubGlobal('fetch', mock);

			const { items } = await loadCollectionItems(collection(), noop);
			const result = await setCollectionWatchedMany(collection(), items, items, false, noop);

			expect(result![0].shared_watch?.watched).toBe(false);
		});

		describe('setCollectionWatchState (#347)', () => {
			it('writes the season ticks of a caught-up change and leaves watched alone', async () => {
				const { mock } = stubViewFetch([seedItem(40)]);
				vi.stubGlobal('fetch', mock);

				const { items } = await loadCollectionItems(collection(), noop);
				const result = await setCollectionWatchState(
					collection(),
					items,
					[{ item: items[0], change: { watched: false, seasons: [2, 1] } }],
					noop
				);

				expect(result![0].shared_seasons?.seasons).toEqual([1, 2]);
				expect(result![0].shared_seasons?.at).toBeTruthy();
				expect(result![0].shared_watch).toBeUndefined();
			});

			it('writes only what differs, so re-marking does not look like new activity', async () => {
				const seeded = seedItem(41) as Record<string, unknown>;
				seeded.shared_watch = { watched: true, at: '2026-08-01T00:00:00.000Z' };
				seeded.shared_seasons = { seasons: [1, 2], at: '2026-08-01T00:00:00.000Z' };
				const { mock } = stubViewFetch([seeded as ReturnType<typeof seedItem>]);
				vi.stubGlobal('fetch', mock);

				const { items } = await loadCollectionItems(collection(), noop);
				const result = await setCollectionWatchState(
					collection(),
					items,
					[{ item: items[0], change: { watched: true, seasons: [1, 2] } }],
					noop
				);

				expect(result![0].shared_watch?.at).toBe('2026-08-01T00:00:00.000Z');
				expect(result![0].shared_seasons?.at).toBe('2026-08-01T00:00:00.000Z');
			});

			it('clears the seasons of an undone catch-up, newer than the ticks it undoes', async () => {
				const seeded = seedItem(42) as Record<string, unknown>;
				seeded.shared_seasons = { seasons: [1, 2], at: '2026-08-01T00:00:00.000Z' };
				const { mock } = stubViewFetch([seeded as ReturnType<typeof seedItem>]);
				vi.stubGlobal('fetch', mock);

				const { items } = await loadCollectionItems(collection(), noop);
				const result = await setCollectionWatchState(
					collection(),
					items,
					[{ item: items[0], change: { watched: false, seasons: [] } }],
					noop
				);

				expect(result![0].shared_seasons?.seasons).toEqual([]);
				expect(result![0].shared_seasons!.at > '2026-08-01T00:00:00.000Z').toBe(true);
			});
		});

		it('removes several titles from the list in one write', async () => {
			const { mock, stored } = stubViewFetch([seedItem(30), seedItem(31), seedItem(32)]);
			vi.stubGlobal('fetch', mock);

			const { items } = await loadCollectionItems(collection(), noop);
			const result = await removeItemsFromSharedCollection(
				collection(),
				items,
				[items[0], items[2]],
				noop
			);

			expect(result!.map((i) => i.tmdb_id)).toEqual([31]);
			expect((stored() as { tmdb_id: number }[]).map((i) => i.tmdb_id)).toEqual([31]);
		});

		it('reports a failed write instead of throwing', async () => {
			const { deps, err } = capture();
			vi.stubGlobal(
				'fetch',
				vi.fn(async () => new Response('{}', { status: 500 }))
			);
			const result = await removeItemsFromSharedCollection(
				collection(),
				[],
				[seedItem(1) as never],
				deps
			);
			expect(result).toBeNull();
			expect(err()).not.toBe('');
		});
	});

	describe('setCollectionSeasons (#329)', () => {
		it('writes the list-wide season list, sorted, de-duplicated and stamped', async () => {
			const seeded = seedItem(7);
			(seeded as Record<string, unknown>).season_watch = {
				[BOB]: { seasons: [1], at: '2026-08-02T00:00:00.000Z' }
			};
			const { mock, stored } = stubViewFetch([seeded]);
			vi.stubGlobal('fetch', mock);

			const { items } = await loadCollectionItems(collection(), noop);
			const result = await setCollectionSeasons(collection(), items, items[0], [3, 1, 3], noop);

			const row = stored()[0] as {
				shared_seasons: { seasons: number[]; at: string };
				season_watch: Record<string, unknown>;
			};
			expect(row.shared_seasons.seasons).toEqual([1, 3]);
			expect(row.shared_seasons.at > '2026-08-02T00:00:00.000Z').toBe(true);
			// The old per-member entries are left as they were.
			expect(row.season_watch[BOB]).toEqual({ seasons: [1], at: '2026-08-02T00:00:00.000Z' });
			expect(result![0].shared_seasons?.seasons).toEqual([1, 3]);
		});

		it('keeps an empty list (with a stamp) when the seasons are cleared, so clearing wins a merge', async () => {
			const seeded = seedItem(8);
			(seeded as Record<string, unknown>).shared_seasons = {
				seasons: [1, 2],
				at: '2026-08-01T00:00:00.000Z'
			};
			const { mock, stored } = stubViewFetch([seeded]);
			vi.stubGlobal('fetch', mock);

			const { items } = await loadCollectionItems(collection(), noop);
			await setCollectionSeasons(collection(), items, items[0], [], noop);

			const written = (stored()[0] as { shared_seasons: { seasons: number[]; at: string } })
				.shared_seasons;
			expect(written.seasons).toEqual([]);
			expect(written.at > '2026-08-01T00:00:00.000Z').toBe(true);
		});
	});

	describe('setCollectionEpisode (#134)', () => {
		const T0 = '2026-08-01T00:00:00.000Z';
		type Row = { shared_episode?: { season?: number; episode?: number; at: string } };

		it('writes the list-wide place, stamped after the one it replaces', async () => {
			const seeded = seedItem(11);
			(seeded as Record<string, unknown>).shared_episode = { season: 1, episode: 2, at: T0 };
			const { mock, stored } = stubViewFetch([seeded]);
			vi.stubGlobal('fetch', mock);

			const { items } = await loadCollectionItems(collection(), noop);
			const result = await setCollectionEpisode(
				collection(),
				items,
				items[0],
				{ season: 1, episode: 3 },
				noop
			);

			const written = (stored()[0] as Row).shared_episode!;
			expect([written.season, written.episode]).toEqual([1, 3]);
			expect(written.at > T0).toBe(true);
			expect(result![0].shared_episode).toEqual(written);
		});

		it('keeps a stamped "no place" when it is cleared, so stepping back wins a merge', async () => {
			const seeded = seedItem(12);
			(seeded as Record<string, unknown>).shared_episode = { season: 1, episode: 1, at: T0 };
			const { mock, stored } = stubViewFetch([seeded]);
			vi.stubGlobal('fetch', mock);

			const { items } = await loadCollectionItems(collection(), noop);
			await setCollectionEpisode(collection(), items, items[0], null, noop);

			const written = (stored()[0] as Row).shared_episode!;
			expect(written.season).toBeUndefined();
			expect(written.episode).toBeUndefined();
			expect(written.at > T0).toBe(true);
		});

		it('leaves the stamp alone when the list already says the same', async () => {
			const seeded = seedItem(13);
			(seeded as Record<string, unknown>).shared_episode = { season: 2, episode: 5, at: T0 };
			const { mock, stored } = stubViewFetch([seeded]);
			vi.stubGlobal('fetch', mock);

			const { items } = await loadCollectionItems(collection(), noop);
			await setCollectionEpisode(collection(), items, items[0], { season: 2, episode: 5 }, noop);

			expect((stored()[0] as Row).shared_episode).toEqual({ season: 2, episode: 5, at: T0 });
		});

		it('is cleared with the season it sits in when that season is ticked', async () => {
			const seeded = seedItem(15);
			(seeded as Record<string, unknown>).shared_episode = { season: 2, episode: 3, at: T0 };
			const { mock, stored } = stubViewFetch([seeded]);
			vi.stubGlobal('fetch', mock);

			const { items } = await loadCollectionItems(collection(), noop);
			await setCollectionSeasons(collection(), items, items[0], [2], noop);

			const written = (stored()[0] as Row).shared_episode!;
			expect(written.season).toBeUndefined();
			expect(written.at > T0).toBe(true);
		});

		it('is kept when a different season is ticked', async () => {
			const seeded = seedItem(16);
			(seeded as Record<string, unknown>).shared_episode = { season: 2, episode: 3, at: T0 };
			const { mock, stored } = stubViewFetch([seeded]);
			vi.stubGlobal('fetch', mock);

			const { items } = await loadCollectionItems(collection(), noop);
			await setCollectionSeasons(collection(), items, items[0], [1], noop);

			expect((stored()[0] as Row).shared_episode).toEqual({ season: 2, episode: 3, at: T0 });
		});
	});

	describe('markSharedInLibrary (Jellyfin check, shared-list pass)', () => {
		/** The view stub plus the collections listing the pass starts from. */
		function stubWithListing(initialItems: unknown[]) {
			const view = stubViewFetch(initialItems);
			const mock = vi.fn(async (url: string, init?: RequestInit) => {
				if (String(url) === '/api/collections')
					return Response.json({ collections: [collection()] });
				return view.mock(url, init);
			});
			return { mock, stored: view.stored, view };
		}

		it('marks only matching, unmarked, live items with this account’s own entry', async () => {
			const alreadyMine = seedItem(2);
			(alreadyMine as Record<string, unknown>).in_library = { [ALICE]: '2026-01-01T00:00:00.000Z' };
			const bobsOnly = seedItem(3);
			(bobsOnly as Record<string, unknown>).in_library = { [BOB]: '2026-01-02T00:00:00.000Z' };
			const removed = seedItem(4);
			(removed as Record<string, unknown>).deleted_at = '2026-08-02T00:00:00.000Z';
			const { mock, stored } = stubWithListing([
				seedItem(1),
				alreadyMine,
				bobsOnly,
				removed,
				seedItem(5)
			]);
			vi.stubGlobal('fetch', mock);

			const inLibrary = new Set([1, 2, 3, 4]);
			const marked = await markSharedInLibrary(
				(i) => inLibrary.has(i.tmdb_id),
				'alice@example.test'
			);

			// 1 (new) and 3 (Bob had it, Alice didn't); 2 already Alice's, 4 removed, 5 not in library.
			expect(marked).toBe(2);
			const byId = Object.fromEntries(
				(stored() as { tmdb_id: number; in_library?: Record<string, string> }[]).map((i) => [
					i.tmdb_id,
					i.in_library
				])
			);
			expect(byId[1]?.[ALICE]).toBeTruthy();
			expect(byId[2]?.[ALICE]).toBe('2026-01-01T00:00:00.000Z');
			expect(byId[3]?.[ALICE]).toBeTruthy();
			expect(byId[3]?.[BOB]).toBe('2026-01-02T00:00:00.000Z');
			expect(byId[4]?.[ALICE]).toBeUndefined();
			expect(byId[5]).toBeUndefined();
		});

		it('pushes nothing when there are no new matches', async () => {
			const { mock } = stubWithListing([seedItem(1)]);
			vi.stubGlobal('fetch', mock);

			expect(await markSharedInLibrary(() => false, 'alice@example.test')).toBe(0);
			expect(
				mock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'PUT')
			).toBe(false);
		});
	});
});

describe('renameSharedCollection', () => {
	it('PATCHes the collection and returns it with the new name', async () => {
		const fetchMock = vi.fn(async (..._args: unknown[]) =>
			Response.json({ id: COLL, name: 'Movie Night' })
		);
		vi.stubGlobal('fetch', fetchMock);

		const result = await renameSharedCollection(collection(), 'Movie Night', noop);

		expect(result?.name).toBe('Movie Night');
		expect(result?.id).toBe(COLL);
		const [url, init] = fetchMock.mock.calls[0];
		expect(url).toBe(`/api/collections/${COLL}`);
		expect(expectJsonRequest(init as RequestInit, 'PATCH')).toEqual({ name: 'Movie Night' });
	});

	it('surfaces a server error instead of throwing', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				Response.json({ error: 'Only the owner can rename this list' }, { status: 403 })
			)
		);

		const c = capture();
		const result = await renameSharedCollection(collection(), 'New name', c.deps);

		expect(result).toBeNull();
		expect(c.err()).toBeTruthy();
	});
});

describe('setSharedCollectionColor', () => {
	it('PATCHes the collection and returns it with the new color', async () => {
		const fetchMock = vi.fn(async (..._args: unknown[]) =>
			Response.json({ id: COLL, color: '#22c55e' })
		);
		vi.stubGlobal('fetch', fetchMock);

		const result = await setSharedCollectionColor(collection(), '#22c55e', noop);

		expect(result?.color).toBe('#22c55e');
		expect(result?.id).toBe(COLL);
		const [url, init] = fetchMock.mock.calls[0];
		expect(url).toBe(`/api/collections/${COLL}`);
		expect(expectJsonRequest(init as RequestInit, 'PATCH')).toEqual({ color: '#22c55e' });
	});

	it('surfaces a server error instead of throwing', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				Response.json({ error: 'Only the owner can change this list' }, { status: 403 })
			)
		);

		const c = capture();
		const result = await setSharedCollectionColor(collection(), '#22c55e', c.deps);

		expect(result).toBeNull();
		expect(c.err()).toBeTruthy();
	});
});

describe('addItemsToSharedCollection', () => {
	beforeEach(async () => {
		const { enableSyncWithDek } = await import('./sync');
		await enableSyncWithDek(await generateShareKey(), 'alice@example.com');
	});

	function stubAddFetch(opts: { initialItems?: unknown[]; members?: unknown[] } = {}) {
		let version = 1;
		let stored: unknown[] = opts.initialItems ?? [];
		const members = opts.members ?? [
			{ userId: ALICE, email: 'alice@example.com', role: 'owner', dekVersion: 1 }
		];
		const mock = vi.fn(async (url: string, init?: RequestInit) => {
			const u = String(url);
			if (u.endsWith('/members')) {
				return Response.json({ members });
			}
			if (u.includes('/blob') && (!init || init.method === undefined)) {
				const { gzip } = await import('./gzip');
				const { encryptBytesWithDek } = await import('./crypto');
				const dek = await importDek(collectionDek, false);
				const compressed = await gzip(new TextEncoder().encode(JSON.stringify({ items: stored })));
				const ciphertext = await encryptBytesWithDek(compressed, dek);
				return new Response(ciphertext, {
					status: 200,
					headers: { 'X-Sync-Version': String(version), 'X-Collection-Dek-Version': '1' }
				});
			}
			if (u.includes('/blob') && init?.method === 'PUT') {
				const { gunzip } = await import('./gzip');
				const { decryptBytesWithDek } = await import('./crypto');
				const dek = await importDek(collectionDek, false);
				const body = await new Response(init.body as BodyInit).arrayBuffer();
				const plain = await decryptBytesWithDek(body, dek);
				stored = (JSON.parse(new TextDecoder().decode(await gunzip(plain))) as { items: unknown[] })
					.items;
				version++;
				return Response.json({ version });
			}
			throw new Error(`unexpected request: ${u}`);
		});
		return { mock, stored: () => stored };
	}

	async function seedLocal(entries: { tmdb_id: number }[]) {
		const { addItem, getAll } = await import('./db');
		for (const e of entries) {
			await addItem({
				tmdb_id: e.tmdb_id,
				media_type: 'movie',
				title: `Title ${e.tmdb_id}`,
				poster_path: null,
				overview: null,
				providers: [],
				runtime_minutes: 100,
				seasons: [],
				watched_seasons: []
			} as never);
		}
		return getAll();
	}

	// #274: additive, not a move — the personal copies stay.
	it('adds the given items into the shared blob, without touching the local copies', async () => {
		const items = await seedLocal([{ tmdb_id: 100 }, { tmdb_id: 101 }]);
		const { mock, stored } = stubAddFetch();
		vi.stubGlobal('fetch', mock);

		const ok = await addItemsToSharedCollection(collection(), items, noop);
		expect(ok).toBe(true);

		const blobItems = stored() as { tmdb_id: number; added_by_account_id: string }[];
		expect(blobItems.map((i) => i.tmdb_id).sort()).toEqual([100, 101]);
		expect(blobItems.every((i) => i.added_by_account_id === ALICE)).toBe(true);

		const { getAll } = await import('./db');
		expect((await getAll()).map((i) => i.tmdb_id).sort()).toEqual([100, 101]);
	});

	it('dedupes against items already present in the shared blob', async () => {
		const items = await seedLocal([{ tmdb_id: 200 }]);
		const existing = {
			tmdb_id: 200,
			media_type: 'movie',
			title: 'Already there',
			poster_path: null,
			overview: null,
			providers: [],
			runtime_minutes: 100,
			seasons: [],
			watched_seasons: [],
			added_at: '2026-08-01T00:00:00.000Z',
			watched_at: null,
			updated_at: '2026-08-01T00:00:00.000Z',
			watch: {},
			added_by_account_id: BOB
		};
		const { mock, stored } = stubAddFetch({ initialItems: [existing] });
		vi.stubGlobal('fetch', mock);

		await addItemsToSharedCollection(collection(), items, noop);

		expect(stored()).toHaveLength(1);
		expect((stored()[0] as { added_by_account_id: string }).added_by_account_id).toBe(BOB);
	});

	it('fails without touching local items when the caller is not a recognized member', async () => {
		const items = await seedLocal([{ tmdb_id: 300 }]);
		const { mock } = stubAddFetch({ members: [] });
		vi.stubGlobal('fetch', mock);

		const c = capture();
		const ok = await addItemsToSharedCollection(collection(), items, c.deps);

		expect(ok).toBe(false);
		expect(c.err()).toBeTruthy();

		const { getAll } = await import('./db');
		expect((await getAll()).map((i) => i.tmdb_id)).toEqual([300]);
	});
});

describe('removeItemFromSharedCollection', () => {
	function stubBlobFetch(initialItems: unknown[]) {
		let version = 1;
		let stored: unknown[] = initialItems;
		const mock = vi.fn(async (url: string, init?: RequestInit) => {
			const u = String(url);
			if (u.includes('/blob') && (!init || init.method === undefined)) {
				const { gzip } = await import('./gzip');
				const { encryptBytesWithDek } = await import('./crypto');
				const dek = await importDek(collectionDek, false);
				const compressed = await gzip(new TextEncoder().encode(JSON.stringify({ items: stored })));
				const ciphertext = await encryptBytesWithDek(compressed, dek);
				return new Response(ciphertext, {
					status: 200,
					headers: { 'X-Sync-Version': String(version), 'X-Collection-Dek-Version': '1' }
				});
			}
			if (u.includes('/blob') && init?.method === 'PUT') {
				const { gunzip } = await import('./gzip');
				const { decryptBytesWithDek } = await import('./crypto');
				const dek = await importDek(collectionDek, false);
				const body = await new Response(init.body as BodyInit).arrayBuffer();
				const plain = await decryptBytesWithDek(body, dek);
				stored = (JSON.parse(new TextDecoder().decode(await gunzip(plain))) as { items: unknown[] })
					.items;
				version++;
				return Response.json({ version });
			}
			throw new Error(`unexpected request: ${u}`);
		});
		return { mock, stored: () => stored };
	}

	function seedItem(tmdb_id: number, overrides: Record<string, unknown> = {}) {
		return {
			tmdb_id,
			media_type: 'movie',
			title: `Title ${tmdb_id}`,
			poster_path: null,
			overview: null,
			providers: [],
			runtime_minutes: 100,
			seasons: [],
			watched_seasons: [],
			added_at: '2026-08-01T00:00:00.000Z',
			watched_at: null,
			updated_at: '2026-08-01T00:00:00.000Z',
			watch: {},
			added_by_account_id: ALICE,
			...overrides
		};
	}

	it('removes only the targeted item, leaving the rest of the blob alone', async () => {
		const { mock, stored } = stubBlobFetch([seedItem(1), seedItem(2)]);
		vi.stubGlobal('fetch', mock);

		const { items } = await loadCollectionItems(collection(), noop);
		const target = items.find((i) => i.tmdb_id === 1)!;
		const result = await removeItemFromSharedCollection(collection(), items, target, noop);

		expect(result).not.toBeNull();
		expect(result!.map((i) => i.tmdb_id)).toEqual([2]);
		expect((stored() as { tmdb_id: number }[]).map((i) => i.tmdb_id)).toEqual([2]);
	});

	it('matches by tmdb_id + media_type, not just tmdb_id', async () => {
		const movie = seedItem(1, { media_type: 'movie' });
		const show = seedItem(1, { media_type: 'tv', title: 'Show 1' });
		const { mock, stored } = stubBlobFetch([movie, show]);
		vi.stubGlobal('fetch', mock);

		const { items } = await loadCollectionItems(collection(), noop);
		const target = items.find((i) => i.media_type === 'movie')!;
		await removeItemFromSharedCollection(collection(), items, target, noop);

		const remaining = stored() as { media_type: string }[];
		expect(remaining).toHaveLength(1);
		expect(remaining[0].media_type).toBe('tv');
	});

	it('surfaces an error and returns null on failure, without touching the blob', async () => {
		const c = capture();
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('nope', { status: 500 }))
		);

		const result = await removeItemFromSharedCollection(
			collection(),
			[],
			{ ...seedItem(1) } as never,
			c.deps
		);

		expect(result).toBeNull();
		expect(c.err()).toBeTruthy();
	});
});

describe('setMyBallot', () => {
	function stubBlobFetch(initialBallots: Record<string, unknown> = {}) {
		let version = 1;
		let stored: Record<string, unknown> = initialBallots;
		const mock = vi.fn(async (url: string, init?: RequestInit) => {
			const u = String(url);
			if (u.includes('/blob') && (!init || init.method === undefined)) {
				const { gzip } = await import('./gzip');
				const { encryptBytesWithDek } = await import('./crypto');
				const dek = await importDek(collectionDek, false);
				const compressed = await gzip(
					new TextEncoder().encode(JSON.stringify({ items: [], ballots: stored }))
				);
				const ciphertext = await encryptBytesWithDek(compressed, dek);
				return new Response(ciphertext, {
					status: 200,
					headers: { 'X-Sync-Version': String(version), 'X-Collection-Dek-Version': '1' }
				});
			}
			if (u.includes('/blob') && init?.method === 'PUT') {
				const { gunzip } = await import('./gzip');
				const { decryptBytesWithDek } = await import('./crypto');
				const dek = await importDek(collectionDek, false);
				const body = await new Response(init.body as BodyInit).arrayBuffer();
				const plain = await decryptBytesWithDek(body, dek);
				stored = (
					JSON.parse(new TextDecoder().decode(await gunzip(plain))) as {
						ballots: Record<string, unknown>;
					}
				).ballots;
				version++;
				return Response.json({ version });
			}
			throw new Error(`unexpected request: ${u}`);
		});
		return { mock, stored: () => stored };
	}

	it('writes this account’s ballot and leaves others untouched', async () => {
		const bobsBallot = { items: ['movie:9'], updatedAt: '2026-08-01T00:00:00.000Z' };
		const { mock, stored } = stubBlobFetch({ [BOB]: bobsBallot });
		vi.stubGlobal('fetch', mock);

		const result = await setMyBallot(
			collection(),
			{ [BOB]: bobsBallot },
			ALICE,
			['movie:1', 'movie:2'],
			noop
		);

		expect(result).not.toBeNull();
		expect(result![ALICE].items).toEqual(['movie:1', 'movie:2']);
		expect(result![BOB].items).toEqual(['movie:9']);
		expect((stored() as Record<string, { items: string[] }>)[ALICE].items).toEqual([
			'movie:1',
			'movie:2'
		]);
	});

	it('caps the ballot even if the caller passes more than the max', async () => {
		const { mock } = stubBlobFetch({});
		vi.stubGlobal('fetch', mock);

		const result = await setMyBallot(
			collection(),
			{},
			ALICE,
			['movie:1', 'movie:2', 'movie:3', 'movie:4', 'movie:5', 'movie:6'],
			noop
		);

		expect(result![ALICE].items).toHaveLength(5);
	});

	it('surfaces an error and returns null on failure', async () => {
		const c = capture();
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('nope', { status: 500 }))
		);

		const result = await setMyBallot(collection(), {}, ALICE, ['movie:1'], c.deps);

		expect(result).toBeNull();
		expect(c.err()).toBeTruthy();
	});
});

describe('deleting and leaving shared lists', () => {
	function sharedItem(tmdb_id: number, over: Record<string, unknown> = {}) {
		return {
			tmdb_id,
			media_type: 'movie',
			title: `Title ${tmdb_id}`,
			poster_path: null,
			overview: null,
			providers: [],
			runtime_minutes: 100,
			seasons: [],
			watched_seasons: [1],
			added_at: '2026-08-01T00:00:00.000Z',
			watched_at: null,
			updated_at: '2026-08-01T00:00:00.000Z',
			watch: {},
			added_by_account_id: ALICE,
			...over
		};
	}

	/** Fake server for one collection that Bob belongs to: listing, members,
	 *  blob GET/PUT, and the leave endpoint. Records what happened. */
	function stubServer(opts: {
		items: unknown[];
		ballots?: Record<string, unknown>;
		deletedAt?: string | null;
	}) {
		let stored = { items: opts.items, ballots: opts.ballots ?? {} };
		let version = 1;
		const calls = { left: false, puts: 0 };
		const mock = vi.fn(async (url: string, init?: RequestInit) => {
			const u = String(url);
			const method = init?.method ?? 'GET';
			if (u === '/api/collections' && method === 'GET') {
				return Response.json({
					collections: [
						collection({ role: 'member', name: 'Movie night', deletedAt: opts.deletedAt ?? null })
					]
				});
			}
			if (u.endsWith('/members') && method === 'GET') {
				return Response.json({
					members: [{ userId: BOB, email: 'bob@example.test', role: 'member', publicKey: null }]
				});
			}
			if (u.endsWith('/membership') && method === 'DELETE') {
				calls.left = true;
				return Response.json({ left: true });
			}
			if (u.includes('/blob') && method === 'GET') {
				const { gzip } = await import('./gzip');
				const { encryptBytesWithDek } = await import('./crypto');
				const dek = await importDek(collectionDek, false);
				const bytes = await encryptBytesWithDek(
					await gzip(new TextEncoder().encode(JSON.stringify(stored))),
					dek
				);
				return new Response(bytes, {
					headers: { 'X-Sync-Version': String(version), 'X-Collection-Dek-Version': '1' }
				});
			}
			if (u.includes('/blob') && method === 'PUT') {
				const { gunzip } = await import('./gzip');
				const { decryptBytesWithDek } = await import('./crypto');
				const dek = await importDek(collectionDek, false);
				const body = await new Response(init!.body as BodyInit).arrayBuffer();
				stored = JSON.parse(
					new TextDecoder().decode(await gunzip(await decryptBytesWithDek(body, dek)))
				);
				version++;
				calls.puts++;
				return Response.json({ version });
			}
			throw new Error(`unexpected request: ${method} ${u}`);
		});
		return { mock, calls, stored: () => stored };
	}

	beforeEach(async () => {
		takeDemotedListNotices();
		const { setMeta } = await import('./db');
		await setMeta('sync_email', 'bob@example.test');
		const { restoreSyncState } = await import('./sync');
		await restoreSyncState();
		// Plain node test env: give queue-colors.ts a localStorage to write to.
		const mem = new Map<string, string>();
		vi.stubGlobal('localStorage', {
			getItem: (k: string) => mem.get(k) ?? null,
			setItem: (k: string, v: string) => void mem.set(k, String(v)),
			removeItem: (k: string) => void mem.delete(k),
			clear: () => mem.clear()
		});
	});

	it('keeps titles as a plain list, with the list’s watched state and my own media-server mark, without clobbering existing ones', async () => {
		const db = await import('./db');
		const { makeNewItem } = await import('./test-fixtures');
		// Already in Bob's queue, with his own note and no marks.
		await db.addItem(makeNewItem({ tmdb_id: 2, notes: 'my note' }));

		const items = [
			sharedItem(1, {
				shared_watch: { watched: true, at: '2026-08-02T00:00:00.000Z' },
				notes: 'list note'
			}),
			sharedItem(2, { in_library: { [BOB]: '2026-08-03T00:00:00.000Z' }, notes: 'list note' }),
			// Watched on the list by someone else: it's the list's state, so it's carried.
			sharedItem(3, { watch: { [ALICE]: '2026-08-02T00:00:00.000Z' } }),
			sharedItem(4, { deleted_at: '2026-08-05T00:00:00.000Z' }),
			sharedItem(5, { shared_watch: { watched: false, at: '2026-08-06T00:00:00.000Z' } })
		];
		const kept = await keepTitlesAsPersonalList(items as never, 'Movie night', '#123456', BOB);

		expect(kept).toBe(4);
		const byId = Object.fromEntries((await db.getAll()).map((i) => [i.tmdb_id, i]));
		expect(Object.keys(byId).map(Number).sort()).toEqual([1, 2, 3, 5]);
		for (const id of [1, 2, 3, 5]) expect(byId[id].queue_tags?.['Movie night']).toBeTruthy();
		expect(byId[1].watched_at).toBe('2026-08-02T00:00:00.000Z'); // the list's state, with its time
		expect(byId[1].watched_state_at).toBe('2026-08-02T00:00:00.000Z');
		expect(byId[1].notes).toBe('list note');
		expect(byId[1].watched_seasons).toEqual([]); // the retired group array is not carried
		expect(byId[2].in_library_at).toBeTruthy(); // Bob's own media-server mark carried
		expect(byId[2].notes).toBe('my note'); // existing note kept
		expect(byId[3].watched_at).toBeTruthy(); // derived from the old per-member marks
		expect(byId[5].watched_at).toBeNull(); // an unwatched list state carries nothing
		expect(JSON.parse(localStorage.getItem('sq:queue:colors')!)['Movie night']).toBe('#123456');
	});

	it('carries the list’s season progress into a kept title, with its stamp (#329, #342)', async () => {
		const db = await import('./db');
		const items = [
			sharedItem(1, { shared_seasons: { seasons: [1, 2], at: '2026-08-02T00:00:00.000Z' } })
		];

		await keepTitlesAsPersonalList(items as never, 'Movie night', '#123456', BOB);

		const [kept] = await db.getAll();
		expect(kept.watched_seasons).toEqual([1, 2]);
		expect(kept.watched_seasons_at).toBe('2026-08-02T00:00:00.000Z');
	});

	it('listCollections turns an owner-deleted list into a plain list, leaves it, and hides it', async () => {
		const db = await import('./db');
		const { mock, calls } = stubServer({
			items: [sharedItem(10, { shared_watch: { watched: true, at: '2026-08-02T00:00:00.000Z' } })],
			deletedAt: '2026-11-21 00:00:00'
		});
		vi.stubGlobal('fetch', mock);

		const live = await listCollections(noop);

		expect(live).toEqual([]);
		expect(calls.left).toBe(true);
		const [kept] = await db.getAll();
		expect(kept.tmdb_id).toBe(10);
		expect(kept.queue_tags?.['Movie night']).toBeTruthy();
		expect(kept.watched_at).toBeTruthy();
		expect(takeDemotedListNotices()).toEqual([{ name: 'Movie night', reason: 'deleted' }]);
	});

	it('a 401 listing shared lists reports the error and flags the session as expired (#320)', async () => {
		const { getSyncStatus, disableSync } = await import('./sync');
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response(JSON.stringify({ error: 'Sign in required' }), {
						status: 401,
						headers: { 'Content-Type': 'application/json' }
					})
			)
		);
		const { deps, err } = capture();

		const result = await listCollections(deps);

		expect(result).toEqual([]);
		expect(err()).toBe('Sign in required');
		await vi.waitFor(() => expect(getSyncStatus().sessionExpired).toBe(true));
		expect(getSyncStatus().status).toBe('error');
		await disableSync();
	});

	it('lists a live list as usual without touching it', async () => {
		const { mock, calls } = stubServer({ items: [sharedItem(11)] });
		vi.stubGlobal('fetch', mock);

		const live = await listCollections(noop);

		expect(live).toHaveLength(1);
		expect(calls.left).toBe(false);
		expect(takeDemotedListNotices()).toEqual([]);
	});

	it('leaving clears my ranked picks, keeps the titles, then leaves', async () => {
		const db = await import('./db');
		const { mock, calls, stored } = stubServer({
			items: [sharedItem(20), sharedItem(21)],
			ballots: {
				[BOB]: { items: ['movie:20'], updatedAt: '2026-08-01T00:00:00.000Z' },
				[ALICE]: { items: ['movie:21'], updatedAt: '2026-08-01T00:00:00.000Z' }
			}
		});
		vi.stubGlobal('fetch', mock);

		const kept = await leaveSharedCollection(
			collection({ role: 'member', name: 'Movie night' }),
			noop
		);

		expect(kept).toBe(2);
		expect(calls.left).toBe(true);
		const ballots = stored().ballots as Record<string, { items: string[] }>;
		expect(ballots[BOB]?.items ?? []).toEqual([]);
		expect(ballots[ALICE].items).toEqual(['movie:21']);
		expect((await db.getAll()).map((i) => i.tmdb_id).sort()).toEqual([20, 21]);
		expect(takeDemotedListNotices()).toEqual([{ name: 'Movie night', reason: 'left' }]);
	});
});

// ── The activity log (#344) ───────────────────────────────────────────────────

describe('the activity log (#344)', () => {
	type Logged = { kind: string; actor?: string; key?: string; title?: string; list?: string };

	/** One shared list's blob, with the whole payload of the last write kept. */
	function stubLogFetch(opts: { items?: unknown[]; members?: unknown[] } = {}) {
		let version = 1;
		let payload: { items: unknown[]; activity?: Logged[] } = { items: opts.items ?? [] };
		let format: string | null = null;
		const mock = vi.fn(async (url: string, init?: RequestInit) => {
			const u = String(url);
			if (u.endsWith('/members')) return Response.json({ members: opts.members ?? [] });
			if (u.includes('/blob') && (!init || init.method === undefined)) {
				const { gzip } = await import('./gzip');
				const { encryptBytesWithDek } = await import('./crypto');
				const dek = await importDek(collectionDek, false);
				const compressed = await gzip(new TextEncoder().encode(JSON.stringify(payload)));
				return new Response(await encryptBytesWithDek(compressed, dek), {
					headers: { 'X-Sync-Version': String(version), 'X-Collection-Dek-Version': '1' }
				});
			}
			if (u.includes('/blob') && init?.method === 'PUT') {
				const { gunzip } = await import('./gzip');
				const { decryptBytesWithDek } = await import('./crypto');
				const dek = await importDek(collectionDek, false);
				format = new Headers(init.headers).get('X-Collection-Format');
				const body = await new Response(init.body as BodyInit).arrayBuffer();
				payload = JSON.parse(
					new TextDecoder().decode(await gunzip(await decryptBytesWithDek(body, dek)))
				);
				version++;
				return Response.json({ version });
			}
			if (init?.method === 'PATCH' || init?.method === 'DELETE') {
				return Response.json({ id: COLL, name: 'Renamed' });
			}
			throw new Error(`unexpected request: ${u}`);
		});
		return { mock, payload: () => payload, format: () => format };
	}

	/** Switches the signed-in account. Signing out drops the account key, so it is put back. */
	async function signInAs(email: string) {
		const { disableSync, enableSyncWithDek } = await import('./sync');
		await disableSync();
		await enableSyncWithDek(await generateShareKey(), email);
		await setUserPrivateKey(await importPrivateKey(alice.privateKeyPkcs8));
	}

	const row = (tmdb_id: number, over: Record<string, unknown> = {}) => ({
		tmdb_id,
		media_type: 'movie',
		title: `Title ${tmdb_id}`,
		poster_path: null,
		overview: null,
		providers: [],
		runtime_minutes: 100,
		seasons: [],
		watched_seasons: [],
		added_at: '2026-08-01T00:00:00.000Z',
		watched_at: null,
		updated_at: '2026-08-01T00:00:00.000Z',
		added_by_account_id: ALICE,
		...over
	});

	beforeEach(async () => {
		await signInAs('alice@example.com');
		const { clearPersonalActivity } = await import('./activity-log');
		await clearPersonalActivity();
	});

	it('marking a title watched is logged for the whole list, by the owner, with before and after', async () => {
		const stub = stubLogFetch({ items: [row(5)] });
		vi.stubGlobal('fetch', stub.mock);
		const { items } = await loadCollectionItems(collection(), noop);

		await toggleCollectionWatched(collection(), items, items[0], true, noop);

		expect(stub.format()).toBe(String(COLLECTION_FORMAT));
		expect(stub.payload().activity).toMatchObject([
			{
				kind: 'watched',
				actor: ALICE,
				key: 'movie:5',
				title: 'Title 5',
				from: { watched: false },
				to: { watched: true }
			}
		]);
	});

	it('a member’s action is logged under their own id, which is found from the roster', async () => {
		const stub = stubLogFetch({
			items: [row(5)],
			members: [
				{ userId: ALICE, email: 'alice@example.com', role: 'owner', dekVersion: 1 },
				{ userId: BOB, email: 'bob@example.com', role: 'member', dekVersion: 1 }
			]
		});
		vi.stubGlobal('fetch', stub.mock);
		await signInAs('bob@example.com');
		const asBob = collection({ role: 'member' });
		const { items } = await loadCollectionItems(asBob, noop);

		await setCollectionSeasons(asBob, items, items[0], [1, 2], noop);

		expect(stub.payload().activity).toMatchObject([
			{ kind: 'seasons', actor: BOB, to: { seasons: [1, 2] } }
		]);
	});

	it('removing titles is logged with each one’s state, since the titles are gone from the list', async () => {
		const stub = stubLogFetch({
			items: [row(1, { shared_watch: { watched: true, at: '2026-08-02T00:00:00.000Z' } }), row(2)]
		});
		vi.stubGlobal('fetch', stub.mock);
		const { items } = await loadCollectionItems(collection(), noop);

		await removeItemsFromSharedCollection(collection(), items, [items[0]], noop);

		expect(stub.payload().items).toHaveLength(1);
		expect(stub.payload().activity).toMatchObject([
			{ kind: 'removed', actor: ALICE, key: 'movie:1', from: { watched: true, seasons: [] } }
		]);
	});

	it('adding titles is logged by whoever added them', async () => {
		const stub = stubLogFetch({
			members: [{ userId: ALICE, email: 'alice@example.com', role: 'owner', dekVersion: 1 }]
		});
		vi.stubGlobal('fetch', stub.mock);
		const { addItem } = await import('./db');
		const created = await addItem({
			tmdb_id: 31,
			media_type: 'tv',
			title: 'Severance',
			poster_path: null,
			overview: null,
			providers: [],
			runtime_minutes: 50,
			seasons: [],
			watched_seasons: []
		});

		await addItemsToSharedCollection(collection(), [created], noop);

		expect(stub.payload().activity).toMatchObject([
			{ kind: 'added', actor: ALICE, key: 'tv:31', title: 'Severance' }
		]);
	});

	it('an "on my server" mark is not activity', async () => {
		const stub = stubLogFetch({ items: [row(5)] });
		vi.stubGlobal('fetch', stub.mock);
		const { items } = await loadCollectionItems(collection(), noop);

		await setCollectionInLibrary(collection(), items, items[0], ALICE, true, noop);

		expect(stub.payload().activity ?? []).toEqual([]);
	});

	it('a step through a season is not activity: a place is not an entry (#134)', async () => {
		const { setCollectionEpisode } = await import('./collection-actions');
		const stub = stubLogFetch({ items: [row(5)] });
		vi.stubGlobal('fetch', stub.mock);
		const { items } = await loadCollectionItems(collection(), noop);

		await setCollectionEpisode(collection(), items, items[0], { season: 1, episode: 2 }, noop);

		expect(stub.payload().activity ?? []).toEqual([]);
		expect(
			(stub.payload().items[0] as { shared_episode?: { episode?: number } }).shared_episode?.episode
		).toBe(2);
	});

	it('renaming a shared list and deleting it go in your own log, not the list’s', async () => {
		const { readPersonalActivity } = await import('./activity-log');
		const { deleteSharedCollection } = await import('./collection-actions');
		vi.stubGlobal('fetch', stubLogFetch().mock);

		await renameSharedCollection(collection({ name: 'Old name' }), 'Renamed', noop);
		await deleteSharedCollection(collection({ name: 'Renamed' }), noop);
		// recordActivity is not awaited by its callers, so let it land.
		await new Promise((r) => setTimeout(r, 20));

		const log = await readPersonalActivity();
		expect(log.map((e) => e.kind).sort()).toEqual(['list-deleted', 'list-renamed']);
		expect(log.find((e) => e.kind === 'list-renamed')).toMatchObject({
			list: 'Renamed',
			from: { name: 'Old name' },
			to: { name: 'Renamed' }
		});
	});
});

// ── Asking the owner to remove a title (#376) ─────────────────────────────────

describe('asking the owner to remove a title (#376)', () => {
	type Row = Record<string, unknown>;
	const T1 = '2026-12-01T00:00:00.000Z';

	/** One shared list's blob, keeping the last write and how many there were. */
	function stubBlob(items: Row[]) {
		let version = 1;
		let payload: { items: Row[] } = { items };
		let format: string | null = null;
		let puts = 0;
		const notifies: { url: string; method?: string; body: string }[] = [];
		let notifyStatus = 202;
		const mock = vi.fn(async (url: string, init?: RequestInit) => {
			const u = String(url);
			if (u.endsWith('/notify')) {
				notifies.push({ url: u, method: init?.method, body: String(init?.body) });
				return new Response(null, { status: notifyStatus });
			}
			if (u.includes('/blob') && (!init || init.method === undefined)) {
				const { gzip } = await import('./gzip');
				const { encryptBytesWithDek } = await import('./crypto');
				const dek = await importDek(collectionDek, false);
				const compressed = await gzip(new TextEncoder().encode(JSON.stringify(payload)));
				return new Response(await encryptBytesWithDek(compressed, dek), {
					headers: { 'X-Sync-Version': String(version), 'X-Collection-Dek-Version': '1' }
				});
			}
			if (u.includes('/blob') && init?.method === 'PUT') {
				const { gunzip } = await import('./gzip');
				const { decryptBytesWithDek } = await import('./crypto');
				const dek = await importDek(collectionDek, false);
				format = new Headers(init.headers).get('X-Collection-Format');
				const body = await new Response(init.body as BodyInit).arrayBuffer();
				payload = JSON.parse(
					new TextDecoder().decode(await gunzip(await decryptBytesWithDek(body, dek)))
				);
				version++;
				puts++;
				return Response.json({ version });
			}
			throw new Error(`unexpected request: ${u}`);
		});
		return {
			mock,
			items: () => payload.items,
			format: () => format,
			puts: () => puts,
			notifies,
			failNotify: () => (notifyStatus = 500)
		};
	}

	const row = (tmdb_id: number, over: Row = {}): Row => ({
		tmdb_id,
		media_type: 'movie',
		title: `Title ${tmdb_id}`,
		poster_path: null,
		overview: null,
		providers: [],
		runtime_minutes: 100,
		seasons: [],
		watched_seasons: [],
		added_at: '2026-08-01T00:00:00.000Z',
		watched_at: null,
		updated_at: '2026-08-01T00:00:00.000Z',
		added_by_account_id: ALICE,
		...over
	});

	async function open(rows: Row[]) {
		const stub = stubBlob(rows);
		vi.stubGlobal('fetch', stub.mock);
		const member = collection({ role: 'member' });
		const { items } = await loadCollectionItems(member, noop);
		return { stub, member, items };
	}

	const entryOf = (stub: ReturnType<typeof stubBlob>, tmdb: number, who: string) =>
		(stub.items().find((i) => i.tmdb_id === tmdb)?.removal_requests as Row | undefined)?.[who] as
			{ state: string; at: string } | undefined;

	it('a member’s request writes only their own entry, removes nothing, and is written at format 7', async () => {
		const { stub, member, items } = await open([
			row(1, { removal_requests: { [CAROL]: { state: 'asked', at: T1 } } }),
			row(2)
		]);

		const result = await requestRemoval(member, items, items[0], BOB, noop);

		expect(result).not.toBeNull();
		expect(stub.items().map((i) => i.tmdb_id)).toEqual([1, 2]);
		expect(entryOf(stub, 1, BOB)?.state).toBe('asked');
		expect(entryOf(stub, 1, CAROL)).toEqual({ state: 'asked', at: T1 });
		expect(entryOf(stub, 2, BOB)).toBeUndefined();
		expect(stub.format()).toBe(String(COLLECTION_FORMAT));
	});

	it('asking again changes nothing: the entry is not re-stamped', async () => {
		const { stub, member, items } = await open([row(1)]);
		const first = await requestRemoval(member, items, items[0], BOB, noop);
		const stamped = entryOf(stub, 1, BOB)!;

		await requestRemoval(member, first!, first![0], BOB, noop);

		expect(entryOf(stub, 1, BOB)).toEqual(stamped);
	});

	it('the owner’s Keep answers a request that is waiting, and stamps after it', async () => {
		const { stub, member, items } = await open([
			row(1, { removal_requests: { [BOB]: { state: 'asked', at: T1 } } })
		]);

		await keepRequestedTitle(collection(), items, items[0], [BOB], noop);

		const kept = entryOf(stub, 1, BOB)!;
		expect(kept.state).toBe('kept');
		expect(kept.at > T1).toBe(true);
		expect(member.role).toBe('member');
		expect(stub.items().map((i) => i.tmdb_id)).toEqual([1]);
	});

	it('one Keep answers every member who asked about the title, in one write', async () => {
		const { stub, items } = await open([
			row(1, {
				removal_requests: {
					[BOB]: { state: 'asked', at: T1 },
					[CAROL]: { state: 'asked', at: T1 }
				}
			})
		]);

		await keepRequestedTitle(collection(), items, items[0], [BOB, CAROL], noop);

		expect(entryOf(stub, 1, BOB)?.state).toBe('kept');
		expect(entryOf(stub, 1, CAROL)?.state).toBe('kept');
		expect(stub.puts()).toBe(1);
	});

	it('a Keep for a request that was withdrawn meanwhile does nothing', async () => {
		// The owner's screen still shows `asked`; by the time the write is applied
		// on the merged list the member has taken it back.
		const { stub, items } = await open([
			row(1, { removal_requests: { [BOB]: { state: 'withdrawn', at: T1 } } })
		]);
		const stale = [
			{
				...items[0],
				removal_requests: { [BOB]: { state: 'asked' as const, at: '2026-11-30T00:00:00.000Z' } }
			}
		];

		await keepRequestedTitle(collection(), stale, stale[0], [BOB], noop);

		expect(entryOf(stub, 1, BOB)).toEqual({ state: 'withdrawn', at: T1 });
	});

	it('a member brings a title back after a Keep, or takes a request back', async () => {
		const { stub, member, items } = await open([
			row(1, { removal_requests: { [BOB]: { state: 'kept', at: T1 } } }),
			row(2, { removal_requests: { [BOB]: { state: 'asked', at: T1 } } })
		]);

		const a = await withdrawRemovalRequest(member, items, items[0], BOB, noop);
		await withdrawRemovalRequest(member, a!, a![1], BOB, noop);

		expect(entryOf(stub, 1, BOB)?.state).toBe('withdrawn');
		expect(entryOf(stub, 2, BOB)?.state).toBe('withdrawn');
	});

	it('cannot bring back a title they never asked about', async () => {
		const { stub, member, items } = await open([row(1)]);

		await withdrawRemovalRequest(member, items, items[0], BOB, noop);

		expect(entryOf(stub, 1, BOB)).toBeUndefined();
	});

	describe('signalling the owner (#378)', () => {
		const signals = (stub: ReturnType<typeof stubBlob>) =>
			vi.waitFor(() => expect(stub.notifies.length).toBeGreaterThan(0));
		// A signal is sent after the request returns; give any a chance to arrive.
		const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

		it('is sent once the request is saved, and says the kind of event and nothing else', async () => {
			const { stub, member, items } = await open([row(1, { title: 'The Secret Title' })]);

			await requestRemoval(member, items, items[0], BOB, noop);
			await signals(stub);

			expect(stub.notifies).toHaveLength(1);
			expect(stub.notifies[0].url).toBe(`/api/collections/${member.id}/notify`);
			expect(stub.notifies[0].method).toBe('POST');
			expect(JSON.parse(stub.notifies[0].body)).toEqual({ kind: 'removal_request' });
			// Not the title, not who asked, and not the list's own content.
			expect(stub.notifies[0].body).not.toContain('Secret');
			expect(stub.notifies[0].body).not.toContain(BOB);
		});

		it('is sent after the write, never for a request that was not saved', async () => {
			const { stub, member, items } = await open([row(1)]);
			vi.stubGlobal(
				'fetch',
				vi.fn(async (url: string) => {
					if (String(url).endsWith('/notify')) stub.notifies.push({ url, body: '' });
					return new Response('nope', { status: 500 });
				})
			);

			const result = await requestRemoval(member, items, items[0], BOB, capture().deps);
			await settle();

			expect(result).toBeNull();
			expect(stub.notifies).toHaveLength(0);
		});

		it('is not sent for a request that was already waiting', async () => {
			const { stub, member, items } = await open([
				row(1, { removal_requests: { [BOB]: { state: 'asked', at: T1 } } })
			]);

			await requestRemoval(member, items, items[0], BOB, noop);
			await settle();

			expect(stub.notifies).toHaveLength(0);
		});

		it('is sent again for a new request after taking one back', async () => {
			const { stub, member, items } = await open([
				row(1, { removal_requests: { [BOB]: { state: 'withdrawn', at: T1 } } })
			]);

			await requestRemoval(member, items, items[0], BOB, noop);
			await signals(stub);

			expect(stub.notifies).toHaveLength(1);
		});

		it('is not sent for taking a request back, or for the owner answering one', async () => {
			const { stub, member, items } = await open([
				row(1, { removal_requests: { [BOB]: { state: 'asked', at: T1 } } }),
				row(2, { removal_requests: { [BOB]: { state: 'asked', at: T1 } } })
			]);

			await withdrawRemovalRequest(member, items, items[0], BOB, noop);
			await keepRequestedTitle(collection(), items, items[1], [BOB], noop);
			await settle();

			expect(stub.notifies).toHaveLength(0);
		});

		it('a signal that fails changes nothing: the request is saved and returned', async () => {
			const { stub, member, items } = await open([row(1)]);
			stub.failNotify();

			const result = await requestRemoval(member, items, items[0], BOB, noop);
			await signals(stub);

			expect(result).not.toBeNull();
			expect(entryOf(stub, 1, BOB)?.state).toBe('asked');
		});
	});

	it('reports a failure instead of pretending it was sent', async () => {
		const { member, items } = await open([row(1)]);
		const { deps, err } = capture();
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('nope', { status: 500 }))
		);

		const result = await requestRemoval(member, items, items[0], BOB, deps);

		expect(result).toBeNull();
		expect(err()).not.toBe('');
	});
});
