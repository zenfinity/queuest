import { describe, it, expect, vi } from 'vitest';
import 'fake-indexeddb/auto';
import {
	disableThisDevice,
	enableThisDevice,
	hasThisDeviceSubscribed,
	isIos,
	loadPushSettings,
	notifyList,
	pushSupport,
	refreshThisDevice,
	setAccountAlerts,
	type PushEnv,
	type SupportEnv
} from './push';
import { b64urlDecode } from './base64url';
import { expectJsonRequest } from './test-fixtures';
import { disableSync, getSyncStatus } from './sync';
import { setSyncDek } from './db';
import { generateShareKey, importDek } from './crypto';

// ── Can this device get push? ────────────────────────────────────────────────

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15';
const MAC_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15';
const CHROME =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36';

function support(over: Partial<SupportEnv> = {}): SupportEnv {
	return {
		userAgent: CHROME,
		platform: 'Win32',
		maxTouchPoints: 0,
		standalone: false,
		hasServiceWorker: true,
		hasPushManager: true,
		hasNotification: true,
		permission: 'default',
		...over
	};
}

describe('pushSupport', () => {
	it('is ready where the Push API is, before anything has been asked', () => {
		expect(pushSupport(support())).toBe('ready');
		expect(pushSupport(support({ permission: 'granted' }))).toBe('ready');
	});

	it('tells an iPhone in a Safari tab to use the Home Screen app, instead of saying nothing works', () => {
		// In a tab Safari has no PushManager at all; that must not read as "unsupported".
		const tab = support({
			userAgent: IPHONE,
			platform: 'iPhone',
			maxTouchPoints: 5,
			hasPushManager: false,
			hasNotification: false,
			permission: null
		});
		expect(pushSupport(tab)).toBe('ios-home-screen');
	});

	it('recognises an iPad that says it is a Mac', () => {
		const ipad = support({
			userAgent: MAC_SAFARI,
			platform: 'MacIntel',
			maxTouchPoints: 5,
			hasPushManager: false
		});
		expect(isIos(ipad)).toBe(true);
		expect(pushSupport(ipad)).toBe('ios-home-screen');
		// A real Mac has no touch screen, and gets push in the browser.
		const mac = support({ userAgent: MAC_SAFARI, platform: 'MacIntel', maxTouchPoints: 0 });
		expect(isIos(mac)).toBe(false);
		expect(pushSupport(mac)).toBe('ready');
	});

	it('is ready on an iPhone once the app is on the Home Screen (iOS 16.4+)', () => {
		const installed = support({
			userAgent: IPHONE,
			platform: 'iPhone',
			maxTouchPoints: 5,
			standalone: true
		});
		expect(pushSupport(installed)).toBe('ready');
	});

	it('is unsupported on an installed iPhone app that is older than 16.4: no Push API', () => {
		const old = support({
			userAgent: IPHONE,
			platform: 'iPhone',
			maxTouchPoints: 5,
			standalone: true,
			hasPushManager: false
		});
		expect(pushSupport(old)).toBe('unsupported');
	});

	it('is unsupported without a service worker, the Push API or notifications', () => {
		expect(pushSupport(support({ hasServiceWorker: false }))).toBe('unsupported');
		expect(pushSupport(support({ hasPushManager: false }))).toBe('unsupported');
		expect(pushSupport(support({ hasNotification: false, permission: null }))).toBe('unsupported');
	});

	it('is blocked once permission was refused, which only the browser’s own settings can undo', () => {
		expect(pushSupport(support({ permission: 'denied' }))).toBe('blocked');
	});
});

// ── The browser, faked ───────────────────────────────────────────────────────

const KEY =
	'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8';
const OTHER_KEY =
	'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4';
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/device-1';

function fakeSubscription(key: string = KEY, endpoint = ENDPOINT) {
	const keys = { p256dh: 'p256dh-value', auth: 'auth-value' };
	return {
		endpoint,
		options: { applicationServerKey: b64urlDecode(key).buffer as ArrayBuffer },
		toJSON: () => ({ endpoint, expirationTime: null, keys }),
		unsubscribe: vi.fn(async () => true)
	};
}

function makeEnv(
	options: {
		permission?: NotificationPermission;
		answer?: NotificationPermission;
		existing?: ReturnType<typeof fakeSubscription> | null;
		registered?: boolean;
		api?: (url: string, init: RequestInit) => Response | Promise<Response>;
		subscribeError?: Error;
	} = {}
) {
	let permission = options.permission ?? 'default';
	const created = fakeSubscription();
	let current = options.existing ?? null;
	const calls: { url: string; init: RequestInit }[] = [];
	const subscribe = vi.fn(async () => {
		if (options.subscribeError) throw options.subscribeError;
		current = created;
		return created;
	});
	const requestPermission = vi.fn(async () => {
		permission = options.answer ?? 'granted';
		return permission;
	});
	const env: PushEnv = {
		permission: () => permission,
		requestPermission,
		registration: async () =>
			options.registered === false
				? null
				: { pushManager: { getSubscription: async () => current, subscribe } },
		api: (async (url: string, init: RequestInit = {}) => {
			calls.push({ url, init });
			return options.api ? options.api(url, init) : new Response(null, { status: 204 });
		}) as typeof fetch
	};
	return { env, calls, subscribe, requestPermission, created };
}

const bodyOf = (call: { init: RequestInit }) => JSON.parse(call.init.body as string);

describe('enableThisDevice', () => {
	it('asks the browser for permission, once, and only because it was called', async () => {
		const t = makeEnv({ permission: 'default' });
		expect(t.requestPermission).not.toHaveBeenCalled();
		expect(await enableThisDevice(t.env, KEY)).toEqual({ ok: true });
		expect(t.requestPermission).toHaveBeenCalledTimes(1);
	});

	it('does not ask again when permission was already granted', async () => {
		const t = makeEnv({ permission: 'granted' });
		await enableThisDevice(t.env, KEY);
		expect(t.requestPermission).not.toHaveBeenCalled();
	});

	it('asks before anything else is awaited, so Safari treats it as coming from the tap', async () => {
		const order: string[] = [];
		const t = makeEnv({ permission: 'default' });
		t.requestPermission.mockImplementation(async () => {
			order.push('permission');
			return 'granted';
		});
		const original = t.env.registration;
		t.env.registration = async (wait) => {
			order.push('registration');
			return original(wait);
		};
		await enableThisDevice(t.env, KEY);
		expect(order[0]).toBe('permission');
	});

	it('subscribes for visible notifications with the server’s own key', async () => {
		const t = makeEnv({ permission: 'granted' });
		await enableThisDevice(t.env, KEY);
		expect(t.subscribe).toHaveBeenCalledTimes(1);
		const options = (t.subscribe.mock.calls[0] as unknown[])[0] as {
			userVisibleOnly: boolean;
			applicationServerKey: Uint8Array;
		};
		expect(options.userVisibleOnly).toBe(true);
		expect([...options.applicationServerKey]).toEqual([...b64urlDecode(KEY)]);
	});

	it('sends the server the subscription and nothing else', async () => {
		const t = makeEnv({ permission: 'granted' });
		await enableThisDevice(t.env, KEY);
		expect(t.calls).toHaveLength(1);
		expect(t.calls[0].url).toBe('/api/push');
		expect(expectJsonRequest(t.calls[0].init, 'PUT')).toEqual({ subscription: t.created.toJSON() });
	});

	it('does not even ask when there is no key to subscribe with', async () => {
		const t = makeEnv();
		const result = await enableThisDevice(t.env, null);
		expect(result).toEqual({ ok: false, reason: 'not-configured' });
		expect(t.requestPermission).not.toHaveBeenCalled();
		expect(t.calls).toHaveLength(0);
	});

	it('does not ask, and says why, when notifications are already blocked', async () => {
		const t = makeEnv({ permission: 'denied' });
		const result = await enableThisDevice(t.env, KEY);
		expect(result).toEqual({ ok: false, reason: 'blocked' });
		expect(t.requestPermission).not.toHaveBeenCalled();
		expect(t.subscribe).not.toHaveBeenCalled();
	});

	it('stops, and subscribes to nothing, when permission is refused or dismissed', async () => {
		const denied = makeEnv({ answer: 'denied' });
		const r1 = await enableThisDevice(denied.env, KEY);
		expect(r1).toEqual({ ok: false, reason: 'blocked' });
		expect(denied.subscribe).not.toHaveBeenCalled();
		expect(denied.calls).toHaveLength(0);

		const dismissed = makeEnv({ answer: 'default' });
		const r2 = await enableThisDevice(dismissed.env, KEY);
		expect(r2).toEqual({ ok: false, reason: 'dismissed' });
		expect(dismissed.subscribe).not.toHaveBeenCalled();
	});

	it('undoes the browser’s subscription when the server refuses it, so nothing is half on', async () => {
		const t = makeEnv({
			permission: 'granted',
			api: () =>
				new Response(JSON.stringify({ error: 'Push service not supported' }), { status: 400 })
		});
		const result = await enableThisDevice(t.env, KEY);
		expect(result).toEqual({ ok: false, reason: 'refused', message: 'Push service not supported' });
		expect(t.created.unsubscribe).toHaveBeenCalledTimes(1);
	});

	it('leaves a subscription that was already there alone when the server refuses a retry', async () => {
		const existing = fakeSubscription();
		const t = makeEnv({
			permission: 'granted',
			existing,
			api: () => new Response(JSON.stringify({ error: 'nope' }), { status: 503 })
		});
		await enableThisDevice(t.env, KEY);
		expect(existing.unsubscribe).not.toHaveBeenCalled();
	});

	it('reuses a subscription it already has for this key, without making another', async () => {
		const existing = fakeSubscription(KEY);
		const t = makeEnv({ permission: 'granted', existing });
		expect(await enableThisDevice(t.env, KEY)).toEqual({ ok: true });
		expect(t.subscribe).not.toHaveBeenCalled();
		expect(bodyOf(t.calls[0])).toEqual({ subscription: existing.toJSON() });
	});

	it('replaces a subscription made for another key, which could never receive from this server', async () => {
		const stale = fakeSubscription(OTHER_KEY);
		const t = makeEnv({ permission: 'granted', existing: stale });
		expect(await enableThisDevice(t.env, KEY)).toEqual({ ok: true });
		expect(stale.unsubscribe).toHaveBeenCalledTimes(1);
		expect(t.subscribe).toHaveBeenCalledTimes(1);
	});

	it('says so when the background worker is not there to subscribe through', async () => {
		const t = makeEnv({ permission: 'granted', registered: false });
		const result = await enableThisDevice(t.env, KEY);
		expect(result).toEqual({ ok: false, reason: 'no-worker' });
	});

	it('is refused without a message when the server gave none, and the caller words it', async () => {
		const t = makeEnv({
			permission: 'granted',
			api: () => new Response('<html>', { status: 502 })
		});
		expect(await enableThisDevice(t.env, KEY)).toEqual({
			ok: false,
			reason: 'refused',
			message: ''
		});
	});

	it('turns a throw from the browser into a message, not a crash', async () => {
		const t = makeEnv({
			permission: 'granted',
			subscribeError: new Error('Registration failed - push service error')
		});
		const result = await enableThisDevice(t.env, KEY);
		expect(result).toEqual({
			ok: false,
			reason: 'failed',
			message: 'Registration failed - push service error'
		});
	});
});

describe('disableThisDevice', () => {
	it('tells the server which device, then drops the browser’s subscription', async () => {
		const existing = fakeSubscription();
		const t = makeEnv({ existing });
		await disableThisDevice(t.env);
		expect(t.calls).toHaveLength(1);
		expect(expectJsonRequest(t.calls[0].init, 'DELETE')).toEqual({ endpoint: ENDPOINT });
		expect(existing.unsubscribe).toHaveBeenCalledTimes(1);
	});

	it('still drops the browser’s subscription when the server can’t be reached', async () => {
		const existing = fakeSubscription();
		const t = makeEnv({
			existing,
			api: () => {
				throw new Error('offline');
			}
		});
		await expect(disableThisDevice(t.env)).resolves.toBeUndefined();
		expect(existing.unsubscribe).toHaveBeenCalledTimes(1);
	});

	it('skips the server when asked to, for after the account is already gone', async () => {
		const existing = fakeSubscription();
		const t = makeEnv({ existing });
		await disableThisDevice(t.env, { server: false });
		expect(t.calls).toHaveLength(0);
		expect(existing.unsubscribe).toHaveBeenCalledTimes(1);
	});

	it('does nothing, quietly, for a device that never subscribed or has no worker', async () => {
		const none = makeEnv({ existing: null });
		await disableThisDevice(none.env);
		expect(none.calls).toHaveLength(0);
		const noWorker = makeEnv({ registered: false });
		await expect(disableThisDevice(noWorker.env)).resolves.toBeUndefined();
	});
});

describe('hasThisDeviceSubscribed / refreshThisDevice', () => {
	it('reads whether the browser holds a subscription, without asking for anything', async () => {
		expect(await hasThisDeviceSubscribed(makeEnv({ existing: fakeSubscription() }).env)).toBe(true);
		expect(await hasThisDeviceSubscribed(makeEnv({ existing: null }).env)).toBe(false);
		expect(await hasThisDeviceSubscribed(makeEnv({ registered: false }).env)).toBe(false);
	});

	it('says an existing subscription to the server again, which mends one the server lost', async () => {
		const existing = fakeSubscription();
		const t = makeEnv({ permission: 'granted', existing });
		await refreshThisDevice(t.env);
		expect(t.calls).toHaveLength(1);
		expect(expectJsonRequest(t.calls[0].init, 'PUT')).toEqual({ subscription: existing.toJSON() });
		expect(t.requestPermission).not.toHaveBeenCalled();
	});

	it('does nothing without permission or a subscription, and never subscribes by itself', async () => {
		const noPermission = makeEnv({ permission: 'default', existing: fakeSubscription() });
		await refreshThisDevice(noPermission.env);
		expect(noPermission.calls).toHaveLength(0);
		const noSubscription = makeEnv({ permission: 'granted', existing: null });
		await refreshThisDevice(noSubscription.env);
		expect(noSubscription.calls).toHaveLength(0);
		expect(noSubscription.subscribe).not.toHaveBeenCalled();
	});
});

describe('the account’s switch and settings', () => {
	it('PATCHes the switch', async () => {
		const t = makeEnv();
		expect(await setAccountAlerts(t.env, false)).toEqual({ ok: true });
		expect(expectJsonRequest(t.calls[0].init, 'PATCH')).toEqual({ enabled: false });
	});

	it('reports a failure instead of pretending it saved', async () => {
		const t = makeEnv({
			api: () => new Response(JSON.stringify({ error: 'Too many requests' }), { status: 429 })
		});
		expect(await setAccountAlerts(t.env, true)).toEqual({ ok: false, error: 'Too many requests' });
		const offline = makeEnv({
			api: () => {
				throw new Error('offline');
			}
		});
		expect(await setAccountAlerts(offline.env, true)).toMatchObject({ ok: false });
	});

	it('reads what the server says about push, and is null when it can’t', async () => {
		const ok = makeEnv({
			api: () => Response.json({ configured: true, publicKey: KEY, enabled: false })
		});
		expect(await loadPushSettings(ok.env)).toEqual({
			configured: true,
			publicKey: KEY,
			enabled: false
		});
		const off = makeEnv({ api: () => Response.json({ configured: false, publicKey: null }) });
		expect(await loadPushSettings(off.env)).toEqual({
			configured: false,
			publicKey: null,
			enabled: true
		});
		const down = makeEnv({ api: () => new Response(null, { status: 401 }) });
		expect(await loadPushSettings(down.env)).toBeNull();
		const offline = makeEnv({
			api: () => {
				throw new Error('offline');
			}
		});
		expect(await loadPushSettings(offline.env)).toBeNull();
	});
});

describe('notifyList', () => {
	const LIST = '11111111-1111-4111-8111-111111111111';

	it('sends the kind of event and nothing else: no title, no person', async () => {
		const api = vi.fn(async () => new Response(null, { status: 202 }));
		await notifyList(LIST, 'removal_request', api as unknown as typeof fetch);
		expect(api).toHaveBeenCalledTimes(1);
		const [url, init] = api.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe(`/api/collections/${LIST}/notify`);
		expect(expectJsonRequest(init, 'POST')).toEqual({ kind: 'removal_request' });
	});

	it('goes out through the session-aware fetch by default: a 401 flags the expired sign-in', async () => {
		// Only a device that is signed in can have an expired sign-in.
		await setSyncDek(await importDek(await generateShareKey(), false));
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(null, { status: 401 }))
		);
		try {
			await notifyList(LIST, 'removal_request');
			await vi.waitFor(() => expect(getSyncStatus().sessionExpired).toBe(true));
		} finally {
			vi.unstubAllGlobals();
			await disableSync();
		}
	});

	it('never throws: the request itself already worked, this only adds an alert', async () => {
		const api = vi.fn(async () => {
			throw new Error('offline');
		});
		await expect(
			notifyList(LIST, 'removal_request', api as unknown as typeof fetch)
		).resolves.toBeUndefined();
	});
});
