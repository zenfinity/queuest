import type { D1Database } from '@cloudflare/workers-types';
import { b64urlDecode } from '$lib/base64url';
import { isAllowedPushEndpoint, type PushKeys } from './web-push';

/**
 * D1 access for web push (#378): which devices an account has opted in, and its
 * one account-wide switch. A subscription's `endpoint` is a bearer capability to
 * wake that device, so nothing here returns it to a client, logs it, or puts it
 * in an error message.
 */

/** More than this many devices and the oldest registration is dropped, so an
 *  account can't accumulate subscriptions for browsers it no longer uses. */
export const MAX_DEVICES_PER_ACCOUNT = 10;

export interface StoredSubscription extends PushKeys {
	endpoint: string;
}

/**
 * Reads the shape a browser's `PushSubscription.toJSON()` produces, or null if
 * it is anything else. Strict on purpose: the endpoint must be a known push
 * service (the Worker will post to it) and the keys must decode to the sizes the
 * encryption needs, so a bad registration is refused now, not at send time.
 */
export function parseSubscription(raw: unknown): StoredSubscription | null {
	if (!raw || typeof raw !== 'object') return null;
	const { endpoint, keys } = raw as { endpoint?: unknown; keys?: unknown };
	if (!isAllowedPushEndpoint(endpoint)) return null;
	if (!keys || typeof keys !== 'object') return null;
	const { p256dh, auth } = keys as { p256dh?: unknown; auth?: unknown };
	if (typeof p256dh !== 'string' || typeof auth !== 'string') return null;
	try {
		const pub = b64urlDecode(p256dh);
		if (pub.length !== 65 || pub[0] !== 4) return null;
		if (b64urlDecode(auth).length !== 16) return null;
	} catch {
		return null;
	}
	return { endpoint, p256dh, auth };
}

/**
 * Registers a device for an account. The endpoint is the key: registering one
 * that already exists (the same browser, signed in as someone else, or just
 * re-registering after a refresh) moves it to this account rather than leaving
 * two accounts able to wake one device.
 */
export async function saveSubscription(
	db: D1Database,
	userId: string,
	sub: StoredSubscription
): Promise<void> {
	await db.batch([
		db
			.prepare(
				`INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth)
				 VALUES (?, ?, ?, ?)
				 ON CONFLICT(endpoint) DO UPDATE SET
				   user_id = excluded.user_id,
				   p256dh = excluded.p256dh,
				   auth = excluded.auth,
				   created_at = datetime('now')`
			)
			.bind(sub.endpoint, userId, sub.p256dh, sub.auth),
		// Keep the newest few. `rowid` breaks a tie between two in the same second.
		db
			.prepare(
				`DELETE FROM push_subscriptions
				  WHERE user_id = ?
				    AND endpoint NOT IN (
				      SELECT endpoint FROM push_subscriptions
				       WHERE user_id = ?
				       ORDER BY created_at DESC, rowid DESC
				       LIMIT ?)`
			)
			.bind(userId, userId, MAX_DEVICES_PER_ACCOUNT)
	]);
}

/** Forgets one device of this account. Idempotent: gone already is gone. */
export async function removeSubscription(
	db: D1Database,
	userId: string,
	endpoint: string
): Promise<void> {
	await db
		.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?')
		.bind(endpoint, userId)
		.run();
}

export async function subscriptionsFor(
	db: D1Database,
	userId: string
): Promise<StoredSubscription[]> {
	const { results } = await db
		.prepare('SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?')
		.bind(userId)
		.all<StoredSubscription>();
	return results ?? [];
}

/** Forgets devices the push service said no longer exist. */
export async function forgetEndpoints(
	db: D1Database,
	userId: string,
	endpoints: string[]
): Promise<void> {
	if (endpoints.length === 0) return;
	await db.batch(
		endpoints.map((endpoint) =>
			db
				.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?')
				.bind(endpoint, userId)
		)
	);
}

/** The account-wide switch. On unless someone turned it off. */
export async function pushEnabled(db: D1Database, userId: string): Promise<boolean> {
	const row = await db
		.prepare('SELECT notify_push FROM users WHERE id = ?')
		.bind(userId)
		.first<{ notify_push: number }>();
	return (row?.notify_push ?? 1) !== 0;
}

export async function setPushEnabled(
	db: D1Database,
	userId: string,
	enabled: boolean
): Promise<void> {
	await db
		.prepare('UPDATE users SET notify_push = ? WHERE id = ?')
		.bind(enabled ? 1 : 0, userId)
		.run();
}
