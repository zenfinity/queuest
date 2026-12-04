import { test, expect, type Page } from '@playwright/test';
import { uniqueEmail, signUp, seedTvItem } from './helpers';

// #329: shared-list cards had no season chips, and the detail panel's chips did
// nothing. Season progress is per member now: your chips on a shared list are
// YOUR progress, kept in step with your queue both ways (like watched, #337).
// The merge and mirror rules are unit-tested; what only a real run shows is
// that a tap lands as the right chip state in the other place, through real
// encrypted pushes.

async function openShared(page: Page, list: string) {
	await page.goto('/lists');
	const shared = page.locator('section', {
		has: page.getByRole('heading', { name: 'Shared Lists' })
	});
	await shared.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	return shared;
}

// Several page loads and encrypted pushes, polled until they land: on a busy
// machine that is slow, so the test and each poll get generous time.
test.setTimeout(120_000);

test('season chips work on a shared list and stay in step with the queue, both ways', async ({
	page
}) => {
	const list = `E2E Seasons ${Date.now()}`;
	await signUp(page, uniqueEmail());
	await seedTvItem(page, 'Season Show', list);

	// Share the personal list so the title is on a shared list too.
	await page.goto('/lists');
	await page.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	// Share lives in the list's Info panel (#350).
	await page.getByRole('button', { name: 'Info', exact: true }).click();
	await page.getByRole('button', { name: 'Share', exact: true }).click();
	await page.getByRole('button', { name: 'Share it' }).click();
	const sharedSection = page.locator('section', {
		has: page.getByRole('heading', { name: 'Shared Lists' })
	});
	await expect(
		sharedSection.getByRole('button', { name: `Toggle ${list}`, exact: true })
	).toBeVisible();

	// The shared card has the queue's season chips, and tapping one marks it.
	let shared = await openShared(page, list);
	await expect(shared.getByRole('button', { name: 'S1' })).toBeVisible();
	await expect(shared.getByRole('button', { name: 'S2' })).toBeVisible();
	await shared.getByRole('button', { name: 'S1' }).click();
	await expect(shared.getByRole('button', { name: '✓1' })).toBeVisible();
	await page.waitForLoadState('networkidle');

	// Same record as your queue's: it shows there.
	await expect(async () => {
		await page.goto('/app');
		await expect(page.getByRole('button', { name: '✓1' }).first()).toBeVisible({ timeout: 8000 });
	}).toPass({ timeout: 50_000 });

	// And the other way: a season marked in the queue reaches the shared list.
	await page.getByRole('button', { name: 'S2' }).first().click();
	await expect(page.getByRole('button', { name: '✓2' }).first()).toBeVisible();
	await page.waitForLoadState('networkidle');
	await expect(async () => {
		shared = await openShared(page, list);
		await expect(shared.getByRole('button', { name: '✓2' })).toBeVisible({ timeout: 8000 });
		await expect(shared.getByRole('button', { name: '✓1' })).toBeVisible({ timeout: 8000 });
	}).toPass({ timeout: 50_000 });

	// The detail panel's chips toggle too (they used to do nothing there).
	await shared
		.getByText('Season Show')
		.first()
		.click({ position: { x: 4, y: 4 } });
	await page.getByRole('button', { name: '✓1' }).last().click();
	// Un-marked again: both the card's chip and the panel's are back to S1.
	await expect(shared.getByRole('button', { name: 'S1' })).toHaveCount(2);
});
