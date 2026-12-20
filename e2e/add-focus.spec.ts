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
