import { test, expect, type Page } from '@playwright/test';

// The cursor goes to the Add page's search field when the page opens (#402), so
// "+ Add" then typing is all it takes. What a unit test can't see is where focus
// really is in a browser, including the offline case, where the field is disabled
// and can't take it until the connection returns.

const search = (page: Page) => page.getByRole('combobox', { name: /search movies/i });

test('"+ Add" from the Queue puts the cursor in the search field, ready to type', async ({
	page
}) => {
	await page.goto('/app');
	await page.locator('[data-add-fab]').click();
	await expect(page).toHaveURL(/\/add$/);
	await expect(search(page)).toBeFocused();

	// Focused is not the same as the keys landing there.
	await page.keyboard.type('arrival');
	await expect(search(page)).toHaveValue('arrival');
});

test('"+ Add" from Lists does too', async ({ page }) => {
	await page.goto('/lists');
	await page.locator('[data-add-fab]').click();
	await expect(page).toHaveURL(/\/add$/);
	await expect(search(page)).toBeFocused();
});

test('opening Add by its address, or from a list’s own "+ Add", does too', async ({ page }) => {
	await page.goto('/add');
	await expect(search(page)).toBeFocused();

	await page.goto('/add?list=Weekend%20Picks');
	await expect(search(page)).toBeFocused();
});

test('a page that opens on a search leaves the cursor alone', async ({ page }) => {
	await page.goto('/add?q=arrival');
	await expect(search(page)).toHaveValue('arrival');
	await expect(search(page)).not.toBeFocused();
});

test('onboarding leaves the cursor alone: the setup comes first', async ({ page }) => {
	await page.goto('/add?onboarding=1');
	await expect(search(page)).toBeVisible();
	await expect(search(page)).not.toBeFocused();
});

// Chromium's offline emulation doesn't change navigator.onLine on a fresh load (a real
// phone in airplane mode does), so this stands in for it, the way offline.spec.ts
// sends the `offline` event itself.
async function arriveOffline(page: Page) {
	await page.addInitScript(() => {
		const w = window as unknown as { __online: boolean };
		w.__online = false;
		Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => w.__online });
	});
	await page.goto('/add');
}

async function comeOnline(page: Page) {
	await page.evaluate(() => {
		(window as unknown as { __online: boolean }).__online = true;
		window.dispatchEvent(new Event('online'));
	});
}

test('opened while offline, the cursor goes to the field when the connection returns', async ({
	page
}) => {
	await arriveOffline(page);
	await expect(search(page)).toBeDisabled();
	await expect(search(page)).not.toBeFocused();

	await comeOnline(page);
	await expect(search(page)).toBeEnabled();
	await expect(search(page)).toBeFocused();
});

test('...but not if the person has put it somewhere else in the meantime', async ({ page }) => {
	await arriveOffline(page);
	await expect(search(page)).toBeDisabled();

	const settings = page.getByRole('link', { name: 'Settings', exact: true }).first();
	await settings.focus();
	await expect(settings).toBeFocused();

	await comeOnline(page);
	await expect(search(page)).toBeEnabled();
	await expect(settings).toBeFocused();
	await expect(search(page)).not.toBeFocused();
});

// On a phone (#402). iOS Safari raises the keyboard only for focus set inside the tap, so
// the tap focuses a throwaway input and the Add page moves focus to the real field once it
// exists (focus-bridge.ts). Chromium can't tell us whether iOS would raise the keyboard;
// what it can pin is the mechanism that has to be there: the bridge takes focus in the tap,
// keeps it through the navigation (SvelteKit would blur it without keepfocus), hands it
// straight to the search field, and is gone afterwards.
test.describe('on a phone', () => {
	test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

	// Gone as soon as the field has focus, not eventually: the 4 second timeout in
	// focus-bridge.ts would also clear it, and that is only the safety net.
	const expectBridgeGone = (page: Page) =>
		expect(page.locator('[data-focus-bridge]')).toHaveCount(0, { timeout: 500 });

	/** Records every focus change as it happens, from before the tap. */
	async function recordFocus(page: Page) {
		await page.evaluate(() => {
			const log: string[] = [];
			(window as unknown as { __focus: string[] }).__focus = log;
			const name = (el: EventTarget | null) =>
				!(el instanceof HTMLInputElement)
					? el === null
						? 'nothing'
						: 'other'
					: el.hasAttribute('data-focus-bridge')
						? 'bridge'
						: 'search';
			document.addEventListener('focusin', (e) => log.push(`in:${name(e.target)}`), true);
			document.addEventListener(
				'focusout',
				(e) => log.push(`out:${name(e.target)}->${name((e as FocusEvent).relatedTarget)}`),
				true
			);
		});
	}
	// Without the tapped link itself: Chromium focuses a link when it is tapped, Safari
	// doesn't, and neither is what is being checked here.
	const focusLog = async (page: Page) =>
		(await page.evaluate(() => (window as unknown as { __focus: string[] }).__focus)).filter(
			(entry) => !entry.includes('other')
		);

	const bridge = (page: Page) => page.locator('[data-focus-bridge]');

	// Chromium has no on-screen keyboard, so stand in for one: the visible area gets
	// shorter and a resize event says so, which is what the page waits for to move focus
	// (focus-bridge.ts). It stays down until a test raises it.
	test.beforeEach(async ({ page }) => {
		await page.addInitScript(() => {
			const w = window as unknown as {
				__keyboardUp: boolean;
				__windowShrinks: boolean;
				__raiseKeyboard: (windowShrinks: boolean) => void;
			};
			w.__keyboardUp = false;
			w.__windowShrinks = false;
			const vv = window.visualViewport!;
			const realVisible = Object.getOwnPropertyDescriptor(VisualViewport.prototype, 'height')!.get!;
			const realWindow = Object.getOwnPropertyDescriptor(window, 'innerHeight')!.get!;
			Object.defineProperty(vv, 'height', {
				configurable: true,
				get: () => (w.__keyboardUp ? realWindow.call(window) - 400 : realVisible.call(vv))
			});
			// A Safari tab shrinks the window too; a Home Screen app only the visible area.
			Object.defineProperty(window, 'innerHeight', {
				configurable: true,
				get: () => realWindow.call(window) - (w.__keyboardUp && w.__windowShrinks ? 400 : 0)
			});
			w.__raiseKeyboard = (windowShrinks) => {
				w.__keyboardUp = true;
				w.__windowShrinks = windowShrinks;
				vv.dispatchEvent(new Event('resize'));
			};
		});
	});
	const raiseKeyboard = (page: Page, { windowShrinks = false } = {}) =>
		page.evaluate(
			(shrinks) =>
				(
					window as unknown as { __raiseKeyboard: (windowShrinks: boolean) => void }
				).__raiseKeyboard(shrinks),
			windowShrinks
		);

	/**
	 * The page's own fallback for a keyboard that never shows (1.5 s) pushed far out, so
	 * that nothing but the keyboard can move focus. Call before the first page load.
	 */
	const onlyTheKeyboardMovesFocus = (page: Page) =>
		page.addInitScript(() => {
			const set = window.setTimeout.bind(window);
			window.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) =>
				set(fn, ms === 1500 ? 600_000 : ms, ...args)) as typeof window.setTimeout;
		});

	test('"+ Add" takes the keyboard in the tap and hands it to the search field once the keyboard is up', async ({
		page
	}) => {
		await onlyTheKeyboardMovesFocus(page);
		await page.goto('/app');
		// The premise: this really is a touch device as far as the page can tell.
		expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);

		await recordFocus(page);
		await page.locator('[data-add-fab]').tap();
		await expect(page).toHaveURL(/\/add$/);
		await expect(search(page)).toBeVisible();

		// The page is here and the keyboard isn't up yet. On an iPhone's Home Screen app
		// that is the normal order (the page in about 40ms, the keyboard in about 170),
		// and moving focus then puts the keyboard off for good: so it must not move.
		await expect(bridge(page)).toBeFocused();
		await page.waitForTimeout(300);
		await expect(bridge(page)).toBeFocused();
		await expect(search(page)).not.toBeFocused();

		await raiseKeyboard(page);
		await expect(search(page)).toBeFocused();

		// The bridge first, then straight to the field: never "nothing" in between, which
		// is the keyboard going away.
		expect(await focusLog(page)).toEqual(['in:bridge', 'out:bridge->search', 'in:search']);
		await expectBridgeGone(page);

		await page.keyboard.type('arrival');
		await expect(search(page)).toHaveValue('arrival');
	});

	test('in a browser tab, where the window shrinks with the keyboard, focus still moves when it is up', async ({
		page
	}) => {
		await onlyTheKeyboardMovesFocus(page);
		await page.goto('/app');
		await recordFocus(page);
		await page.locator('[data-add-fab]').tap();
		await expect(page).toHaveURL(/\/add$/);
		await expect(bridge(page)).toBeFocused();

		// The visible area and the window shrink together, so only a comparison with how tall
		// the page was before the keyboard says it is up.
		await raiseKeyboard(page, { windowShrinks: true });
		await expect(search(page)).toBeFocused();
		expect(await focusLog(page)).toEqual(['in:bridge', 'out:bridge->search', 'in:search']);
		await expectBridgeGone(page);
	});

	test('a page that arrives after the keyboard is up takes it at once, with no timer', async ({
		page
	}) => {
		await onlyTheKeyboardMovesFocus(page);
		await page.goto('/app');
		await recordFocus(page);
		// The order a slow connection gives: the keyboard is up before the page is there.
		await raiseKeyboard(page);
		await page.locator('[data-add-fab]').tap();
		await expect(page).toHaveURL(/\/add$/);
		await expect(search(page)).toBeFocused();
		expect(await focusLog(page)).toEqual(['in:bridge', 'out:bridge->search', 'in:search']);
		await expectBridgeGone(page);
	});

	test('with no keyboard coming (a hardware keyboard), focus moves to the field after a moment anyway', async ({
		page
	}) => {
		await page.goto('/app');
		await recordFocus(page);
		await page.locator('[data-add-fab]').tap();
		await expect(page).toHaveURL(/\/add$/);
		await expect(bridge(page)).toBeFocused();
		await expect(search(page)).toBeFocused({ timeout: 5000 });
		expect(await focusLog(page)).toEqual(['in:bridge', 'out:bridge->search', 'in:search']);
		await expectBridgeGone(page);
	});

	test('what is typed before the field has focus is not lost', async ({ page }) => {
		await onlyTheKeyboardMovesFocus(page);
		await page.goto('/app');
		await page.locator('[data-add-fab]').tap();
		await expect(page).toHaveURL(/\/add$/);
		await expect(bridge(page)).toBeFocused();

		// A hardware keyboard types into whatever has focus, which is the throwaway input.
		await page.keyboard.type('arr');
		await raiseKeyboard(page);
		await expect(search(page)).toBeFocused();
		await expect(search(page)).toHaveValue('arr');
		await page.keyboard.type('ival');
		await expect(search(page)).toHaveValue('arrival');
	});

	/** The app's own links to Add that aren't on screen without a list or a search to start from. */
	async function addLink(page: Page, id: string, href: string) {
		await page.evaluate(
			([id, href]) => {
				const a = document.createElement('a');
				a.id = id;
				a.href = href;
				a.textContent = id;
				document.body.prepend(a);
			},
			[id, href]
		);
	}

	test('a list’s own "+ Add" does the same', async ({ page }) => {
		await page.goto('/lists');
		await addLink(page, 'list-add', '/add?list=Weekend%20Picks');
		await recordFocus(page);
		await page.locator('#list-add').tap();
		await expect(page).toHaveURL(/\/add\?list=/);
		await raiseKeyboard(page);
		await expect(search(page)).toBeFocused();
		expect(await focusLog(page)).toEqual(['in:bridge', 'out:bridge->search', 'in:search']);
	});

	for (const [what, href] of [
		['opens on a search', '/add?q=arrival'],
		['is onboarding', '/add?onboarding=1']
	]) {
		test(`nothing is held when the page ${what}`, async ({ page }) => {
			await page.goto('/app');
			await addLink(page, 'to-add', href);
			await recordFocus(page);
			await page.locator('#to-add').tap();
			await expect(page).toHaveURL(/\/add\?/);
			await expect(search(page)).toBeVisible();
			await expect(search(page)).not.toBeFocused();
			expect(await focusLog(page)).not.toContain('in:bridge');
			await expectBridgeGone(page);
		});
	}
});

test('with a mouse there is no throwaway input: the page’s own focus is enough', async ({
	page
}) => {
	await page.goto('/app');
	await page.evaluate(() => {
		(window as unknown as { __seen: boolean }).__seen = false;
		new MutationObserver(() => {
			if (document.querySelector('[data-focus-bridge]'))
				(window as unknown as { __seen: boolean }).__seen = true;
		}).observe(document.body, { childList: true, subtree: true });
	});
	await page.locator('[data-add-fab]').click();
	await expect(search(page)).toBeFocused();
	expect(await page.evaluate(() => (window as unknown as { __seen: boolean }).__seen)).toBe(false);
});
