import { test, expect } from '@playwright/test';
import { uniqueEmail, signUp, seedItem } from './helpers';

// #332: the detail panel opened from a shared list had no List section, so from
// there you couldn't see which of your lists a title is in or put it in one; the
// only way into your queue was a drag-bar tile. The panel now has the queue's
// List section and the same Choose lists dialog. The case worth a real run is a
// title that is NOT in your queue: picking a list there has to create your copy
// (carrying you across) — and merely opening and cancelling must add nothing.

test('from a shared list you can put a title that is not in your queue into one of your lists', async ({
	page
}) => {
	const a = `E2E Shared A ${Date.now()}`;
	const b = `E2E Own B ${Date.now()}`;
	await signUp(page, uniqueEmail());
	await seedItem(page, 'Detail Title', a);

	await page.goto('/lists');
	// A second, empty list of your own to put the title into.
	await page.getByPlaceholder('New list…').fill(b);
	await page.getByRole('button', { name: 'Create', exact: true }).click();
	await expect(page.getByRole('button', { name: `Toggle ${b}`, exact: true })).toBeVisible();

	// Share A, so the title is on a shared list.
	await page.getByRole('button', { name: `Toggle ${a}`, exact: true }).click();
	// Share lives in the list's Info panel (#350).
	await page.getByRole('button', { name: 'Info', exact: true }).click();
	await page.getByRole('button', { name: 'Share', exact: true }).click();
	await page.getByRole('button', { name: 'Share it' }).click();
	const shared = page.locator('section', {
		has: page.getByRole('heading', { name: 'Shared Lists' })
	});
	await expect(shared.getByRole('button', { name: `Toggle ${a}`, exact: true })).toBeVisible();

	// Take it out of your queue entirely, so it now lives only on the shared list.
	// Remove is scoped to where the panel is open: on the Lists page it would only
	// take the title off its list, so this is done from the queue.
	await page.goto('/app');
	await page
		.getByRole('button', { name: 'View details for Detail Title' })
		.or(page.getByRole('button', { name: 'Detail Title', exact: true }))
		.first()
		.click();
	await page.getByRole('button', { name: '✕ Remove' }).click();
	await expect(page.getByText('Detail Title')).toHaveCount(0);
	await page.goto('/lists');

	// Open it from the shared list: the panel has a List section.
	await shared.getByRole('button', { name: `Toggle ${a}`, exact: true }).click();
	await shared
		.getByText('Detail Title')
		.first()
		.click({ position: { x: 4, y: 4 } });
	await expect(page.getByRole('button', { name: 'Choose lists →' })).toBeVisible();

	// Opening the dialog and cancelling adds nothing to your queue.
	await page.getByRole('button', { name: 'Choose lists →' }).click();
	const dialog = page.getByRole('dialog', { name: /Choose lists for "Detail Title"/ });
	await expect(dialog).toBeVisible();
	await dialog.getByRole('button', { name: 'Close' }).click();
	await expect(page.getByRole('button', { name: `Toggle ${b}`, exact: true })).toContainText(
		'0 titles'
	);

	// Picking a list makes your copy and puts it there.
	await page.getByRole('button', { name: 'Choose lists →' }).click();
	await dialog.getByRole('button', { name: b, exact: true }).click();
	await expect(dialog.getByRole('button', { name: b, exact: true })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	await dialog.getByRole('button', { name: 'Close' }).click();
	await expect(page.getByRole('button', { name: `Toggle ${b}`, exact: true })).toContainText(
		'1 title'
	);
});
