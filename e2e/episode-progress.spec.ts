import { test, expect, type Page } from '@playwright/test';
import { uniqueEmail, signUp, signIn, seedTvItem } from './helpers';

// #134: episode-level progress on your own queue. A season is no longer all or
// nothing: the detail panel's season rows step through its episodes ("E4 of 8"),
// the season's chip says where you are, and the time left counts only what you
// haven't watched. Reaching the last episode is a season tick, the same as tapping
// the chip. The rules are unit-tested; what only a run shows is the controls on the
// page, that the position survives a reload, and that it crosses a real encrypted
// sync to another device.
//
// seedTvItem is two seasons of 8 episodes at 45 minutes: 12 hours in all, 6 per
// season.

const panel = (page: Page) => page.getByRole('dialog');

async function openDetails(page: Page, title: string) {
	await page
		.getByRole('button', { name: `View details for ${title}` })
		.or(page.getByRole('button', { name: title, exact: true }))
		.first()
		.click();
	await expect(panel(page)).toBeVisible();
}

const plus = (page: Page, season: number) =>
	page.getByRole('button', { name: `Watched another episode of season ${season}` });
const minus = (page: Page, season: number) =>
	page.getByRole('button', { name: `One episode back in season ${season}` });

test('step through a season: where you are, the time left, and the last episode ticks it', async ({
	page
}) => {
	const title = `Episode Show ${Date.now()}`;
	await page.goto('/settings?__e2e=1');
	await seedTvItem(page, title);
	await page.goto('/app');
	await openDetails(page, title);

	// Nothing watched yet: all 12 hours to go, and nothing to take back.
	await expect(panel(page)).toContainText('~12h');
	await expect(minus(page, 1)).toHaveCount(0);
	await expect(panel(page).getByText('8 eps')).toHaveCount(2);

	// Four episodes of season 1: 4 of its 8, so 3 hours off.
	for (let i = 0; i < 4; i++) await plus(page, 1).click();
	await expect(panel(page).getByText('E4 of 8')).toBeVisible();
	await expect(panel(page)).toContainText('~9h');
	// The season's chip on the card says it too, and so does its tooltip.
	const chip = page.getByRole('button', { name: 'S1 E4' }).first();
	await expect(chip).toBeVisible();
	await expect(chip).toHaveAttribute('title', /episode 4 of 8/);
	// Season 2 is untouched.
	await expect(panel(page).getByText('8 eps')).toHaveCount(1);

	// It is kept: a reload opens on the same place.
	await page.reload();
	await openDetails(page, title);
	await expect(panel(page).getByText('E4 of 8')).toBeVisible();
	await expect(panel(page)).toContainText('~9h');

	// − takes one back, and from episode 1 back to no position at all.
	await minus(page, 1).click();
	await expect(panel(page).getByText('E3 of 8')).toBeVisible();
	await minus(page, 1).click();
	await minus(page, 1).click();
	await expect(panel(page).getByText('E1 of 8')).toBeVisible();
	await minus(page, 1).click();
	await expect(minus(page, 1)).toHaveCount(0);
	await expect(panel(page).getByText('8 eps')).toHaveCount(2);
	await expect(panel(page)).toContainText('~12h');

	// Only one season holds a position: starting season 2 moves it there.
	await plus(page, 1).click();
	await plus(page, 2).click();
	await expect(panel(page).getByText('E1 of 8')).toHaveCount(1);
	await expect(minus(page, 1)).toHaveCount(0);
	await expect(minus(page, 2)).toBeVisible();

	// Back to season 1, and on to its last episode: that finishes the season, which
	// is ticked, so it has no position and no stepper any more.
	// From no position that is 8 taps: E1 to E7, and the 8th is the last episode.
	for (let i = 0; i < 8; i++) await plus(page, 1).click();
	await expect(plus(page, 1)).toHaveCount(0);
	await expect(page.getByRole('button', { name: '✓1' }).first()).toBeVisible();
	await expect(panel(page).getByText(/^E\d+ of \d+$/)).toHaveCount(0);
	// Season 1 is done: 6 hours left, all of it season 2.
	await expect(panel(page)).toContainText('~6h');
});

test('ticking the chip of the season you are partway through drops the position', async ({
	page
}) => {
	const title = `Tick Show ${Date.now()}`;
	await page.goto('/settings?__e2e=1');
	await seedTvItem(page, title);
	await page.goto('/app');
	await openDetails(page, title);

	await plus(page, 1).click();
	await plus(page, 1).click();
	await expect(panel(page).getByText('E2 of 8')).toBeVisible();

	// The panel's own chip for the season, ticked by hand.
	await panel(page).getByRole('button', { name: 'S1', exact: true }).click();
	await expect(page.getByRole('button', { name: '✓1' }).first()).toBeVisible();
	await expect(panel(page).getByText('E2 of 8')).toHaveCount(0);
	await expect(plus(page, 1)).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'S1 E2' })).toHaveCount(0);
});

test('the same stepper is in the detail panel on the Lists page', async ({ page }) => {
	const list = `E2E Episodes ${Date.now()}`;
	const title = `Listed Show ${Date.now()}`;
	await page.goto('/settings?__e2e=1');
	await seedTvItem(page, title, list);

	await page.goto('/lists');
	const card = page.locator(`[data-list-card="${list}"]`);
	await card.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	await card
		.getByText(title)
		.first()
		.click({ position: { x: 4, y: 4 } });
	await expect(panel(page)).toBeVisible();

	await plus(page, 2).click();
	await plus(page, 2).click();
	await expect(panel(page).getByText('E2 of 8')).toBeVisible();
	// The card behind it follows, and so does the list's own time left in its header:
	// 12 hours, less 2 of season 2's 8 episodes (6 hours), an hour and a half.
	await expect(card.getByRole('button', { name: 'S2 E2' })).toBeVisible();
	await expect(card).toContainText('~10h 30m');
});

test('your place follows you to another device', async ({ browser }) => {
	test.setTimeout(120_000);
	const email = uniqueEmail();
	const title = `Synced Episode Show ${Date.now()}`;

	const contextA = await browser.newContext();
	const pageA = await contextA.newPage();
	await signUp(pageA, email);
	await seedTvItem(pageA, title);

	await pageA.goto('/app?__e2e=1');
	await openDetails(pageA, title);
	for (let i = 0; i < 3; i++) await plus(pageA, 2).click();
	await expect(panel(pageA).getByText('E3 of 8')).toBeVisible();
	// Push it now rather than wait for the debounce.
	await pageA.evaluate(() =>
		(window as unknown as { __e2e: { syncNow: () => Promise<void> } }).__e2e.syncNow()
	);

	const contextB = await browser.newContext();
	const pageB = await contextB.newPage();
	await signIn(pageB, email);
	await pageB.goto('/app');
	await expect(pageB.getByText(title).first()).toBeVisible({ timeout: 15_000 });
	await expect(pageB.getByRole('button', { name: 'S2 E3' }).first()).toBeVisible({
		timeout: 15_000
	});
	await openDetails(pageB, title);
	await expect(panel(pageB).getByText('E3 of 8')).toBeVisible();

	await contextA.close();
	await contextB.close();
});
