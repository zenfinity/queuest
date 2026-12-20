// Web push, the device's side (#378). Opt-in only: nothing here runs on first
// load, and the browser's permission prompt is only ever asked for from the
// "Notify this device" switch in Settings, never on its own.
//
// Everything that touches the browser goes through a `PushEnv`, so the parts that
// matter (when it asks, what it sends, what it undoes when the server says no)
// are tested without one.
import { dev } from '$app/environment';
import { apiFetch } from './api-fetch';
import { b64urlDecode } from './base64url';
import { errorMessageOf } from './http';
import type { NotifyKind } from './push-payload';

// ── Can this device get push at all? ─────────────────────────────────────────

/** What the Settings control should offer on this device:
 *  - `ready`: it can subscribe (the browser may still ask permission).
 *  - `blocked`: permission was refused earlier; only the browser's own settings can undo that.
 *  - `ios-home-screen`: iPhone and iPad deliver web push only to an app added to the
 *    Home Screen, so from a Safari tab there is nothing to turn on. Said, not hidden.
 *  - `unsupported`: no Push API (an old browser, or iOS before 16.4). */
export type PushSupport = 'ready' | 'blocked' | 'ios-home-screen' | 'unsupported';

export interface SupportEnv {
	userAgent: string;
	platform: string;
	maxTouchPoints: number;
	/** Running as an installed app (the Home Screen), not a browser tab. */
	standalone: boolean;
	hasServiceWorker: boolean;
	hasPushManager: boolean;
	hasNotification: boolean;
	permission: NotificationPermission | null;
}

export function isIos(env: Pick<SupportEnv, 'userAgent' | 'platform' | 'maxTouchPoints'>): boolean {
	if (/iPhone|iPad|iPod/.test(env.userAgent)) return true;
	// iPadOS 13+ says it is a Mac; a Mac has no touch screen.
	return env.platform === 'MacIntel' && env.maxTouchPoints > 1;
}

export function pushSupport(env: SupportEnv): PushSupport {
	// First, and before looking for the Push API: in a Safari tab it is simply
	// absent, which would read as "unsupported" when the real answer is "install it".
	if (isIos(env) && !env.standalone) return 'ios-home-screen';
	if (!env.hasServiceWorker || !env.hasPushManager || !env.hasNotification) return 'unsupported';
	if (env.permission === 'denied') return 'blocked';
	return 'ready';
}

export function browserSupportEnv(): SupportEnv {
	const hasNotification = 'Notification' in window;
	return {
		userAgent: navigator.userAgent,
		platform: navigator.platform,
		maxTouchPoints: navigator.maxTouchPoints ?? 0,
		standalone:
			(navigator as { standalone?: boolean }).standalone === true ||
			window.matchMedia?.('(display-mode: standalone)').matches === true,
		// The worker is not registered under `vite dev` (see pwa.ts), so there is nothing to subscribe through.
		hasServiceWorker: !dev && 'serviceWorker' in navigator,
		hasPushManager: 'PushManager' in window,
		hasNotification,
		permission: hasNotification ? Notification.permission : null
	};
}

// ── Subscribing ──────────────────────────────────────────────────────────────

interface BrowserSubscription {
	endpoint: string;
	options?: { applicationServerKey?: ArrayBuffer | null };
	toJSON(): unknown;
	unsubscribe(): Promise<boolean>;
}

export interface PushEnv {
	permission(): NotificationPermission;
	requestPermission(): Promise<NotificationPermission>;
	/** The app's service worker registration. With `wait`, waits for it to be
	 *  active (for a moment); without, null when there isn't one. */
	registration(wait: boolean): Promise<{
		pushManager: {
			getSubscription(): Promise<BrowserSubscription | null>;
			subscribe(options: {
				userVisibleOnly: boolean;
				applicationServerKey: Uint8Array<ArrayBuffer>;
			}): Promise<BrowserSubscription>;
		};
	} | null>;
	api: typeof fetch;
}

const READY_TIMEOUT_MS = 5000;

export function browserPushEnv(): PushEnv {
	return {
		permission: () => Notification.permission,
		requestPermission: () => Notification.requestPermission(),
		async registration(wait) {
			if (!('serviceWorker' in navigator)) return null;
			if (!wait) return (await navigator.serviceWorker.getRegistration()) ?? null;
			return await Promise.race([
				navigator.serviceWorker.ready,
				new Promise<null>((resolve) => setTimeout(() => resolve(null), READY_TIMEOUT_MS))
			]);
		},
		api: apiFetch
	};
}

/** What the server says about push for this account. */
export interface PushSettings {
	/** The Worker has a VAPID key, so a push can be sent at all. */
	configured: boolean;
	/** The key to subscribe with. */
	publicKey: string | null;
	/** The account-wide switch. */
	enabled: boolean;
}

export async function loadPushSettings(env: PushEnv): Promise<PushSettings | null> {
	try {
		const res = await env.api('/api/push');
		if (!res.ok) return null;
		const data = (await res.json()) as Partial<PushSettings>;
		return {
			configured: data.configured === true,
			publicKey: typeof data.publicKey === 'string' ? data.publicKey : null,
			enabled: data.enabled !== false
		};
	} catch {
		return null;
	}
}

export type PushResult = { ok: true } | { ok: false; error: string };

/** Why turning push on for this device didn't happen. The Settings control owns
 *  the wording for each; this only says which it was.
 *  - `not-configured`: the server has no key to subscribe with.
 *  - `blocked`: the browser refuses notifications for this site (already, or just now).
 *  - `dismissed`: the permission prompt was closed without an answer.
 *  - `no-worker`: the background worker isn't running yet.
 *  - `refused`: the server rejected the subscription.
 *  - `failed`: the browser threw while subscribing. */
export type EnableFailure =
	'not-configured' | 'blocked' | 'dismissed' | 'no-worker' | 'refused' | 'failed';

/** `message` is the server's or the browser's own words for `refused` and
 *  `failed`, and empty when it had none. */
export type EnableResult = { ok: true } | { ok: false; reason: EnableFailure; message?: string };

function sameKey(existing: ArrayBuffer | null | undefined, wanted: Uint8Array): boolean {
	if (!existing) return false;
	const a = new Uint8Array(existing);
	return a.length === wanted.length && a.every((byte, i) => byte === wanted[i]);
}

/** Tells the server about this device's subscription. Idempotent (an upsert). */
function registerSubscription(env: PushEnv, subscription: BrowserSubscription): Promise<Response> {
	return env.api('/api/push', {
		method: 'PUT',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ subscription: subscription.toJSON() })
	});
}

/** Does this device already have a subscription? (Without asking for anything.) */
export async function hasThisDeviceSubscribed(env: PushEnv): Promise<boolean> {
	try {
		const reg = await env.registration(false);
		return (await reg?.pushManager.getSubscription()) != null;
	} catch {
		return false;
	}
}

/**
 * Turns push on for this device: asks the browser's permission (the one place
 * that ever does), subscribes, and tells the server. Called from a tap, and
 * given the public key up front so nothing is awaited between the tap and the
 * permission prompt: Safari only shows the prompt for a call made straight from
 * the user's gesture.
 *
 * If the server refuses the subscription, the browser's is undone, so a device
 * is never left subscribed to something the server doesn't know about.
 */
export async function enableThisDevice(
	env: PushEnv,
	publicKey: string | null
): Promise<EnableResult> {
	if (!publicKey) return { ok: false, reason: 'not-configured' };
	if (env.permission() === 'denied') return { ok: false, reason: 'blocked' };
	if (env.permission() !== 'granted') {
		const answer = await env.requestPermission();
		if (answer === 'denied') return { ok: false, reason: 'blocked' };
		if (answer !== 'granted') return { ok: false, reason: 'dismissed' };
	}

	try {
		const reg = await env.registration(true);
		if (!reg) return { ok: false, reason: 'no-worker' };
		const key = b64urlDecode(publicKey);
		let subscription = await reg.pushManager.getSubscription();
		// A subscription made for a different server key can never receive from this one.
		if (subscription && !sameKey(subscription.options?.applicationServerKey, key)) {
			await subscription.unsubscribe();
			subscription = null;
		}
		const created = !subscription;
		subscription ??= await reg.pushManager.subscribe({
			userVisibleOnly: true,
			applicationServerKey: key
		});

		const res = await registerSubscription(env, subscription);
		if (!res.ok) {
			if (created) await subscription.unsubscribe().catch(() => {});
			return { ok: false, reason: 'refused', message: await errorMessageOf(res, '') };
		}
		return { ok: true };
	} catch (e) {
		return { ok: false, reason: 'failed', message: e instanceof Error ? e.message : '' };
	}
}

/**
 * Turns push off for this device: the server forgets it, then the browser
 * drops its subscription. The server goes first, because once the browser's is
 * gone there is no endpoint left to name. Best effort throughout: one that
 * can't reach the server still drops the browser's, which makes the server's
 * copy dead (the push service answers 410 and it is forgotten on the next send).
 */
export async function disableThisDevice(
	env: PushEnv,
	options: { server?: boolean } = {}
): Promise<void> {
	try {
		const reg = await env.registration(false);
		const subscription = await reg?.pushManager.getSubscription();
		if (!subscription) return;
		if (options.server !== false) {
			await env
				.api('/api/push', {
					method: 'DELETE',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ endpoint: subscription.endpoint })
				})
				.catch(() => {});
		}
		await subscription.unsubscribe().catch(() => {});
	} catch {
		// Nothing useful to do: this runs on the way out (sign-out, deleting the account).
	}
}

/**
 * Settings was opened on a device that is already subscribed: say so to the
 * server again. Idempotent, and it quietly repairs the two ways the server can
 * have lost it (the push service reported it gone while the browser still holds
 * it, or another account registered this browser in between).
 */
export async function refreshThisDevice(env: PushEnv): Promise<void> {
	try {
		if (env.permission() !== 'granted') return;
		const reg = await env.registration(false);
		const subscription = await reg?.pushManager.getSubscription();
		if (!subscription) return;
		await registerSubscription(env, subscription);
	} catch {
		// Next time.
	}
}

/** The account-wide switch: off pauses every device without forgetting any. */
export async function setAccountAlerts(env: PushEnv, enabled: boolean): Promise<PushResult> {
	try {
		const res = await env.api('/api/push', {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ enabled })
		});
		return res.ok
			? { ok: true }
			: { ok: false, error: await errorMessageOf(res, 'Could not save that. Try again.') };
	} catch {
		return { ok: false, error: 'Could not save that. Try again.' };
	}
}

// ── Signalling ───────────────────────────────────────────────────────────────

/**
 * Tells a list's owner, through the server, that something happened on it. The
 * body is the kind of event and nothing else: the server can't read the list
 * and is not told what changed or who changed it. Best effort and silent on
 * failure, because the in-app request already worked and this only adds an alert.
 */
export async function notifyList(
	collectionId: string,
	kind: NotifyKind,
	api: typeof fetch = apiFetch
): Promise<void> {
	try {
		await api(`/api/collections/${encodeURIComponent(collectionId)}/notify`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ kind })
		});
	} catch {
		// Offline, or the server is down: the owner will see the request in the app.
	}
}
