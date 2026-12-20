import type { D1Database } from '@cloudflare/workers-types';
import { buildPushPayload, type NotifyKind } from '$lib/push-payload';
import { forgetEndpoints, pushEnabled, subscriptionsFor } from './push-store';
import { pushTopic, sendWebPush, type VapidKey } from './web-push';

/**
 * Telling a list's owner something happened on it (#378), over web push. The
 * server can't read a list (§3), so this is not driven by what changed: a
 * member's client sends a signal on purpose (the notify endpoint), carrying no
 * content, and this turns it into a push that names the list and the kind of
 * event and nothing else. Email (#377) will take the same signal.
 */

/** Per list and member: how many signals one person may send in a window. A
 *  member asking to remove several titles is a handful; this is for a loop. */
export const NOTIFY_LIMIT = { max: 10, windowSeconds: 3600 };

/** Per account, across every list: what one person may ask in a window, whether
 *  or not they're in the list they name. Checked first, before the database is
 *  read, so a stream of made-up list ids is refused cheaply, and it costs the
 *  limiter one counter however many ids are tried. A person in a dozen lists
 *  asking about each is nowhere near it. */
export const NOTIFY_USER_LIMIT = { max: 60, windowSeconds: 3600 };

/** Per list and kind: a burst is one alert. The first signal in a window sends,
 *  the rest within it are accepted and dropped, since the alert already says to
 *  open the list and the list shows everything waiting. */
export const COALESCE_WINDOW_SECONDS = 600;

/** How long a push service may hold an alert for a device that is off. Past a
 *  day it is stale: the list itself is the record. */
export const PUSH_TTL_SECONDS = 86_400;

export interface DeliverArgs {
	db: D1Database;
	/** Whose devices to wake: the list's owner. */
	userId: string;
	kind: NotifyKind;
	listId: string;
	listName: string;
	vapid: VapidKey;
	/** What the push service is told about who is sending (the app's own origin). */
	subject: string;
	fetchImpl?: typeof fetch;
	now?: number;
}

export interface DeliverResult {
	/** Devices the message went to. */
	sent: number;
	/** Devices that turned out to be gone and were forgotten. */
	forgotten: number;
}

/**
 * Sends the alert to each of an account's devices, unless it has switched push
 * off. A device the push service says is gone is forgotten; one that merely
 * failed is kept for next time. One device failing never stops the others.
 *
 * Nothing about the result is for the member who signalled: they get the same
 * answer whether or not the owner has any device, so the endpoint can't be used
 * to find out who has push on.
 */
export async function deliverToUser(args: DeliverArgs): Promise<DeliverResult> {
	const none = { sent: 0, forgotten: 0 };
	if (!(await pushEnabled(args.db, args.userId))) return none;
	const devices = await subscriptionsFor(args.db, args.userId);
	if (devices.length === 0) return none;

	const payload = new TextEncoder().encode(
		JSON.stringify(buildPushPayload(args.kind, args.listName, args.listId))
	);
	const topic = await pushTopic(args.kind, args.listId);

	const outcomes = await Promise.all(
		devices.map((device) =>
			sendWebPush(device, payload, {
				vapid: args.vapid,
				subject: args.subject,
				ttl: PUSH_TTL_SECONDS,
				topic,
				fetchImpl: args.fetchImpl,
				now: args.now
			})
		)
	);

	const gone = devices.filter((_, i) => outcomes[i] === 'gone').map((d) => d.endpoint);
	await forgetEndpoints(args.db, args.userId, gone);
	return { sent: outcomes.filter((o) => o === 'sent').length, forgotten: gone.length };
}
