import { env } from '$env/dynamic/private';
import type { RequestHandler } from './$types';
import { apiError, checkSameOrigin } from '$lib/server/api';
import { checkRateLimit } from '$lib/server/rate-limit';
import { isValidCollectionId } from '$lib/collection-id';
import { requireMembership } from '$lib/server/collections';
import {
	COALESCE_WINDOW_SECONDS,
	NOTIFY_LIMIT,
	NOTIFY_USER_LIMIT,
	deliverToUser
} from '$lib/server/notify';
import { parseVapidKey } from '$lib/server/web-push';
import { isNotifyKind } from '$lib/push-payload';

/** Every answer that got past the checks: the same 202 whether or not anyone was told. */
const accepted = () => Response.json({ ok: true }, { status: 202 });

/**
 * A member's client says "something happened on this list that its owner should
 * hear about" (#378). The server can't read a list, so it can't notice for
 * itself; this is a signal sent on purpose, and it carries only a `kind`. It
 * never carries a title or who asked, and the push that goes out never names
 * either: the alert says which list and what kind of event, and opening the list
 * shows the rest, decrypted on the owner's own device.
 *
 * Shared with the email alerts (#377), which will take the same signal.
 *
 * The answer is always the same 202, whether or not anyone was told, so a member
 * can't use it to learn whether the owner has push on.
 */
export const POST: RequestHandler = async ({ request, params, platform, locals, url }) => {
	const originError = checkSameOrigin(request);
	if (originError) return originError;

	const user = locals.user;
	if (!user) return apiError(401, 'Sign in required');

	const db = platform?.env?.DB;
	if (!db) return apiError(503, 'Notifications unavailable');

	// A malformed id costs nothing: no database read, no counter.
	if (!isValidCollectionId(params.id)) return apiError(404, 'Not found');

	let body: { kind?: unknown } | undefined;
	try {
		body = await request.json();
	} catch {
		return apiError(400, 'Invalid JSON');
	}
	if (!isNotifyKind(body?.kind)) return apiError(400, 'Unknown kind');
	const kind = body.kind;

	// Counters kept in memory must be keyed by something the caller can't make up
	// at will, or a stream of valid-looking list ids grows the table (#384). So the
	// first limit is per account, which is one counter per person: it also bounds
	// how many ids can be tried against the database. The per-list limit below
	// waits until the caller is known to be in that list.
	const withinAccountLimit = await checkRateLimit(
		`notify-user:${user.id}`,
		NOTIFY_USER_LIMIT.max,
		NOTIFY_USER_LIMIT.windowSeconds
	);
	if (!withinAccountLimit) return apiError(429, 'Too many requests');

	const membership = await requireMembership(db, params.id, user.id);
	if (!membership) return apiError(404, 'Not found');

	// Per list and member: the limit that stops one account flooding one owner.
	// Only real memberships get here, so this table is bounded by real data.
	const allowed = await checkRateLimit(
		`notify:${params.id}:${user.id}`,
		NOTIFY_LIMIT.max,
		NOTIFY_LIMIT.windowSeconds
	);
	if (!allowed) return apiError(429, 'Too many requests');

	// Nothing to tell: a deleted list, or the owner signalling themself.
	if (membership.deletedAt || membership.role === 'owner') return accepted();

	// Collapse a burst into one alert. Counted only for a signal that would send.
	const first = await checkRateLimit(
		`notify-send:${params.id}:${kind}`,
		1,
		COALESCE_WINDOW_SECONDS
	);
	if (!first) return accepted();

	const vapid = await parseVapidKey(env.VAPID_PRIVATE_KEY);
	if (!vapid) return accepted();

	const send = deliverToUser({
		db,
		userId: membership.ownerUserId,
		kind,
		listId: params.id,
		listName: membership.name,
		vapid,
		subject: url.origin
	}).catch(() => {
		// A push that can't be sent is not the member's problem, and nothing in
		// the error is safe to log: it may name an endpoint.
	});
	// Answer first and finish sending after, where the platform allows it.
	if (platform?.context) platform.context.waitUntil(send);
	else await send;

	return accepted();
};
