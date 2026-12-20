import { test, expect, type Page } from '@playwright/test';
import { uniqueEmail, signUp } from './helpers';

// Web push (#378): the Settings control that opts a device in. Playwright has no
// push service to subscribe to and no permission prompt to answer, so what is
// faked here is exactly and only the browser's side of that: the Push API and the
// notification permission. Everything else runs for real: the Settings UI, the
// service worker, the API routes and the local database.
//
// And the server's side of /api/push GET is stubbed, because a Worker secret
// (the VAPID key) is not something this suite should invent. That endpoint's own
// answers are covered by its unit tests; what is checked here is what the page
// does with them.

test.use({ serviceWorkers: 'allow' });

const PUBLIC_KEY =
	'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8';

declare global {
	interface Window {
		__push: { permissionRequests: number; subscribed: boolean; endpoint: string };
	}
}

/** Replaces the browser's push surface with one that records what asks of it.
 *  Like a real browser, it keeps its permission and its subscription across a
 *  reload (in sessionStorage, which is per tab); the counters are the page's own. */
async function fakePushBrowser(page: Page, options: { answer?: 'granted' | 'denied' } = {}) {
	await page.addInitScript(
		({ answer, key }) => {
			const store = window.sessionStorage;
			const bytes = (n: number, first?: number) => {
				const out = new Uint8Array(n);
				crypto.getRandomValues(out);
				if (first !== undefined) out[0] = first;
				return btoa(String.fromCharCode(...out))
					.replace(/\+/g, '-')
					.replace(/\//g, '_')
					.replace(/=+$/, '');
			};
			const remember = (name: string, make: () => string) => {
				const kept = store.getItem(name);
				if (kept) return kept;
				const made = make();
				store.setItem(name, made);
				return made;
			};
			const endpoint = remember(
				'e2e-push-endpoint',
				() => `https://fcm.googleapis.com/fcm/send/e2e-${Math.random().toString(36).slice(2)}`
			);
			const keys = {
				p256dh: remember('e2e-push-p256dh', () => bytes(65, 4)),
				auth: remember('e2e-push-auth', () => bytes(16))
			};
			const state = {
				permissionRequests: 0,
				subscribed: store.getItem('e2e-push-subscribed') === '1',
				endpoint
			};
			window.__push = state;
			const setSubscribed = (value: boolean) => {
				state.subscribed = value;
				store.setItem('e2e-push-subscribed', value ? '1' : '0');
			};

			let permission = (store.getItem('e2e-push-permission') ??
				'default') as NotificationPermission;
			Object.defineProperty(Notification, 'permission', {
				configurable: true,
				get: () => permission
			});
			Notification.requestPermission = async () => {
				state.permissionRequests++;
				permission = answer;
				store.setItem('e2e-push-permission', permission);
				return permission;
			};

			const decoded = Uint8Array.from(
				atob(key.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (key.length % 4)) % 4)),
				(c) => c.charCodeAt(0)
			);
			const subscription = {
				endpoint,
				options: { applicationServerKey: decoded.buffer },
				toJSON: () => ({ endpoint, expirationTime: null, keys }),
				unsubscribe: async () => {
					setSubscribed(false);
					return true;
				}
			};
			PushManager.prototype.getSubscription = async () => (state.subscribed ? subscription : null);
			PushManager.prototype.subscribe = async () => {
				setSubscribed(true);
				return subscription;
			};
		},
		{ answer: options.answer ?? 'granted', key: PUBLIC_KEY }
	);

	// This server has no VAPID key (it is a Worker secret), so say it has one.
	await page.route('**/api/push', async (route) => {
		if (route.request().method() !== 'GET') return route.continue();
		await route.fulfill({
			json: { configured: true, publicKey: PUBLIC_KEY, enabled: true }
		});
	});
}

const notifications = (page: Page) =>
	page.locator('section', { has: page.getByRole('heading', { name: 'Notifications' }) });

const isPush = (method: string) => (r: { url(): string; method(): string }) =>
	new URL(r.url()).pathname === '/api/push' && r.method() === method;

// #381: the section used to pick what to show from the browser alone and only
// then wait for the server, so for as long as GET /api/push was in flight it
// offered a switch whose key had not arrived. A tap then said "not set up", and
// that message stayed after the settings came in.
test('while its settings are still loading it says so, and offers nothing to tap', async ({
	page
}) => {
	await fakePushBrowser(page);
	await signUp(page, uniqueEmail());

	let release!: () => void;
	const gate = new Promise<void>((resolve) => (release = resolve));
	await page.route('**/api/push', async (route) => {
		if (route.request().method() !== 'GET') return route.fallback();
		await gate;
		await route.fallback();
	});
	await page.goto('/settings');
	const section = notifications(page);

	await expect(section.getByText('Checking this device…')).toBeVisible();
	await expect(section.getByRole('switch')).toHaveCount(0);
	await expect(section.getByRole('alert')).toHaveCount(0);

	release();
	await expect(section.getByRole('switch', { name: 'Notify this device' })).toBeVisible();
	await expect(section.getByText('Checking this device…')).toHaveCount(0);
	await expect(section.getByRole('alert')).toHaveCount(0);
});

test('turning it on is the only thing that asks, and it registers this device; turning it off forgets it', async ({
	page
}) => {
	await fakePushBrowser(page);
	await signUp(page, uniqueEmail());
	await page.goto('/settings');
	const section = notifications(page);
	const device = section.getByRole('switch', { name: 'Notify this device' });

	// Shown, off, and nothing has been asked of the browser.
	await expect(device).toHaveAttribute('aria-checked', 'false');
	await expect(section.getByText(/never the title or who asked/)).toBeVisible();
	expect(await page.evaluate(() => window.__push.permissionRequests)).toBe(0);
	await expect(section.getByRole('switch', { name: 'Send alerts to my devices' })).toHaveCount(0);

	// On: asks once, and sends the server this device's subscription and nothing else.
	const registered = page.waitForRequest(isPush('PUT'));
	await device.click();
	const request = await registered;
	await expect(device).toHaveAttribute('aria-checked', 'true');
	expect(await page.evaluate(() => window.__push.permissionRequests)).toBe(1);
	const body = request.postDataJSON();
	expect(Object.keys(body)).toEqual(['subscription']);
	expect(Object.keys(body.subscription).sort()).toEqual(['endpoint', 'expirationTime', 'keys']);
	expect(body.subscription.endpoint).toBe(await page.evaluate(() => window.__push.endpoint));
	expect((await request.response())?.status()).toBe(204);

	// The account's own switch appears, and pausing it is saved without losing the device.
	const account = section.getByRole('switch', { name: 'Send alerts to my devices' });
	await expect(account).toHaveAttribute('aria-checked', 'true');
	const paused = page.waitForResponse((r) => isPush('PATCH')(r.request()));
	await account.click();
	expect((await paused).status()).toBe(200);
	await expect(account).toHaveAttribute('aria-checked', 'false');
	await expect(device).toHaveAttribute('aria-checked', 'true');

	// Off: the server is told which device, and the browser's subscription goes.
	const forgotten = page.waitForRequest(isPush('DELETE'));
	await device.click();
	const gone = await forgotten;
	expect(gone.postDataJSON()).toEqual({
		endpoint: await page.evaluate(() => window.__push.endpoint)
	});
	expect((await gone.response())?.status()).toBe(204);
	await expect(device).toHaveAttribute('aria-checked', 'false');
	expect(await page.evaluate(() => window.__push.subscribed)).toBe(false);
});

test('a device that is already on stays on after a reload, and does not ask again', async ({
	page
}) => {
	await fakePushBrowser(page);
	await signUp(page, uniqueEmail());
	await page.goto('/settings');
	const device = notifications(page).getByRole('switch', { name: 'Notify this device' });
	await device.click();
	await expect(device).toHaveAttribute('aria-checked', 'true');

	const refreshed = page.waitForRequest(isPush('PUT'));
	await page.reload();
	await expect(
		notifications(page).getByRole('switch', { name: 'Notify this device' })
	).toBeVisible();
	// Settings mends the server's copy by saying it again; it never prompts.
	await refreshed;
	expect(await page.evaluate(() => window.__push.permissionRequests)).toBe(0);
});

test('refusing the browser’s prompt leaves it off and says why, once', async ({ page }) => {
	await fakePushBrowser(page, { answer: 'denied' });
	await signUp(page, uniqueEmail());
	await page.goto('/settings');
	const section = notifications(page);
	await section.getByRole('switch', { name: 'Notify this device' }).click();

	await expect(section.getByText(/blocked for Queuest in this browser/)).toBeVisible();
	await expect(section.getByRole('switch', { name: 'Notify this device' })).toHaveCount(0);
	expect(await page.evaluate(() => window.__push.subscribed)).toBe(false);
	// The reason is shown once, not as both a warning and an error.
	await expect(section.getByRole('alert')).toHaveCount(0);
});

test('signing out drops this device first, so a signed-out phone is not woken for the account', async ({
	page
}) => {
	await fakePushBrowser(page);
	await signUp(page, uniqueEmail());
	await page.goto('/settings');
	await notifications(page).getByRole('switch', { name: 'Notify this device' }).click();
	await expect(
		notifications(page).getByRole('switch', { name: 'Notify this device' })
	).toHaveAttribute('aria-checked', 'true');

	const forgotten = page.waitForRequest(isPush('DELETE'));
	await page.getByRole('button', { name: 'Sign out' }).click();
	await forgotten;
	await expect(page.getByRole('button', { name: 'Create account' })).toBeVisible();
	expect(await page.evaluate(() => window.__push.subscribed)).toBe(false);
	// And the section is gone with the account.
	await expect(notifications(page)).toHaveCount(0);
});

test('signed out, there is no Notifications section at all', async ({ page }) => {
	await fakePushBrowser(page);
	await page.goto('/settings');
	await expect(page.getByRole('button', { name: 'Create account' })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Notifications' })).toHaveCount(0);
	expect(await page.evaluate(() => window.__push.permissionRequests)).toBe(0);
});

// An iPhone only gets web push in an app added to the Home Screen. From a Safari
// tab there is no Push API at all, which must read as "install it", not as a
// broken switch.
test.describe('on an iPhone, in a Safari tab', () => {
	test.use({
		userAgent:
			'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
		viewport: { width: 390, height: 844 },
		hasTouch: true
	});

	test('says what is needed instead of showing a switch that cannot work', async ({ page }) => {
		await fakePushBrowser(page);
		await signUp(page, uniqueEmail());
		await page.goto('/settings');
		const section = notifications(page);
		await expect(section.getByText(/Add to Home Screen/)).toBeVisible();
		await expect(section.getByText(/iOS 16\.4 or later/)).toBeVisible();
		await expect(section.getByRole('switch')).toHaveCount(0);
		expect(await page.evaluate(() => window.__push.permissionRequests)).toBe(0);
	});
});

test('when the server has no VAPID key it says so, and offers no switch', async ({ page }) => {
	await signUp(page, uniqueEmail());
	// Not faked: this local server really has no key.
	await page.goto('/settings');
	const section = notifications(page);
	await expect(section.getByText("Alerts aren't set up on this server yet.")).toBeVisible();
	await expect(section.getByRole('switch')).toHaveCount(0);
});
