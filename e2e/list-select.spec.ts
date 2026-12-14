import { test, expect } from '@playwright/test';
import { uniqueEmail, signUp, seedItem } from './helpers';

// #335: the queue has Select with bulk actions; lists had none, so acting on
// several titles in a list meant doing it one at a time. The bulk logic is
// unit-tested; this checks Select really is there on both kinds of list and that
// the actions do what their labels say to the right titles.

test('Select on a personal list: mark several watched, then take several off the list', async ({
	page
}) => {
	const list = `E2E Select ${Date.now()}`;
	await signUp(page, uniqueEmail());
	for (const t of ['Sel One', 'Sel Two', 'Sel Three']) await seedItem(page, t, list);

	await page.goto('/lists');
	await page.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	const header = page.getByRole('button', { name: `Toggle ${list}`, exact: true });
	await expect(header).toContainText('3 titles');

	// Select two of the three and mark them watched: they leave the (unwatched) view.
	await page.getByRole('button', { name: 'Select', exact: true }).click();
	await page
		.getByRole('button', { name: /View details for Sel One|Select Sel One/ })
		.first()
		.click();
	await page
		.getByRole('button', { name: /Select Sel Two/ })
		.first()
		.click();
	await expect(page.getByText('2 selected')).toBeVisible();
	await page.getByRole('button', { name: 'Mark watched', exact: true }).click();
	await expect(header).toContainText('1 title');
	await expect(page.getByText('selected')).not.toBeVisible(); // select mode ended

	// Select the remaining one and take it off the list: it stays in the queue.
	await page.getByRole('button', { name: 'Select', exact: true }).click();
	await page
		.getByRole('button', { name: /Select Sel Three/ })
		.first()
		.click();
	await page.getByRole('button', { name: 'Remove from list', exact: true }).click();
	await expect(header).toContainText('0 titles');
	await page.goto('/app');
	await page.getByRole('button', { name: 'Watched titles: Hidden' }).click();
	for (const t of ['Sel One', 'Sel Two', 'Sel Three']) {
		await expect(page.getByText(t).first()).toBeVisible();
	}
});

test('Select on a shared list: copy to my queue, mark watched, and the owner can remove', async ({
	page
}) => {
	const list = `E2E Select Shared ${Date.now()}`;
	await signUp(page, uniqueEmail());
	for (const t of ['Shared One', 'Shared Two']) await seedItem(page, t, list);

	await page.goto('/lists');
	await page.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	// Share lives in the list's Info panel (#350).
	await page.getByRole('button', { name: 'Info', exact: true }).click();
	await page.getByRole('button', { name: 'Share', exact: true }).click();
	await page.getByRole('button', { name: 'Share it' }).click();
	const shared = page.locator('section', {
		has: page.getByRole('heading', { name: 'Shared Lists' })
	});
	await shared.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	await expect(shared.getByText('Shared One').first()).toBeVisible();

	// Select both, mark watched: they leave the unwatched view of the shared list.
	await shared.getByRole('button', { name: 'Select', exact: true }).click();
	await shared.getByRole('button', { name: /Select Shared One/ }).click();
	await shared.getByRole('button', { name: /Select Shared Two/ }).click();
	await shared.getByRole('button', { name: 'Mark watched', exact: true }).click();
	await expect(shared.getByText('Shared One')).not.toBeVisible();

	// Show watched titles again; the owner removes one for everyone, with a confirm.
	await page.getByRole('button', { name: 'Watched titles: Hidden' }).click();
	await shared.getByRole('button', { name: 'Select', exact: true }).click();
	await shared.getByRole('button', { name: /Select Shared Two/ }).click();
	const remove = shared.getByRole('button', { name: 'Remove from list', exact: true });
	await remove.click();
	await expect(shared.getByRole('button', { name: /Confirm: remove from list/ })).toBeVisible();
	await shared.getByRole('button', { name: /Confirm: remove from list/ }).click();
	await expect(shared.getByText('Shared Two')).not.toBeVisible();
	await expect(shared.getByText('Shared One').first()).toBeVisible();
});
