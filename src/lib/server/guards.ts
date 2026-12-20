import type { D1Database } from '@cloudflare/workers-types';
import type { RequestEvent } from '@sveltejs/kit';
import { apiError, checkSameOrigin } from './api';
import { checkRateLimit } from './rate-limit';

/**
 * How an API route opens (#385). Almost every one began with the same steps,
 * written out by hand: refuse a cross-site request, check the caller is signed
 * in, check the database is there, apply a rate limit. They live here once, so
 * a rule that changes (the order, a header on every 401) changes in one place.
 *
 * Each returns what the route needs, or the `Response` to send instead, so a
 * route opens with:
 *
 *     const account = await requireAccount({ request, locals, platform }, { unavailable: '…' });
 *     if (account instanceof Response) return account;
 *     const { user, db } = account;
 *
 * Anything that needs a different order, or a step between two of these, doesn't
 * bend them: it uses the pieces itself (`checkSameOrigin`, `apiError`,
 * `checkRateLimit`), as `api/collections/[id]/notify` does.
 */

/** A limit: `max` requests per `windowSeconds`. */
export interface RateSpec {
	max: number;
	windowSeconds: number;
}

/** A signed-in account, and the database to act on its behalf. */
export interface Account {
	user: NonNullable<App.Locals['user']>;
	db: D1Database;
}

/** Reads don't change anything, so a cross-site read is not refused; everything else is. */
function refuseCrossSite(request: Request): Response | null {
	if (request.method === 'GET' || request.method === 'HEAD') return null;
	return checkSameOrigin(request);
}

/**
 * For a route only a signed-in account may use, in this order: refuse a cross-site
 * request that isn't a read (403), 401 if signed out, 503 `unavailable` if the
 * database isn't bound, 429 if over `rate`. The counter is the account's own, under
 * `${rate.name}:${user.id}`. Without `rate` nothing is counted: for a route that
 * limits somewhere else, or doesn't.
 */
export async function requireAccount(
	event: Pick<RequestEvent, 'request' | 'locals' | 'platform'>,
	options: { unavailable: string; rate?: RateSpec & { name: string } }
): Promise<Account | Response> {
	const crossSite = refuseCrossSite(event.request);
	if (crossSite) return crossSite;

	const user = event.locals.user;
	if (!user) return apiError(401, 'Sign in required');

	const db = event.platform?.env?.DB;
	if (!db) return apiError(503, options.unavailable);

	const { rate } = options;
	if (rate && !(await checkRateLimit(`${rate.name}:${user.id}`, rate.max, rate.windowSeconds))) {
		return apiError(429, 'Too many requests');
	}
	return { user, db };
}

/**
 * The same for a route with no account behind it yet (signing in, signing up, an
 * invite's preview): refuse a cross-site request that isn't a read (403), 503
 * `unavailable` if the database isn't bound. Returns the database.
 */
export function requireDb(
	event: Pick<RequestEvent, 'request' | 'platform'>,
	unavailable: string
): D1Database | Response {
	const crossSite = refuseCrossSite(event.request);
	if (crossSite) return crossSite;
	return event.platform?.env?.DB ?? apiError(503, unavailable);
}

/**
 * Counts this request against the caller's address, under `${name}:${address}`:
 * the limit for a route anyone can call. Null when it may go ahead, otherwise the
 * 429 to send. (Keyed by an address, which is one counter per client and not
 * something a caller can make up, unlike an id taken from the request.)
 */
export async function limitByAddress(
	event: Pick<RequestEvent, 'getClientAddress'>,
	name: string,
	rate: RateSpec
): Promise<Response | null> {
	const allowed = await checkRateLimit(
		`${name}:${event.getClientAddress()}`,
		rate.max,
		rate.windowSeconds
	);
	return allowed ? null : apiError(429, 'Too many requests');
}
