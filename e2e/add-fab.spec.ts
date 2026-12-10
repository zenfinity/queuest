import { test, expect, type Locator, type Page } from '@playwright/test';
import { seedItem } from './helpers';

// "+ Add" is a floating button, not a tab (#371): it shows on the Queue and Lists
// pages (always, so an empty queue still has it), leads to /add, and keeps clear of
// the filter dock and of the footer text. What a unit test can't see is where it
// actually lands on screen, so these look at real boxes at a phone and a desktop width.

const fab = (page: Page) => page.locator('[data-add-fab]');

type Box = { x: number; y: number; width: number; height: number };

async function box(locator: Locator): Promise<Box> {
	const b = await locator.boundingBox();
	if (!b) throw new Error('element has no box (is it visible?)');
	return b;
}

const overlaps = (a: Box, b: Box) =>
	a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test('it is on the Queue and Lists pages, even with an empty queue, and nowhere else', async ({
	page
}) => {
	for (const path of ['/app', '/lists']) {
		await page.goto(path);
		await expect(fab(page)).toBeVisible();
		await expect(fab(page)).toHaveAccessibleName('Add');
	}

	for (const path of ['/add', '/settings', '/']) {
		await page.goto(path);
		await expect(fab(page)).toHaveCount(0);
	}
});

test('Add is not a tab: the strip is Queue and Lists, and Alt+arrows step between those two', async ({
	page
}) => {
	await page.goto('/app');
	const nav = page.getByRole('navigation');
	await expect(nav.getByRole('link', { name: 'Queue', exact: true })).toBeVisible();
	await expect(nav.getByRole('link', { name: 'Lists', exact: true })).toBeVisible();
	await expect(nav.getByRole('link', { name: 'Add', exact: true })).toHaveCount(0);

	await page.keyboard.press('Alt+ArrowRight');
	await expect(page).toHaveURL(/\/lists$/);
	await page.keyboard.press('Alt+ArrowRight'); // past the last tab: nothing
	await expect(page).toHaveURL(/\/lists$/);
	await page.keyboard.press('Alt+ArrowLeft');
	await expect(page).toHaveURL(/\/app$/);
});

test('it opens Add', async ({ page }) => {
	await page.goto('/app');
	await fab(page).click();
	await expect(page).toHaveURL(/\/add$/);
});

for (const viewport of [
	{ name: 'a phone', width: 375, height: 812 },
	{ name: 'a desktop', width: 1280, height: 800 }
]) {
	test(`on ${viewport.name} it sits in the bottom-right corner, clear of the dock and the footer`, async ({
		page
	}) => {
		await page.setViewportSize({ width: viewport.width, height: viewport.height });
		await page.goto('/settings?__e2e=1');
		await seedItem(page, `Fab ${Date.now()}`);
		await page.goto('/app');

		const b = await box(fab(page));
		// Inside the viewport, hugging the bottom-right corner (a 16 to 24px margin).
		expect(b.x + b.width).toBeGreaterThan(viewport.width - 32);
		expect(b.x + b.width).toBeLessThanOrEqual(viewport.width - 16);
		expect(b.y + b.height).toBeGreaterThan(viewport.height - 100);
		expect(b.y + b.height).toBeLessThanOrEqual(viewport.height - 16);

		// The dock is on screen (the queue has a title), and the two never overlap: on a
		// phone it floats at the bottom centre, on a desktop it is in the top bar.
		const dock = page.locator('[data-queue-dock]:visible');
		await expect(dock).toBeVisible();
		expect(overlaps(b, await box(dock))).toBe(false);

		// Scrolled to the very end, the footer's text is not under the button.
		await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
		const footerText = page.getByText('This website uses TMDB');
		await expect(footerText).toBeVisible();
		expect(overlaps(await box(fab(page)), await box(footerText))).toBe(false);
	});
}
