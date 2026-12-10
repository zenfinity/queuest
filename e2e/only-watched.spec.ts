import { test, expect } from '@playwright/test';
import { seedItem } from './helpers';

// The Watched control cycles Hidden → Included → Only, the way Caught up does, so it
// can also narrow a view to nothing but the titles you have watched. The rule itself
// is unit-tested (hiddenByState); what only a real run shows is the dock, the summary
// line, the note and the titles on screen agreeing, on the queue and on a list.

const WATCHED = (mode: string) => ({ name: `Watched titles: ${mode}` });

test('the queue: Only shows nothing but watched titles, and says what it is leaving out', async ({
	page
}) => {
	const stamp = Date.now();
	const seen = `Seen ${stamp}`;
	const todo1 = `Todo One ${stamp}`;
	const todo2 = `Todo Two ${stamp}`;
	await page.goto('/settings?__e2e=1');
	await seedItem(page, seen);
	await seedItem(page, todo1);
	await seedItem(page, todo2);

	await page.goto('/app');
	await expect(page.getByRole('button', WATCHED('Hidden'))).toBeVisible();
	await expect(page.getByText(seen).first()).toBeVisible();

	// Mark one watched: it leaves the queue, as before.
	const card = page.locator('div', { has: page.getByText(seen, { exact: true }) });
	await card.getByRole('button', { name: '✓ Watched', exact: true }).last().click();
	await expect(page.getByText(seen)).toHaveCount(0);

	// Included mixes it back in.
	await page.getByRole('button', WATCHED('Hidden')).click();
	await expect(page.getByRole('button', WATCHED('Included'))).toBeVisible();
	await expect(page.getByText(seen).first()).toBeVisible();
	await expect(page.getByText(todo1).first()).toBeVisible();
	await expect(page.getByText(/showing watched/)).toBeVisible();

	// Only narrows the queue to it, counts the rest, and the summary line says so.
	await page.getByRole('button', WATCHED('Included')).click();
	await expect(page.getByRole('button', WATCHED('Only'))).toBeVisible();
	await expect(page.getByText(seen).first()).toBeVisible();
	await expect(page.getByText(todo1)).toHaveCount(0);
	await expect(page.getByText(todo2)).toHaveCount(0);
	await expect(page.getByText(/only watched/)).toBeVisible();
	const note = page.getByRole('button', { name: '2 not watched hidden' });
	await expect(note).toBeVisible();

	// The note goes back to the usual view: the unwatched titles, with the watched one hidden.
	await note.click();
	await expect(page.getByRole('button', WATCHED('Hidden'))).toBeVisible();
	await expect(page.getByText(todo1).first()).toBeVisible();
	await expect(page.getByText(todo2).first()).toBeVisible();
	await expect(page.getByText(seen)).toHaveCount(0);
	await expect(page.getByRole('button', { name: '1 watched hidden' })).toBeVisible();
});

test('a personal list follows the same control', async ({ page }) => {
	const stamp = Date.now();
	const list = `Only Watched ${stamp}`;
	await page.goto('/settings?__e2e=1');
	// Newest first: the title added last is the first card, so it is the one marked below.
	await seedItem(page, `Pending ${stamp}`, list);
	await seedItem(page, `Finished ${stamp}`, list);

	await page.goto('/lists');
	const toggle = page.getByRole('button', { name: `Toggle ${list}`, exact: true });
	await toggle.click();
	await expect(toggle).toContainText('2 titles');

	await page.getByRole('button', { name: '✓ Watched', exact: true }).first().click();
	await expect(toggle).toContainText('1 title');
	await expect(page.getByText(`Finished ${stamp}`, { exact: true })).toHaveCount(0);

	// Only: the watched title is all the list shows, and the other one is counted.
	await page.getByRole('button', WATCHED('Hidden')).click();
	await page.getByRole('button', WATCHED('Included')).click();
	await expect(page.getByRole('button', WATCHED('Only'))).toBeVisible();
	await expect(toggle).toContainText('1 title');
	await expect(page.getByText(`Finished ${stamp}`, { exact: true }).first()).toBeVisible();
	await expect(page.getByText(`Pending ${stamp}`, { exact: true })).toHaveCount(0);
	await expect(page.getByRole('button', { name: '1 not watched hidden' })).toBeVisible();
});
