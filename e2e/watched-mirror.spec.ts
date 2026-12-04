import { test, expect, type Page } from '@playwright/test';
import { uniqueEmail, signUp, seedItem } from './helpers';

// #337: watched in your queue never reached the shared lists that have the
// title, and the reverse. The two records only met at the boundaries (sharing a
// list, leaving one). The planning rule is unit-tested; what only a real run
// shows is that a click in one place ends up as the right card state in the
// other, through real encrypted pushes — so this goes queue → shared list →
// queue.

async function sharedSection(page: Page) {
	return page.locator('section', { has: page.getByRole('heading', { name: 'Shared Lists' }) });
}

// Several full page loads and encrypted pushes, polled until they land: on a busy
// machine that is slow, so the test and each poll get generous time.
test.setTimeout(120_000);

test('watched in the queue shows on the shared list, and unwatched there shows in the queue', async ({
	page
}) => {
	const list = `E2E Mirror ${Date.now()}`;
	await signUp(page, uniqueEmail());
	await seedItem(page, 'Mirror Title', list);

	// Share the personal list, so the title is on a shared list too.
	await page.goto('/lists');
	await page.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	// Share lives in the list's Info panel (#350).
	await page.getByRole('button', { name: 'Info', exact: true }).click();
	await page.getByRole('button', { name: 'Share', exact: true }).click();
	await page.getByRole('button', { name: 'Share it' }).click();
	await expect(
		(await sharedSection(page)).getByRole('button', { name: `Toggle ${list}`, exact: true })
	).toBeVisible();

	// Mark it watched in the queue.
	await page.goto('/app');
	await page.getByRole('button', { name: '✓ Watched', exact: true }).first().click();
	// Wait for the mark to be stored before leaving the page. The card drops out
	// of the queue (watched titles are hidden) only after the write has finished;
	// navigating straight after the click can unload the page mid-write, so the
	// title is never marked and nothing downstream can ever show it.
	await expect(page.getByText('Mirror Title')).toHaveCount(0);

	// The shared list now has my mark: its card offers Unwatch. The push is
	// background work, so look until it lands.
	await expect(async () => {
		await page.goto('/lists');
		const shared = await sharedSection(page);
		await shared.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
		// Turn watched items on, but never off: this runs again on each retry, and a
		// plain click would hide them again on every second attempt.
		const showWatched = page.getByRole('switch', { name: 'Show watched items' });
		if ((await showWatched.getAttribute('aria-checked')) !== 'true') await showWatched.click();
		await expect(shared.getByRole('button', { name: 'Unwatch' }).first()).toBeVisible({
			timeout: 8000
		});
	}).toPass({ timeout: 50_000 });

	// And the other way: unwatch it on the shared list, and the queue gets it back.
	const shared = await sharedSection(page);
	await shared.getByRole('button', { name: 'Unwatch' }).first().click();
	// Let the toggle settle (the card flips once it has landed), then let the
	// background mirror to other lists finish: it's fire-and-forget by design, so
	// navigating away mid-write would test the browser's page unload, not the mirror.
	await expect(shared.getByRole('button', { name: '✓ Watched' }).first()).toBeVisible();
	await page.waitForLoadState('networkidle');

	await expect(async () => {
		await page.goto('/app');
		await expect(page.getByText('Mirror Title').first()).toBeVisible({ timeout: 8000 });
	}).toPass({ timeout: 50_000 });
});
