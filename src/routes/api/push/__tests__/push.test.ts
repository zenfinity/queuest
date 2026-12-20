import { describe, it, expect, vi, afterEach } from 'vitest';

const mockEnv = vi.hoisted(() => ({ VAPID_PRIVATE_KEY: undefined as string | undefined }));
vi.mock('$env/dynamic/private', () => ({ env: mockEnv }));
vi.mock('$lib/server/api', () => ({
	apiError: (status: number, message: string) =>
		new Response(JSON.stringify({ error: message }), { status }),
	checkSameOrigin: (request: Request) => {
		const fetchSite = request.headers.get('sec-fetch-site');
		if (fetchSite && fetchSite !== 'same-origin') {
			return new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 });
		}
		return null;
	}
}));

import { GET, PUT, DELETE, PATCH } from '../+server';
import { MAX_DEVICES_PER_ACCOUNT, saveSubscription } from '$lib/server/push-store';
import { makeFakePushDb } from '$lib/server/push-test-db';
import { makeDevice, makeVapid } from '$lib/server/push-test-utils';

type Event = Parameters<typeof GET>[0];

const ALICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BOB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const FCM = (id: string) => `https://fcm.googleapis.com/fcm/send/${id}`;

afterEach(() => {
	mockEnv.VAPID_PRIVATE_KEY = undefined;
});

function eventFor(
	userId: string | null,
	options: { body?: unknown; db?: unknown; headers?: Record<string, string>; method?: string } = {}
): Event {
	return {
		request: new Request('https://queuest.example/api/push', {
			method: options.method ?? 'GET',
			headers: { 'sec-fetch-site': 'same-origin', ...options.headers },
			body: options.body === undefined ? undefined : JSON.stringify(options.body)
		}),
		locals: { user: userId ? { id: userId, email: `${userId}@example.com` } : null },
		platform: { env: { DB: options.db } }
	} as unknown as Event;
}

async function subscriptionOf(endpoint = FCM('phone')) {
	const device = await makeDevice();
	return { endpoint, keys: device.keys, device };
}

describe('every method', () => {
	it.each([
		['GET', GET],
		['PUT', PUT],
		['DELETE', DELETE],
		['PATCH', PATCH]
	] as const)('%s needs a signed-in account', async (method, handler) => {
		const { db } = makeFakePushDb();
		expect((await handler(eventFor(null, { db, method }))).status).toBe(401);
	});

	it.each([
		['PUT', PUT],
		['DELETE', DELETE],
		['PATCH', PATCH]
	] as const)('%s refuses a cross-site request', async (method, handler) => {
		const { db } = makeFakePushDb();
		const res = await handler(
			eventFor(ALICE, { db, method, body: {}, headers: { 'sec-fetch-site': 'cross-site' } })
		);
		expect(res.status).toBe(403);
	});

	it('is 503 when the database is not bound', async () => {
		expect((await GET(eventFor(ALICE))).status).toBe(503);
	});

	it('is rate limited per account', async () => {
		const { db } = makeFakePushDb();
		for (let i = 0; i < 30; i++) expect((await GET(eventFor(ALICE, { db }))).status).toBe(200);
		expect((await GET(eventFor(ALICE, { db }))).status).toBe(429);
		expect((await GET(eventFor(BOB, { db }))).status).toBe(200);
	});
});

describe('GET /api/push', () => {
	it('says push is not set up when the Worker has no key, and gives nothing to subscribe with', async () => {
		const { db } = makeFakePushDb();
		const body = await (await GET(eventFor(ALICE, { db }))).json();
		expect(body).toEqual({ configured: false, publicKey: null, enabled: true });
	});

	it('gives the public half of the key, derived from the one secret', async () => {
		const { db } = makeFakePushDb();
		const vapid = await makeVapid();
		mockEnv.VAPID_PRIVATE_KEY = vapid.secret;
		const body = await (await GET(eventFor(ALICE, { db }))).json();
		expect(body).toEqual({ configured: true, publicKey: vapid.key.publicKey, enabled: true });
		// The private key is a secret: it must not be anywhere in what is sent.
		expect(JSON.stringify(body)).not.toContain(JSON.parse(vapid.secret).d);
	});

	it('is off for a bad key rather than an error', async () => {
		const { db } = makeFakePushDb();
		mockEnv.VAPID_PRIVATE_KEY = '{"nope":true}';
		const body = await (await GET(eventFor(ALICE, { db }))).json();
		expect(body.configured).toBe(false);
	});

	it('reports the account’s switch', async () => {
		const fake = makeFakePushDb({ muted: [ALICE] });
		expect((await (await GET(eventFor(ALICE, { db: fake.db }))).json()).enabled).toBe(false);
		expect((await (await GET(eventFor(BOB, { db: fake.db }))).json()).enabled).toBe(true);
	});
});

describe('PUT /api/push (this device opts in)', () => {
	const put = (userId: string, db: unknown, subscription: unknown) =>
		PUT(eventFor(userId, { db, method: 'PUT', body: { subscription } }));

	it('registers a device from the shape a browser produces', async () => {
		const fake = makeFakePushDb();
		const { endpoint, keys } = await subscriptionOf();
		const res = await put(ALICE, fake.db, { endpoint, expirationTime: null, keys });
		expect(res.status).toBe(204);
		expect(fake.endpointsOf(ALICE)).toEqual([endpoint]);
		expect(fake.subscriptions.get(endpoint)).toMatchObject({
			user_id: ALICE,
			p256dh: keys.p256dh,
			auth: keys.auth
		});
	});

	it('is safe to repeat: registering the same device again is still one device', async () => {
		const fake = makeFakePushDb();
		const { endpoint, keys } = await subscriptionOf();
		await put(ALICE, fake.db, { endpoint, keys });
		await put(ALICE, fake.db, { endpoint, keys });
		expect(fake.endpointsOf(ALICE)).toEqual([endpoint]);
	});

	it('moves a device to whoever registers it last, so one browser never wakes two accounts', async () => {
		const fake = makeFakePushDb();
		const { endpoint, keys } = await subscriptionOf();
		await put(ALICE, fake.db, { endpoint, keys });
		await put(BOB, fake.db, { endpoint, keys });
		expect(fake.endpointsOf(ALICE)).toEqual([]);
		expect(fake.endpointsOf(BOB)).toEqual([endpoint]);
	});

	it('keeps the newest devices and drops the oldest past the cap', async () => {
		const fake = makeFakePushDb();
		const all: string[] = [];
		for (let i = 0; i < MAX_DEVICES_PER_ACCOUNT + 3; i++) {
			const { endpoint, keys } = await subscriptionOf(FCM(`device-${i}`));
			all.push(endpoint);
			await put(ALICE, fake.db, { endpoint, keys });
		}
		expect(fake.endpointsOf(ALICE).sort()).toEqual(all.slice(3).sort());
	});

	it('does not let one account’s cap touch another’s devices', async () => {
		const fake = makeFakePushDb();
		const bobs = await subscriptionOf(FCM('bob'));
		await put(BOB, fake.db, { endpoint: bobs.endpoint, keys: bobs.keys });
		for (let i = 0; i < MAX_DEVICES_PER_ACCOUNT + 2; i++) {
			const { endpoint, keys } = await subscriptionOf(FCM(`a-${i}`));
			await put(ALICE, fake.db, { endpoint, keys });
		}
		expect(fake.endpointsOf(BOB)).toEqual([bobs.endpoint]);
	});

	it('refuses what is not a usable subscription, with a message and nothing stored', async () => {
		const fake = makeFakePushDb();
		const { keys } = await subscriptionOf();
		const bad: unknown[] = [
			undefined,
			'a string',
			{},
			{ endpoint: FCM('x') },
			{ endpoint: FCM('x'), keys: {} },
			{ endpoint: FCM('x'), keys: { p256dh: keys.p256dh } },
			{ endpoint: FCM('x'), keys: { ...keys, auth: 'AAAA' } },
			{ endpoint: FCM('x'), keys: { ...keys, p256dh: 'AAAA' } },
			{ endpoint: FCM('x'), keys: { ...keys, p256dh: 42 } },
			// An endpoint the Worker must never post to:
			{ endpoint: 'https://evil.example/collect', keys },
			{ endpoint: 'http://fcm.googleapis.com/fcm/send/x', keys },
			{ endpoint: 'https://fcm.googleapis.com.evil.example/x', keys },
			{ endpoint: 'https://127.0.0.1/x', keys },
			{ endpoint: 7, keys }
		];
		for (const subscription of bad) {
			const res = await put(ALICE, fake.db, subscription);
			expect(res.status, JSON.stringify(subscription)).toBe(400);
			expect((await res.json()).error).toMatch(/push/i);
		}
		expect(fake.subscriptions.size).toBe(0);
	});

	it('is 400 for a body that is not JSON', async () => {
		const { db } = makeFakePushDb();
		const event = eventFor(ALICE, { db, method: 'PUT' });
		expect((await PUT(event)).status).toBe(400);
	});
});

describe('DELETE /api/push (this device opts out)', () => {
	const del = (userId: string, db: unknown, endpoint: unknown) =>
		DELETE(eventFor(userId, { db, method: 'DELETE', body: { endpoint } }));

	it('forgets this account’s device', async () => {
		const fake = makeFakePushDb();
		const { endpoint, keys } = await subscriptionOf();
		await PUT(
			eventFor(ALICE, { db: fake.db, method: 'PUT', body: { subscription: { endpoint, keys } } })
		);
		expect((await del(ALICE, fake.db, endpoint)).status).toBe(204);
		expect(fake.endpointsOf(ALICE)).toEqual([]);
	});

	it('is the same answer when there was nothing to forget', async () => {
		const { db } = makeFakePushDb();
		expect((await del(ALICE, db, FCM('never-there'))).status).toBe(204);
	});

	it('cannot forget someone else’s device', async () => {
		const fake = makeFakePushDb();
		const { endpoint, keys } = await subscriptionOf();
		await PUT(
			eventFor(BOB, { db: fake.db, method: 'PUT', body: { subscription: { endpoint, keys } } })
		);
		expect((await del(ALICE, fake.db, endpoint)).status).toBe(204);
		expect(fake.endpointsOf(BOB)).toEqual([endpoint]);
	});

	it('is 400 without an endpoint to forget', async () => {
		const { db } = makeFakePushDb();
		for (const bad of [undefined, null, '', 42, {}, ['x'], 'x'.repeat(1025)]) {
			expect((await del(ALICE, db, bad)).status, JSON.stringify(bad)).toBe(400);
		}
	});

	it('forgets a device registered under a host the allowlist no longer has: it only checks the shape', async () => {
		const fake = makeFakePushDb();
		const gone = 'https://old-push-service.example/send/abc';
		const { keys } = await subscriptionOf();
		await saveSubscription(fake.db, ALICE, { endpoint: gone, ...keys });
		expect(fake.endpointsOf(ALICE)).toEqual([gone]);
		expect((await del(ALICE, fake.db, gone)).status).toBe(204);
		expect(fake.endpointsOf(ALICE)).toEqual([]);
	});
});

describe('PATCH /api/push (the account’s switch)', () => {
	const patch = (userId: string, db: unknown, body: unknown) =>
		PATCH(eventFor(userId, { db, method: 'PATCH', body }));

	it('turns alerts off and on for the account, and nobody else’s', async () => {
		const fake = makeFakePushDb();
		const off = await patch(ALICE, fake.db, { enabled: false });
		expect(await off.json()).toEqual({ enabled: false });
		expect(fake.muted.has(ALICE)).toBe(true);
		expect(fake.muted.has(BOB)).toBe(false);
		await patch(ALICE, fake.db, { enabled: true });
		expect(fake.muted.has(ALICE)).toBe(false);
	});

	it('keeps the devices when it turns alerts off: off is a pause, not a sign-out', async () => {
		const fake = makeFakePushDb();
		const { endpoint, keys } = await subscriptionOf();
		await PUT(
			eventFor(ALICE, { db: fake.db, method: 'PUT', body: { subscription: { endpoint, keys } } })
		);
		await patch(ALICE, fake.db, { enabled: false });
		expect(fake.endpointsOf(ALICE)).toEqual([endpoint]);
	});

	it('wants a real boolean', async () => {
		const { db } = makeFakePushDb();
		for (const body of [{}, { enabled: 'yes' }, { enabled: 1 }, { enabled: null }]) {
			expect((await patch(ALICE, db, body)).status).toBe(400);
		}
	});
});
