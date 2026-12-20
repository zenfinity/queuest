import { env } from '$env/dynamic/private';
import type { RequestHandler } from './$types';
import { apiError } from '$lib/server/api';
import { requireAccount } from '$lib/server/guards';
import {
	parseSubscription,
	pushEnabled,
	removeSubscriptions,
	saveSubscription,
	setPushEnabled
} from '$lib/server/push-store';
import { MAX_ENDPOINT_LENGTH, parseVapidKey } from '$lib/server/web-push';

// Web push for this account (#378): the device-side half of it. Sending is
// api/collections/[id]/notify. Everything here is the signed-in account's own,
// and none of it ever returns a subscription's endpoint: that URL is a
// capability to wake a device, so it goes in and is never read back out.

/** Every call here is counted together, per account: Settings makes a handful, a loop makes many. */
const OPEN = {
	unavailable: 'Notifications unavailable',
	rate: { name: 'push', max: 30, windowSeconds: 300 }
};

async function bodyOf(request: Request): Promise<unknown> {
	try {
		return await request.json();
	} catch {
		return undefined;
	}
}

/**
 * What the Settings control needs: whether this server can send push at all
 * (the VAPID key is set), the public half of that key to subscribe with, and
 * the account's own switch. The public key is derived from the one secret, so
 * there is no second setting to get out of step with it.
 */
export const GET: RequestHandler = async (event) => {
	const account = await requireAccount(event, OPEN);
	if (account instanceof Response) return account;
	const vapid = await parseVapidKey(env.VAPID_PRIVATE_KEY);
	return Response.json({
		configured: vapid !== null,
		publicKey: vapid?.publicKey ?? null,
		enabled: await pushEnabled(account.db, account.user.id)
	});
};

/** Registers this device: the body is the browser's `PushSubscription.toJSON()`. */
export const PUT: RequestHandler = async (event) => {
	const account = await requireAccount(event, OPEN);
	if (account instanceof Response) return account;
	const body = (await bodyOf(event.request)) as { subscription?: unknown } | undefined;
	const subscription = parseSubscription(body?.subscription);
	if (!subscription) {
		return apiError(
			400,
			"This browser's push service isn't supported, or the subscription is not valid."
		);
	}
	await saveSubscription(account.db, account.user.id, subscription);
	return new Response(null, { status: 204 });
};

/** Forgets this device. Not an error if it was already forgotten. */
export const DELETE: RequestHandler = async (event) => {
	const account = await requireAccount(event, OPEN);
	if (account instanceof Response) return account;
	const body = (await bodyOf(event.request)) as { endpoint?: unknown } | undefined;
	const endpoint = body?.endpoint;
	// Only the shape of the request, not `isAllowedPushEndpoint`: that decides where
	// the Worker may post, and a device registered while a host was allowed must
	// stay forgettable by its owner if the list ever changes.
	if (typeof endpoint !== 'string' || !endpoint || endpoint.length > MAX_ENDPOINT_LENGTH) {
		return apiError(400, 'Not a push subscription');
	}
	await removeSubscriptions(account.db, account.user.id, [endpoint]);
	return new Response(null, { status: 204 });
};

/** The account-wide switch: off mutes every device at once, and forgets none. */
export const PATCH: RequestHandler = async (event) => {
	const account = await requireAccount(event, OPEN);
	if (account instanceof Response) return account;
	const body = (await bodyOf(event.request)) as { enabled?: unknown } | undefined;
	if (typeof body?.enabled !== 'boolean') return apiError(400, 'enabled must be true or false');
	await setPushEnabled(account.db, account.user.id, body.enabled);
	return Response.json({ enabled: body.enabled });
};
