import { describe, it, expect, vi, beforeEach } from 'vitest';

// How every API route opens (#385): the same-origin check, the signed-in check,
// the database check, the rate limit, in that order, with the answers below.
// One table for all of them, so a change to the shared opening is checked
// against every route at once, and so a route that drifts (a different order, a
// different message, a limit nobody meant to change) fails here by name.
//
// Written against the hand-written openings first, and kept as they were
// replaced by `requireAccount` / `requireDb` / `limitByAddress`: this test did
// not change, which is what says the replacement did the same thing.

const mockEnv = vi.hoisted(() => ({}) as Record<string, string | undefined>);
vi.mock('$env/dynamic/private', () => ({ env: mockEnv }));

import { checkRateLimit } from '$lib/server/rate-limit';

import * as account from '../account/+server';
import * as authKeys from '../auth/keys/+server';
import * as authPassphrase from '../auth/passphrase/+server';
import * as authRecover from '../auth/recover/+server';
import * as authRecoveryCode from '../auth/recovery-code/+server';
import * as authSignin from '../auth/signin/+server';
import * as authSignup from '../auth/signup/+server';
import * as collections from '../collections/+server';
import * as collection from '../collections/[id]/+server';
import * as collectionBlob from '../collections/[id]/blob/+server';
import * as collectionInvites from '../collections/[id]/invites/+server';
import * as collectionMembers from '../collections/[id]/members/+server';
import * as collectionMembership from '../collections/[id]/membership/+server';
import * as collectionNotify from '../collections/[id]/notify/+server';
import * as inviteByToken from '../collections/invites/[token]/+server';
import * as failure from '../failure/+server';
import * as personExternalId from '../person-external-id/+server';
import * as push from '../push/+server';
import * as searchMore from '../search-more/+server';
import * as searchSuggestions from '../search-suggestions/+server';
import * as syncBlob from '../sync/blob/+server';
import * as title from '../title/+server';

type Handler = (event: unknown) => Promise<Response>;

const COLL = '11111111-1111-4111-8111-111111111111';
const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const IP = '203.0.113.7';

interface Rate {
	/** The counter's name; the account id (or the caller's address) follows. */
	name: string;
	max: number;
	windowSeconds: number;
}

interface Row {
	route: string;
	method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
	module: Record<string, unknown>;
	/** Refuses a cross-site request with 403. Reads (GET) don't; everything that changes something does. */
	origin: boolean;
	/** Needs a signed-in account. */
	signedIn?: boolean;
	/** The 503 when the database isn't bound. */
	unavailable?: string;
	/** Limited per signed-in account, before anything else happens. */
	account?: Rate;
	/** Limited per caller address instead. */
	address?: Rate;
	/** What else the request needs for the limiter to be reached. */
	request?: { query?: string; env?: Record<string, string> };
}

const P = 300;

const rows: Row[] = [
	// ── the account's own, signed in ─────────────────────────────────────────
	{
		route: 'account',
		method: 'DELETE',
		module: account,
		origin: true,
		signedIn: true,
		unavailable: 'Sync unavailable'
	},
	{
		route: 'auth/keys',
		method: 'GET',
		module: authKeys,
		origin: false,
		signedIn: true,
		unavailable: 'Sync unavailable',
		account: { name: 'keys-get', max: 60, windowSeconds: P }
	},
	{
		route: 'auth/keys',
		method: 'POST',
		module: authKeys,
		origin: true,
		signedIn: true,
		unavailable: 'Sync unavailable',
		account: { name: 'keys-put', max: 10, windowSeconds: P }
	},
	{
		route: 'auth/passphrase',
		method: 'PUT',
		module: authPassphrase,
		origin: true,
		signedIn: true,
		unavailable: 'Sync unavailable'
	},
	{
		route: 'auth/recovery-code',
		method: 'POST',
		module: authRecoveryCode,
		origin: true,
		signedIn: true,
		unavailable: 'Sync unavailable'
	},
	{
		route: 'sync/blob',
		method: 'GET',
		module: syncBlob,
		origin: false,
		signedIn: true,
		unavailable: 'Sync unavailable',
		account: { name: 'sync-get', max: 60, windowSeconds: P }
	},
	{
		route: 'sync/blob',
		method: 'PUT',
		module: syncBlob,
		origin: true,
		signedIn: true,
		unavailable: 'Sync unavailable',
		account: { name: 'sync-put', max: 30, windowSeconds: P }
	},
	{
		route: 'collections',
		method: 'GET',
		module: collections,
		origin: false,
		signedIn: true,
		unavailable: 'Collections unavailable',
		account: { name: 'coll-list', max: 60, windowSeconds: P }
	},
	{
		route: 'collections',
		method: 'POST',
		module: collections,
		origin: true,
		signedIn: true,
		unavailable: 'Collections unavailable',
		account: { name: 'coll-create', max: 20, windowSeconds: P }
	},
	{
		route: 'collections/[id]',
		method: 'PATCH',
		module: collection,
		origin: true,
		signedIn: true,
		unavailable: 'Collections unavailable',
		account: { name: 'coll-rename', max: 20, windowSeconds: P }
	},
	{
		route: 'collections/[id]',
		method: 'DELETE',
		module: collection,
		origin: true,
		signedIn: true,
		unavailable: 'Collections unavailable',
		account: { name: 'coll-delete', max: 20, windowSeconds: P }
	},
	{
		route: 'collections/[id]/blob',
		method: 'GET',
		module: collectionBlob,
		origin: false,
		signedIn: true,
		unavailable: 'Collections unavailable',
		account: { name: 'coll-blob-get', max: 60, windowSeconds: P }
	},
	{
		route: 'collections/[id]/blob',
		method: 'PUT',
		module: collectionBlob,
		origin: true,
		signedIn: true,
		unavailable: 'Collections unavailable',
		account: { name: 'coll-blob-put', max: 60, windowSeconds: P }
	},
	{
		route: 'collections/[id]/invites',
		method: 'GET',
		module: collectionInvites,
		origin: false,
		signedIn: true,
		unavailable: 'Collections unavailable',
		account: { name: 'coll-inv-list', max: 60, windowSeconds: P }
	},
	{
		route: 'collections/[id]/invites',
		method: 'POST',
		module: collectionInvites,
		origin: true,
		signedIn: true,
		unavailable: 'Collections unavailable',
		account: { name: 'coll-inv-create', max: 10, windowSeconds: P }
	},
	{
		route: 'collections/[id]/invites',
		method: 'DELETE',
		module: collectionInvites,
		origin: true,
		signedIn: true,
		unavailable: 'Collections unavailable',
		account: { name: 'coll-inv-revoke', max: 30, windowSeconds: P }
	},
	{
		route: 'collections/[id]/members',
		method: 'GET',
		module: collectionMembers,
		origin: false,
		signedIn: true,
		unavailable: 'Collections unavailable',
		account: { name: 'coll-members', max: 60, windowSeconds: P }
	},
	{
		route: 'collections/[id]/members',
		method: 'DELETE',
		module: collectionMembers,
		origin: true,
		signedIn: true,
		unavailable: 'Collections unavailable',
		account: { name: 'coll-rotate', max: 10, windowSeconds: P }
	},
	{
		route: 'collections/[id]/membership',
		method: 'DELETE',
		module: collectionMembership,
		origin: true,
		signedIn: true,
		unavailable: 'Collections unavailable',
		account: { name: 'coll-leave', max: 20, windowSeconds: P }
	},
	{
		// Its limiters come after the id and the body are checked (see the route and #384),
		// so only the opening is pinned here; its own tests pin the limits.
		route: 'collections/[id]/notify',
		method: 'POST',
		module: collectionNotify,
		origin: true,
		signedIn: true,
		unavailable: 'Notifications unavailable'
	},
	{
		route: 'collections/invites/[token]',
		method: 'POST',
		module: inviteByToken,
		origin: true,
		signedIn: true,
		unavailable: 'Collections unavailable',
		account: { name: 'coll-inv-claim', max: 10, windowSeconds: P }
	},
	{
		route: 'push',
		method: 'GET',
		module: push,
		origin: false,
		signedIn: true,
		unavailable: 'Notifications unavailable',
		account: { name: 'push', max: 30, windowSeconds: P }
	},
	{
		route: 'push',
		method: 'PUT',
		module: push,
		origin: true,
		signedIn: true,
		unavailable: 'Notifications unavailable',
		account: { name: 'push', max: 30, windowSeconds: P }
	},
	{
		route: 'push',
		method: 'DELETE',
		module: push,
		origin: true,
		signedIn: true,
		unavailable: 'Notifications unavailable',
		account: { name: 'push', max: 30, windowSeconds: P }
	},
	{
		route: 'push',
		method: 'PATCH',
		module: push,
		origin: true,
		signedIn: true,
		unavailable: 'Notifications unavailable',
		account: { name: 'push', max: 30, windowSeconds: P }
	},

	// ── no account yet, but a database ───────────────────────────────────────
	{
		route: 'auth/recover',
		method: 'POST',
		module: authRecover,
		origin: true,
		unavailable: 'Sync unavailable'
	},
	{
		route: 'auth/signin',
		method: 'POST',
		module: authSignin,
		origin: true,
		unavailable: 'Sync unavailable'
	},
	{
		route: 'auth/signup',
		method: 'POST',
		module: authSignup,
		origin: true,
		unavailable: 'Sync unavailable'
	},
	{
		route: 'collections/invites/[token]',
		method: 'GET',
		module: inviteByToken,
		origin: false,
		unavailable: 'Collections unavailable',
		address: { name: 'coll-inv-preview', max: 30, windowSeconds: P }
	},

	// ── anyone, limited by address ───────────────────────────────────────────
	{
		route: 'title',
		method: 'GET',
		module: title,
		origin: true,
		address: { name: 'title', max: 20, windowSeconds: 60 },
		request: { query: 'type=movie&id=550', env: { TMDB_API_KEY: 'k' } }
	},
	{
		route: 'search-more',
		method: 'GET',
		module: searchMore,
		origin: true,
		address: { name: 'search-more', max: 20, windowSeconds: 60 },
		request: { query: 'q=alien', env: { TMDB_API_KEY: 'k' } }
	},
	{
		route: 'search-suggestions',
		method: 'GET',
		module: searchSuggestions,
		origin: true,
		address: { name: 'search-suggest', max: 60, windowSeconds: 60 },
		request: { query: 'q=alien', env: { TMDB_API_KEY: 'k' } }
	},
	{
		route: 'person-external-id',
		method: 'GET',
		module: personExternalId,
		origin: true,
		address: { name: 'person-external-id', max: 30, windowSeconds: 60 },
		request: { query: 'id=287', env: { TMDB_API_KEY: 'k' } }
	},
	{
		route: 'failure',
		method: 'POST',
		module: failure,
		origin: true,
		address: { name: 'failure-report', max: 30, windowSeconds: 60 }
	}
];

function eventFor(
	row: Row,
	over: { site?: string; user?: boolean; db?: boolean; kv?: boolean } = {}
) {
	const user = over.user ?? row.signedIn ?? false;
	return {
		request: new Request(`https://queuest.example/api/x?${row.request?.query ?? ''}`, {
			method: row.method,
			headers: { 'sec-fetch-site': over.site ?? 'same-origin' }
		}),
		locals: { user: user ? { id: USER, email: 'a@example.com' } : null },
		platform: {
			env: {
				DB: over.db === false ? undefined : {},
				SHARE_KV: over.kv === false ? undefined : {}
			}
		},
		params: { id: COLL, token: 'a'.repeat(43) },
		url: new URL(`https://queuest.example/api/x?${row.request?.query ?? ''}`),
		getClientAddress: () => IP,
		cookies: { get: () => undefined, set: () => {}, delete: () => {} }
	};
}

const call = (row: Row, event: unknown) => (row.module[row.method] as Handler)(event);
const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;
const label = (row: Row) => `${row.method} /api/${row.route}`;

beforeEach(() => {
	for (const k of Object.keys(mockEnv)) delete mockEnv[k];
});

describe('every route opens the same way', () => {
	it('covers every route file, so a new route is pinned or has a reason not to be', () => {
		// Routes with nothing shared to pin: they answer anyone, or only check the origin
		// and a setting, so there is no common opening in them.
		const leftOut = new Set([
			'auth/me',
			'auth/signout',
			'feedback',
			'import-fetch',
			'import-search',
			'major-providers',
			'refresh-providers',
			'share'
		]);
		const pinned = new Set(rows.map((r) => r.route));
		const found = Object.keys(import.meta.glob('../**/+server.ts')).map((path) =>
			path.replace('../', '').replace('/+server.ts', '')
		);
		expect(found.length).toBeGreaterThan(25);
		const unaccounted = found.filter((route) => !pinned.has(route) && !leftOut.has(route));
		expect(unaccounted).toEqual([]);
		// ...and nothing listed that no longer exists.
		for (const route of [...pinned, ...leftOut]) expect(found, route).toContain(route);
	});

	describe('a cross-site request', () => {
		for (const row of rows.filter((r) => r.origin)) {
			it(`${label(row)} is refused with 403, before anything else`, async () => {
				const res = await call(
					row,
					eventFor(row, { site: 'cross-site', user: false, db: false, kv: false })
				);
				expect(res.status).toBe(403);
				expect(await errorOf(res)).toBe('Forbidden');
			});
		}

		for (const row of rows.filter((r) => !r.origin)) {
			it(`${label(row)} is a read: it is not refused for coming from another site`, async () => {
				const res = await call(row, eventFor(row, { site: 'cross-site', user: false, db: false }));
				expect(res.status).not.toBe(403);
			});
		}
	});

	describe('a signed-out request', () => {
		for (const row of rows.filter((r) => r.signedIn)) {
			it(`${label(row)} is 401, and that is asked before whether the database is there`, async () => {
				for (const db of [true, false]) {
					const res = await call(row, eventFor(row, { user: false, db }));
					expect(res.status).toBe(401);
					expect(await errorOf(res)).toBe('Sign in required');
				}
			});
		}
	});

	describe('no database', () => {
		for (const row of rows.filter((r) => r.unavailable)) {
			it(`${label(row)} is 503 "${row.unavailable}"`, async () => {
				const res = await call(row, eventFor(row, { db: false }));
				expect(res.status).toBe(503);
				expect(await errorOf(res)).toBe(row.unavailable);
			});
		}
	});

	describe('over the limit', () => {
		for (const row of rows.filter((r) => r.account)) {
			it(`${label(row)} is 429 after ${row.account!.max} per account in ${row.account!.windowSeconds}s, before anything is read`, async () => {
				const { name, max, windowSeconds } = row.account!;
				for (let i = 0; i < max; i++) {
					expect(await checkRateLimit(`${name}:${USER}`, max, windowSeconds)).toBe(true);
				}
				const res = await call(row, eventFor(row));
				expect(res.status).toBe(429);
				expect(await errorOf(res)).toBe('Too many requests');
			});
		}

		for (const row of rows.filter((r) => r.address)) {
			it(`${label(row)} is 429 after ${row.address!.max} per address in ${row.address!.windowSeconds}s`, async () => {
				Object.assign(mockEnv, row.request?.env);
				const { name, max, windowSeconds } = row.address!;
				for (let i = 0; i < max; i++) {
					expect(await checkRateLimit(`${name}:${IP}`, max, windowSeconds)).toBe(true);
				}
				const res = await call(row, eventFor(row));
				expect(res.status).toBe(429);
				expect(await errorOf(res)).toBe('Too many requests');
			});
		}

		it('an account that is under its limit is not counted against another’s', async () => {
			const row = rows.find((r) => r.route === 'sync/blob' && r.method === 'GET')!;
			const { name, max, windowSeconds } = row.account!;
			for (let i = 0; i < max; i++)
				await checkRateLimit(`${name}:someone-else`, max, windowSeconds);
			// Past the limiter it carries on into the route proper, which has no real
			// database here: throwing there is fine, answering 429 is not.
			const res = await call(row, eventFor(row)).catch(() => undefined);
			expect(res?.status).not.toBe(429);
		});
	});
});
