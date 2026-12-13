import { test, expect, type Page } from '@playwright/test';
import { uniqueEmail, signUp, seedTvItem } from './helpers';

// The detail panel is one panel on three surfaces: your queue, a personal list,
// and a shared list. Each used to assemble it by hand, so a control added to one
// (the episode stepper, the media-server check) had to be remembered on the
// others, and Remove meant a different button with different wording on each.
// Nothing a unit test sees ties them together, so this opens the same kind of
// title on each and checks they offer the same things, and that Remove, which
// looks the same everywhere, takes the title off only the surface it is on: a
// list is a curated subset of the queue, so leaving one never touches the queue.
//
// seedTvItem is a two-season show, so the season rows and their stepper show.

const panel = (page: Page) => page.getByRole('dialog');

async function sharedSection(page: Page) {
	return page.locator('section', { has: page.getByRole('heading', { name: 'Shared Lists' }) });
}

async function openQueueDetail(page: Page, title: string) {
	await page.goto('/app');
	await page
		.getByRole('button', { name: `View details for ${title}` })
		.or(page.getByRole('button', { name: title, exact: true }))
		.first()
		.click();
	await expect(panel(page)).toBeVisible();
}

async function openListDetail(page: Page, list: string, title: string) {
	await page.goto('/lists');
	const card = page.locator(`[data-list-card="${list}"]`);
	await card.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	await card
		.getByText(title)
		.first()
		.click({ position: { x: 4, y: 4 } });
	await expect(panel(page)).toBeVisible();
	return card;
}

async function openSharedDetail(page: Page, list: string, title: string) {
	await page.goto('/lists');
	const shared = await sharedSection(page);
	await shared.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	await shared
		.getByText(title)
		.first()
		.click({ position: { x: 4, y: 4 } });
	await expect(panel(page)).toBeVisible();
	return shared;
}

/** Shares a personal list, so its titles are on a shared list too. */
async function shareList(page: Page, list: string) {
	await page.goto('/lists');
	await page.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	// Share lives in the list's Info panel (#350).
	await page.getByRole('button', { name: 'Info', exact: true }).click();
	await page.getByRole('button', { name: 'Share', exact: true }).click();
	await page.getByRole('button', { name: 'Share it' }).click();
	await expect(
		(await sharedSection(page)).getByRole('button', { name: `Toggle ${list}`, exact: true })
	).toBeVisible();
}

/** What every surface's panel offers a show. */
async function expectTheCommonPanel(page: Page) {
	const p = panel(page);
	// A season's stepper, and the media-server check.
	await expect(
		p.getByRole('button', { name: 'Watched another episode of season 1' })
	).toBeVisible();
	await expect(p.getByText('On my media server')).toBeVisible();
	// The List section, and the two footer buttons.
	await expect(p.getByRole('button', { name: 'Choose lists →' })).toBeVisible();
	await expect(p.getByRole('button', { name: '✓ Watched' })).toBeVisible();
	await expect(p.getByRole('button', { name: '✕ Remove' })).toBeVisible();
	// The title's ids, to copy (its TMDB one at least; a seeded title has no IMDb id).
	await expect(p.getByRole('button', { name: /^Copy TMDB TV ID \d+$/ })).toBeVisible();
	// Notes are gone from the screen (#366), and there is no second, wordier
	// removal: Remove is the one way out of the surface you are on.
	await expect(p.getByPlaceholder('Add a note…')).toHaveCount(0);
	await expect(p.getByRole('button', { name: /Delete from queue|Remove from /i })).toHaveCount(0);
}

async function closePanel(page: Page) {
	await panel(page).getByRole('button', { name: 'Close' }).click();
	await expect(panel(page)).toHaveCount(0);
}

test.setTimeout(150_000);

test('the same panel on the queue, a personal list and a shared list', async ({ page }) => {
	const stamp = Date.now();
	const personal = `E2E Parity Personal ${stamp}`;
	const sharedList = `E2E Parity Shared ${stamp}`;
	const queueTitle = `Queue Show ${stamp}`;
	const personalTitle = `Personal Show ${stamp}`;
	const sharedTitle = `Shared Show ${stamp}`;
	await signUp(page, uniqueEmail());
	await seedTvItem(page, queueTitle);
	await seedTvItem(page, personalTitle, personal);
	await seedTvItem(page, sharedTitle, sharedList);
	await shareList(page, sharedList);

	await openQueueDetail(page, queueTitle);
	await expectTheCommonPanel(page);
	await expect(panel(page).getByRole('button', { name: '☆ Rank' })).toHaveCount(0);
	await closePanel(page);

	await openListDetail(page, personal, personalTitle);
	await expectTheCommonPanel(page);
	await expect(panel(page).getByRole('button', { name: '☆ Rank' })).toHaveCount(0);
	await closePanel(page);

	// What only a shared list has: ranking. The rest is the same.
	await openSharedDetail(page, sharedList, sharedTitle);
	await expectTheCommonPanel(page);
	await expect(panel(page).getByRole('button', { name: '☆ Rank' })).toBeVisible();
});

test('Remove takes the title off the surface the panel is on, and nothing else', async ({
	page
}) => {
	const stamp = Date.now();
	const personal = `E2E Scope Personal ${stamp}`;
	const sharedList = `E2E Scope Shared ${stamp}`;
	// Not substrings of the list names above: a text match for the title would
	// otherwise land on the list's own header.
	const queueTitle = `Show Q ${stamp}`;
	const personalTitle = `Show P ${stamp}`;
	const sharedTitle = `Show S ${stamp}`;
	await signUp(page, uniqueEmail());
	await seedTvItem(page, queueTitle);
	await seedTvItem(page, personalTitle, personal);
	await seedTvItem(page, sharedTitle, sharedList);
	await shareList(page, sharedList);

	// A personal list: one tap, off that list, still in the queue.
	const card = await openListDetail(page, personal, personalTitle);
	await panel(page).getByRole('button', { name: '✕ Remove' }).click();
	await expect(panel(page)).toHaveCount(0);
	await expect(card.getByText(personalTitle)).toHaveCount(0);
	await page.goto('/app');
	await expect(page.getByText(personalTitle).first()).toBeVisible();

	// A shared list asks first, since it removes the title for every member, then
	// takes it off that list only.
	const shared = await openSharedDetail(page, sharedList, sharedTitle);
	await panel(page).getByRole('button', { name: '✕ Remove' }).click();
	await expect(panel(page).getByRole('button', { name: 'Confirm remove' })).toBeVisible();
	await panel(page).getByRole('button', { name: 'Confirm remove' }).click();
	await expect(panel(page)).toHaveCount(0);
	await expect(shared.getByText(sharedTitle)).toHaveCount(0);
	await page.goto('/app');
	await expect(page.getByText(sharedTitle).first()).toBeVisible();

	// The queue: one tap, and it is gone from the queue.
	await openQueueDetail(page, queueTitle);
	await panel(page).getByRole('button', { name: '✕ Remove' }).click();
	await expect(panel(page)).toHaveCount(0);
	await expect(page.getByText(queueTitle)).toHaveCount(0);

	// Removing a different title from the queue left the others where they were.
	await expect(page.getByText(personalTitle).first()).toBeVisible();
	await expect(page.getByText(sharedTitle).first()).toBeVisible();
});
