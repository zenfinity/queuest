import { describe, it, expect } from 'vitest';
import { limitByAddress, requireAccount, requireDb } from './guards';
import { checkRateLimit, trackedKeyCountForTests } from './rate-limit';

const USER = { id: 'user-1', email: 'a@example.com' };
const DB = { marker: 'db' };

function eventFor(
	over: {
		method?: string;
		site?: string;
		user?: typeof USER | null;
		db?: unknown;
		address?: string;
	} = {}
) {
	return {
		request: new Request('https://queuest.example/api/x', {
			method: over.method ?? 'POST',
			headers: { 'sec-fetch-site': over.site ?? 'same-origin' }
		}),
		locals: { user: over.user === undefined ? USER : over.user },
		platform: { env: { DB: 'db' in over ? over.db : DB } },
		getClientAddress: () => over.address ?? '203.0.113.7'
	} as never;
}

const bodyOf = async (res: Response) => ((await res.json()) as { error: string }).error;

describe('requireAccount', () => {
	const opts = { unavailable: 'Things unavailable' };

	it('gives back the account and the database', async () => {
		expect(await requireAccount(eventFor(), opts)).toEqual({ user: USER, db: DB });
	});

	it('refuses a cross-site write, but not a cross-site read', async () => {
		for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
			const res = (await requireAccount(
				eventFor({ method, site: 'cross-site' }),
				opts
			)) as Response;
			expect(res.status, method).toBe(403);
		}
		for (const method of ['GET', 'HEAD']) {
			expect(await requireAccount(eventFor({ method, site: 'cross-site' }), opts)).toEqual({
				user: USER,
				db: DB
			});
		}
	});

	it('asks for the sign-in before the database, and the origin before both', async () => {
		const signedOut = (await requireAccount(
			eventFor({ user: null, db: undefined }),
			opts
		)) as Response;
		expect(signedOut.status).toBe(401);
		expect(await bodyOf(signedOut)).toBe('Sign in required');

		const noDb = (await requireAccount(eventFor({ db: undefined }), opts)) as Response;
		expect(noDb.status).toBe(503);
		expect(await bodyOf(noDb)).toBe('Things unavailable');

		const crossSite = (await requireAccount(
			eventFor({ site: 'cross-site', user: null, db: undefined }),
			opts
		)) as Response;
		expect(crossSite.status).toBe(403);
	});

	it('counts each account separately, under the name it is given, and refuses past the limit', async () => {
		const rate = { name: 'thing', max: 2, windowSeconds: 60 };
		for (let i = 0; i < 2; i++) {
			expect(await requireAccount(eventFor(), { ...opts, rate })).toEqual({ user: USER, db: DB });
		}
		const over = (await requireAccount(eventFor(), { ...opts, rate })) as Response;
		expect(over.status).toBe(429);
		expect(await bodyOf(over)).toBe('Too many requests');
		// Another account, and another name, have their own count.
		const other = eventFor({ user: { id: 'user-2', email: 'b@example.com' } });
		expect(await requireAccount(other, { ...opts, rate })).toMatchObject({ db: DB });
		expect(
			await requireAccount(eventFor(), { ...opts, rate: { ...rate, name: 'other' } })
		).toMatchObject({
			db: DB
		});
		// It is the one counter that a hand-written limiter would have used.
		expect(await checkRateLimit('thing:user-1', 2, 60)).toBe(false);
	});

	it('counts nothing when it is not given a limit', async () => {
		await requireAccount(eventFor(), opts);
		expect(trackedKeyCountForTests()).toBe(0);
	});

	it('does not count a request it refused earlier', async () => {
		const rate = { name: 'thing', max: 1, windowSeconds: 60 };
		await requireAccount(eventFor({ user: null }), { ...opts, rate });
		await requireAccount(eventFor({ db: undefined }), { ...opts, rate });
		await requireAccount(eventFor({ site: 'cross-site' }), { ...opts, rate });
		expect(trackedKeyCountForTests()).toBe(0);
	});
});

describe('requireDb', () => {
	it('gives back the database, refusing a cross-site write and a missing database', async () => {
		expect(requireDb(eventFor(), 'Nope')).toBe(DB);
		expect((requireDb(eventFor({ site: 'cross-site' }), 'Nope') as Response).status).toBe(403);
		expect(requireDb(eventFor({ method: 'GET', site: 'cross-site' }), 'Nope')).toBe(DB);
		const noDb = requireDb(eventFor({ db: undefined }), 'Nope') as Response;
		expect(noDb.status).toBe(503);
		expect(await bodyOf(noDb)).toBe('Nope');
	});
});

describe('limitByAddress', () => {
	const rate = { max: 2, windowSeconds: 60 };

	it('lets a caller through up to the limit, then answers 429, per address and per name', async () => {
		expect(await limitByAddress(eventFor(), 'x', rate)).toBeNull();
		expect(await limitByAddress(eventFor(), 'x', rate)).toBeNull();
		const over = (await limitByAddress(eventFor(), 'x', rate)) as Response;
		expect(over.status).toBe(429);
		expect(await bodyOf(over)).toBe('Too many requests');

		expect(await limitByAddress(eventFor({ address: '198.51.100.1' }), 'x', rate)).toBeNull();
		expect(await limitByAddress(eventFor(), 'y', rate)).toBeNull();
	});

	it('uses the counter a hand-written limiter would have: name, a colon, the address', async () => {
		await limitByAddress(eventFor({ address: '192.0.2.9' }), 'search', {
			max: 1,
			windowSeconds: 60
		});
		expect(await checkRateLimit('search:192.0.2.9', 1, 60)).toBe(false);
	});
});
