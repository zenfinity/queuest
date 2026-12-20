import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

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

import { POST } from '../+server';
import { saveSubscription } from '$lib/server/push-store';
import { makeFakePushDb } from '$lib/server/push-test-db';
import { makeDevice, makeVapid } from '$lib/server/push-test-utils';
import { COALESCE_WINDOW_SECONDS, NOTIFY_LIMIT, NOTIFY_USER_LIMIT } from '$lib/server/notify';
import { trackedKeyCountForTests } from '$lib/server/rate-limit';

type Event = Parameters<typeof POST>[0];

const COLL = '11111111-1111-4111-8111-111111111111';
const COLL_B = '22222222-2222-4222-8222-222222222222';
const ALICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'; // owner
const BOB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CAROL = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const MALLORY = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'; // not a member

const TITLE_THE_MEMBER_ASKED_ABOUT = 'The Secret Title Nobody May Learn';
const FCM = (id: string) => `https://fcm.googleapis.com/fcm/send/${id}`;

function setup(lists = [list(COLL, 'Movie night'), list(COLL_B, 'Date night')]) {
	return makeFakePushDb({ lists });
}
function list(id: string, name: string, extra: Partial<{ deletedAt: string }> = {}) {
	return {
		id,
		name,
		ownerId: ALICE,
		members: { [ALICE]: 'owner' as const, [BOB]: 'member' as const, [CAROL]: 'member' as const },
		...extra
	};
}

function eventFor(
	userId: string | null,
	body: unknown,
	options: { id?: string; headers?: Record<string, string>; db?: unknown; context?: unknown } = {}
): Event {
	return {
		request: new Request('https://queuest.example/api', {
			method: 'POST',
			headers: { 'sec-fetch-site': 'same-origin', ...options.headers },
			body: typeof body === 'string' ? body : JSON.stringify(body)
		}),
		params: { id: options.id ?? COLL },
		locals: { user: userId ? { id: userId, email: `${userId}@example.com` } : null },
		platform: { env: { DB: options.db }, context: options.context },
		url: new URL('https://queuest.example/api')
	} as unknown as Event;
}

/** Every request the Worker made to a push service. */
let pushRequests: { url: string; init: RequestInit }[];
let pushStatus: number | Error;

beforeEach(() => {
	pushRequests = [];
	pushStatus = 201;
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
			pushRequests.push({ url: String(url), init: init! });
			if (pushStatus instanceof Error) throw pushStatus;
			return new Response(null, { status: pushStatus });
		})
	);
});
afterEach(() => {
	vi.unstubAllGlobals();
	mockEnv.VAPID_PRIVATE_KEY = undefined;
});

/** An owner with one subscribed device, and a Worker with a VAPID key. */
async function ownerWithDevice(fake = setup(), endpoint = FCM('alice-phone')) {
	const device = await makeDevice();
	await saveSubscription(fake.db, ALICE, { endpoint, ...device.keys });
	mockEnv.VAPID_PRIVATE_KEY = (await makeVapid()).secret;
	return { fake, device, endpoint };
}

const ask = (userId: string | null, fake: ReturnType<typeof setup>, over = {}) =>
	POST(eventFor(userId, { kind: 'removal_request' }, { db: fake.db, ...over }));

describe('POST /api/collections/:id/notify', () => {
	describe('who may signal', () => {
		it('needs a signed-in account', async () => {
			const fake = setup();
			expect((await ask(null, fake)).status).toBe(401);
		});

		it('refuses a cross-site request', async () => {
			const { fake } = await ownerWithDevice();
			const res = await POST(
				eventFor(
					BOB,
					{ kind: 'removal_request' },
					{ db: fake.db, headers: { 'sec-fetch-site': 'cross-site' } }
				)
			);
			expect(res.status).toBe(403);
			expect(pushRequests).toHaveLength(0);
		});

		it('is 404 for a list the caller is not in, the same as for one that does not exist', async () => {
			const { fake } = await ownerWithDevice();
			const stranger = await ask(MALLORY, fake);
			const missing = await ask(BOB, fake, { id: '99999999-9999-4999-8999-999999999999' });
			expect(stranger.status).toBe(404);
			expect(missing.status).toBe(404);
			expect(await stranger.json()).toEqual(await missing.json());
			expect(pushRequests).toHaveLength(0);
		});

		it('is 404 for an id that is not a list id, without touching the database', async () => {
			const fake = setup();
			const res = await ask(BOB, fake, { id: 'not-a-uuid' });
			expect(res.status).toBe(404);
			expect(fake.sql).toHaveLength(0);
		});

		it('is 503 when the database is not bound', async () => {
			const res = await POST(eventFor(BOB, { kind: 'removal_request' }, { db: undefined }));
			expect(res.status).toBe(503);
		});
	});

	describe('what may be signalled', () => {
		it('knows only the kinds it has words for', async () => {
			const { fake } = await ownerWithDevice();
			for (const body of [{ kind: 'new_season' }, { kind: 7 }, {}, { kind: null }, [], 'x']) {
				const res = await POST(eventFor(BOB, body, { db: fake.db }));
				expect(res.status, JSON.stringify(body)).toBe(400);
			}
			expect((await POST(eventFor(BOB, '{not json', { db: fake.db }))).status).toBe(400);
			expect(pushRequests).toHaveLength(0);
		});
	});

	describe('the alert', () => {
		it('goes to the owner’s device, and says the list and the kind, nothing more', async () => {
			const { fake, device, endpoint } = await ownerWithDevice();
			const res = await ask(BOB, fake);
			expect(res.status).toBe(202);

			expect(pushRequests).toHaveLength(1);
			expect(pushRequests[0].url).toBe(endpoint);
			const body = pushRequests[0].init.body as Uint8Array<ArrayBuffer>;
			const payload = JSON.parse(await device.read(body));
			expect(payload).toEqual({
				v: 1,
				kind: 'removal_request',
				list: 'Movie night',
				listId: COLL
			});
		});

		it('never carries a title or who asked: the signal has no such field, the payload no such text', async () => {
			const { fake, device } = await ownerWithDevice();
			// A client that sent more than a kind would be ignored, not forwarded.
			await POST(
				eventFor(
					BOB,
					{
						kind: 'removal_request',
						title: TITLE_THE_MEMBER_ASKED_ABOUT,
						requester: 'bob@example.com'
					},
					{ db: fake.db }
				)
			);
			const body = pushRequests[0].init.body as Uint8Array<ArrayBuffer>;
			const text = await device.read(body);
			expect(text).not.toContain('Secret Title');
			expect(text).not.toContain('bob@example.com');
			expect(text).not.toContain(BOB);
			expect(Object.keys(JSON.parse(text)).sort()).toEqual(['kind', 'list', 'listId', 'v']);
			// And nothing readable crossed to the push service.
			const raw = new TextDecoder().decode(body);
			expect(raw).not.toContain('Movie night');
			expect(JSON.stringify(pushRequests[0].init.headers)).not.toContain('Secret Title');
		});

		it('is one message per device the owner has opted in', async () => {
			const { fake } = await ownerWithDevice();
			const tablet = await makeDevice();
			await saveSubscription(fake.db, ALICE, { endpoint: FCM('alice-tablet'), ...tablet.keys });
			await ask(BOB, fake);
			expect(pushRequests.map((r) => r.url).sort()).toEqual([
				FCM('alice-phone'),
				FCM('alice-tablet')
			]);
		});

		it('names the list for the push service to collapse on, so undelivered repeats become one', async () => {
			const { fake } = await ownerWithDevice();
			await ask(BOB, fake);
			const headers = pushRequests[0].init.headers as Record<string, string>;
			expect(headers.Topic).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
			expect(headers.TTL).toBe('86400');
		});

		it('is not sent to the member who asked, to another member, or to another account', async () => {
			const { fake } = await ownerWithDevice();
			const bobsPhone = await makeDevice();
			await saveSubscription(fake.db, BOB, { endpoint: FCM('bob-phone'), ...bobsPhone.keys });
			await ask(BOB, fake);
			expect(pushRequests.map((r) => r.url)).toEqual([FCM('alice-phone')]);
		});
	});

	describe('when nothing is sent', () => {
		it('answers the same whether or not the owner has a device, so it is no way to find out', async () => {
			const withDevice = await ownerWithDevice();
			const a = await ask(BOB, withDevice.fake);
			const nobody = setup();
			mockEnv.VAPID_PRIVATE_KEY = (await makeVapid()).secret;
			const b = await ask(CAROL, nobody, { id: COLL_B });
			expect(a.status).toBe(b.status);
			expect(await a.json()).toEqual(await b.json());
		});

		it('skips an owner who has switched push off, and does not even read their devices', async () => {
			const { fake } = await ownerWithDevice();
			fake.muted.add(ALICE);
			fake.sql.length = 0; // forget the setup's own statements
			const res = await ask(BOB, fake);
			expect(res.status).toBe(202);
			expect(pushRequests).toHaveLength(0);
			expect(fake.sql.some((s) => s.includes('FROM push_subscriptions'))).toBe(false);
		});

		it('does nothing, and says nothing, when the Worker has no VAPID key', async () => {
			const { fake } = await ownerWithDevice();
			mockEnv.VAPID_PRIVATE_KEY = undefined;
			expect((await ask(BOB, fake)).status).toBe(202);
			expect(pushRequests).toHaveLength(0);
		});

		it('does nothing for a key that is not one', async () => {
			const { fake } = await ownerWithDevice();
			mockEnv.VAPID_PRIVATE_KEY = 'not a key';
			expect((await ask(BOB, fake)).status).toBe(202);
			expect(pushRequests).toHaveLength(0);
		});

		it('does nothing when the owner signals themself', async () => {
			const { fake } = await ownerWithDevice();
			expect((await ask(ALICE, fake)).status).toBe(202);
			expect(pushRequests).toHaveLength(0);
		});

		it('does nothing for a list that has been deleted', async () => {
			const fake = setup([list(COLL, 'Movie night', { deletedAt: 'then' })]);
			await ownerWithDevice(fake);
			expect((await ask(BOB, fake)).status).toBe(202);
			expect(pushRequests).toHaveLength(0);
		});
	});

	describe('a burst is one alert', () => {
		it('sends once for several signals on one list in a window, from one member or several', async () => {
			const { fake } = await ownerWithDevice();
			for (const who of [BOB, BOB, CAROL, BOB]) {
				expect((await ask(who, fake)).status).toBe(202);
			}
			expect(pushRequests).toHaveLength(1);
		});

		it('keeps one list’s alert from swallowing another’s', async () => {
			const { fake } = await ownerWithDevice();
			await ask(BOB, fake);
			await ask(BOB, fake, { id: COLL_B });
			expect(pushRequests).toHaveLength(2);
			const topics = pushRequests.map((r) => (r.init.headers as Record<string, string>).Topic);
			expect(new Set(topics).size).toBe(2);
		});

		it('window is long enough to matter and short enough that tomorrow’s request is heard', () => {
			expect(COALESCE_WINDOW_SECONDS).toBeGreaterThanOrEqual(300);
			expect(COALESCE_WINDOW_SECONDS).toBeLessThanOrEqual(3600);
		});
	});

	describe('rate limit', () => {
		it('stops one member flooding one list, with a 429', async () => {
			const { fake } = await ownerWithDevice();
			for (let i = 0; i < NOTIFY_LIMIT.max; i++) {
				expect((await ask(BOB, fake)).status).toBe(202);
			}
			expect((await ask(BOB, fake)).status).toBe(429);
		});

		it('counts per list and per member: another member, or another list, is unaffected', async () => {
			const { fake } = await ownerWithDevice();
			for (let i = 0; i < NOTIFY_LIMIT.max; i++) await ask(BOB, fake);
			expect((await ask(BOB, fake)).status).toBe(429);
			expect((await ask(CAROL, fake)).status).toBe(202);
			expect((await ask(BOB, fake, { id: COLL_B })).status).toBe(202);
		});

		// #384: the id is the caller's own, and a well-formed random one is still a
		// valid list id. If the per-list limiter ran before membership was known,
		// every one of them would start a key in the limiter's memory.
		it('does not start a counter for a list the caller is not in, however many ids it tries', async () => {
			const { fake } = await ownerWithDevice();
			for (let i = 0; i < 40; i++) {
				expect((await ask(MALLORY, fake, { id: crypto.randomUUID() })).status).toBe(404);
			}
			// Only the one per-account counter.
			expect(trackedKeyCountForTests()).toBe(1);
		});

		it('starts counters only for lists the caller is really in: one per list, one for the account', async () => {
			const { fake } = await ownerWithDevice();
			await ask(BOB, fake);
			await ask(BOB, fake, { id: COLL_B });
			// account + (COLL, BOB) + (COLL_B, BOB) + the burst counters for each list
			expect(trackedKeyCountForTests()).toBe(5);
		});

		it('caps what one account can ask in total, members or not, so ids can’t be used to hammer the database', async () => {
			const { fake } = await ownerWithDevice();
			for (let i = 0; i < NOTIFY_USER_LIMIT.max; i++) {
				expect((await ask(MALLORY, fake, { id: crypto.randomUUID() })).status).toBe(404);
			}
			const before = fake.sql.length;
			expect((await ask(MALLORY, fake, { id: crypto.randomUUID() })).status).toBe(429);
			expect(fake.sql.length).toBe(before); // refused before any database read
		});

		it('leaves other accounts alone when one is over its cap', async () => {
			const { fake } = await ownerWithDevice();
			for (let i = 0; i <= NOTIFY_USER_LIMIT.max; i++) {
				await ask(MALLORY, fake, { id: crypto.randomUUID() });
			}
			expect((await ask(BOB, fake)).status).toBe(202);
		});
	});

	describe('devices that are gone', () => {
		it('forgets a device the push service says is gone (410), and keeps the others', async () => {
			const { fake } = await ownerWithDevice();
			const tablet = await makeDevice();
			await saveSubscription(fake.db, ALICE, { endpoint: FCM('alice-tablet'), ...tablet.keys });
			vi.mocked(fetch).mockImplementation(async (url) => {
				pushRequests.push({ url: String(url), init: {} });
				return new Response(null, { status: String(url).includes('tablet') ? 410 : 201 });
			});
			await ask(BOB, fake);
			expect(fake.endpointsOf(ALICE)).toEqual([FCM('alice-phone')]);
		});

		it('forgets one on a 404 too', async () => {
			const { fake } = await ownerWithDevice();
			pushStatus = 404;
			await ask(BOB, fake);
			expect(fake.endpointsOf(ALICE)).toEqual([]);
		});

		it.each([[500], [429], [403], ['network']])(
			'keeps a device when all that happened is %s: it says nothing about the device',
			async (failure) => {
				const { fake } = await ownerWithDevice();
				pushStatus = failure === 'network' ? new Error('network') : (failure as number);
				const res = await ask(BOB, fake);
				expect(res.status).toBe(202);
				// It really was tried, so keeping it is a decision, not a skipped send.
				expect(pushRequests).toHaveLength(1);
				expect(fake.endpointsOf(ALICE)).toEqual([FCM('alice-phone')]);
			}
		);
	});

	describe('finishing after the answer', () => {
		it('hands the send to waitUntil where the platform has one, and answers without waiting', async () => {
			const { fake } = await ownerWithDevice();
			let pending: Promise<unknown> | undefined;
			const res = await ask(BOB, fake, {
				context: { waitUntil: (p: Promise<unknown>) => (pending = p) }
			});
			expect(res.status).toBe(202);
			expect(pending).toBeDefined();
			await pending;
			expect(pushRequests).toHaveLength(1);
		});

		it('still answers 202 if sending throws', async () => {
			const { fake } = await ownerWithDevice();
			pushStatus = new Error('boom');
			expect((await ask(BOB, fake)).status).toBe(202);
		});
	});
});
