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

async function messageOf(res: Response, fallback: string): Promise<string> {
	try {
		const data = (await res.json()) as { error?: unknown };
		if (typeof data.error === 'string') return data.error;
	} catch {
		// not JSON
	}
	return fallback;
}

function sameKey(existing: ArrayBuffer | null | undefined, wanted: Uint8Array): boolean {
	if (!existing) return false;
	const a = new Uint8Array(existing);
	return a.length === wanted.length && a.every((byte, i) => byte === wanted[i]);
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
): Promise<PushResult> {
	if (!publicKey) return { ok: false, error: "Push alerts aren't set up on this server yet." };
	if (env.permission() === 'denied') {
		return {
			ok: false,
			error:
				"Notifications are blocked for Queuest in this browser. Allow them in the site's settings, then try again."
		};
	}
	if (env.permission() !== 'granted') {
		const answer = await env.requestPermission();
		if (answer !== 'granted') {
			return {
				ok: false,
				error:
					answer === 'denied'
						? "Notifications are blocked for Queuest in this browser. Allow them in the site's settings, then try again."
						: "Notifications weren't allowed, so this device won't be alerted."
			};
		}
	}

	try {
		const reg = await env.registration(true);
		if (!reg) {
			return {
				ok: false,
				error: "Queuest's background worker isn't running yet. Reload the page and try again."
			};
		}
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

		const res = await env.api('/api/push', {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ subscription: subscription.toJSON() })
		});
		if (!res.ok) {
			if (created) await subscription.unsubscribe().catch(() => {});
			return {
				ok: false,
				error: await messageOf(res, 'Could not turn on alerts for this device. Try again.')
			};
		}
		return { ok: true };
	} catch (e) {
		return {
			ok: false,
			error:
				e instanceof Error && e.message ? e.message : 'Could not turn on alerts for this device.'
		};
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
		await env.api('/api/push', {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ subscription: subscription.toJSON() })
		});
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
			: { ok: false, error: await messageOf(res, 'Could not save that. Try again.') };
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
