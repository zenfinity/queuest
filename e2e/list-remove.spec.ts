import { test, expect } from '@playwright/test';
import { seedItem } from './helpers';

// Personal lists on /lists (#330, #331). Two bugs here were invisible to unit
// tests because the logic lived in the page itself:
//   #330: ✕ inside a list deleted the title from the whole queue, not just
//         the list;
//   #331: the list header's count/runtime only refreshed on a reload, and
//         counted titles the list was hiding.
// Both are about what a person sees after one click, so this drives the real
// page. No account needed — personal lists are local.

test('✕ in a list takes the title off that list only, and the header follows', async ({ page }) => {
	const list = `E2E Remove ${Date.now()}`;

	await page.goto('/settings?__e2e=1');
	await seedItem(page, 'Alpha Title', list);
	await seedItem(page, 'Beta Title', list);

	await page.goto('/lists');
	await page.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	await expect(page.getByText('2 titles')).toBeVisible();

	// ✕ is labelled for what it does here.
	const remove = page.getByRole('button', { name: `Remove from ${list}` });
	await expect(remove).toHaveCount(2);
	await remove.first().click();

	// Header and body agree without a reload.
	await expect(page.getByText('1 title', { exact: false }).first()).toBeVisible();
	await expect(remove).toHaveCount(1);

	// The title is only off the list: it is still in the queue.
	await page.goto('/app');
	await expect(page.getByText('Alpha Title').first()).toBeVisible();
	await expect(page.getByText('Beta Title').first()).toBeVisible();
});

test("the header doesn't count titles the list is hiding", async ({ page }) => {
	const list = `E2E Hidden ${Date.now()}`;

	await page.goto('/settings?__e2e=1');
	await seedItem(page, 'Gamma Title', list);
	await seedItem(page, 'Delta Title', list);

	await page.goto('/lists');
	await page.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	await expect(page.getByText('2 titles')).toBeVisible();

	// Watched titles are hidden by default, so marking one watched takes it out
	// of the list view and out of the header's count too.
	await page.getByRole('button', { name: '✓ Watched' }).first().click();
	await expect(page.getByText('1 title', { exact: false }).first()).toBeVisible();
	await expect(page.getByRole('button', { name: `Remove from ${list}` })).toHaveCount(1);
});
