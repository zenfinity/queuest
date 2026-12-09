import { test, expect, type Page } from '@playwright/test';
import { uniqueEmail, signUp, seedTvItem } from './helpers';

// #134 on shared lists: your place inside a season ("S1 E4") is the list's own,
// the same for every member, and stays in step with your queue both ways, like
// watched and seasons (#337, #342). The merge and mirror rules are unit-tested;
// what only a real run shows is that a tap lands as the right chip, stepper and
// time left in the other place, through real encrypted pushes, for two people.
//
// seedTvItem is two seasons of 8 episodes, 6 hours each: 12 hours in all.

const panel = (page: Page) => page.getByRole('dialog');
const plus = (page: Page, season: number) =>
	page.getByRole('button', { name: `Watched another episode of season ${season}` });
const minus = (page: Page, season: number) =>
	page.getByRole('button', { name: `One episode back in season ${season}` });

async function sharedSection(page: Page) {
	return page.locator('section', { has: page.getByRole('heading', { name: 'Shared Lists' }) });
}

async function openShared(page: Page, list: string) {
	await page.goto('/lists');
	const shared = await sharedSection(page);
	await shared.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	return shared;
}

/** Shares the personal list the title is in, so it is on a shared list too. */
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

// Several page loads and encrypted pushes, polled until they land: on a busy
// machine that is slow, so each test and each poll get generous time.
test.setTimeout(150_000);

test('steps work on a shared list and stay in step with the queue, both ways', async ({ page }) => {
	const list = `E2E Shared Episodes ${Date.now()}`;
	const title = `Shared Episode Show ${Date.now()}`;
	await signUp(page, uniqueEmail());
	await seedTvItem(page, title, list);
	await shareList(page, list);

	// The detail panel of the shared card has the stepper, and the time left counts it.
	let shared = await openShared(page, list);
	await shared
		.getByText(title)
		.first()
		.click({ position: { x: 4, y: 4 } });
	await expect(panel(page)).toBeVisible();
	await expect(panel(page)).toContainText('~12h');
	for (let i = 0; i < 4; i++) await plus(page, 1).click();
	await expect(panel(page).getByText('E4 of 8')).toBeVisible();
	await expect(panel(page)).toContainText('~9h');
	// The card behind it says where you are, and so does its tooltip.
	const chip = shared.getByRole('button', { name: 'S1 E4' });
	await expect(chip).toBeVisible();
	await expect(chip).toHaveAttribute('title', /episode 4 of 8/);
	await page.waitForLoadState('networkidle');

	// It reaches your own queue, which has the title too.
	await expect(async () => {
		await page.goto('/app');
		await expect(page.getByRole('button', { name: 'S1 E4' }).first()).toBeVisible({
			timeout: 8000
		});
	}).toPass({ timeout: 50_000 });

	// And the other way: a step taken back in the queue reaches the shared list.
	await page
		.getByRole('button', { name: `View details for ${title}` })
		.or(page.getByRole('button', { name: title, exact: true }))
		.first()
		.click();
	await expect(panel(page)).toBeVisible();
	await minus(page, 1).click();
	await expect(panel(page).getByText('E3 of 8')).toBeVisible();
	await page.waitForLoadState('networkidle');
	await expect(async () => {
		shared = await openShared(page, list);
		await expect(shared.getByRole('button', { name: 'S1 E3' })).toBeVisible({ timeout: 8000 });
	}).toPass({ timeout: 50_000 });

	// Finishing the season on the shared list ticks it: no position, no stepper.
	// From E3 that is 5 taps: E4 to E7, and the 5th is the last episode.
	await shared
		.getByText(title)
		.first()
		.click({ position: { x: 4, y: 4 } });
	await expect(panel(page)).toBeVisible();
	for (let i = 0; i < 5; i++) await plus(page, 1).click();
	await expect(plus(page, 1)).toHaveCount(0);
	// Ticked on the card behind the panel and in the panel's own chips.
	await expect(shared.getByRole('button', { name: '✓1' })).toHaveCount(2);
	await expect(panel(page).getByText(/^E\d+ of \d+$/)).toHaveCount(0);
	await expect(panel(page)).toContainText('~6h');
	await page.waitForLoadState('networkidle');

	// The queue follows: season 1 ticked, and no position left anywhere.
	await expect(async () => {
		await page.goto('/app');
		await expect(page.getByRole('button', { name: '✓1' }).first()).toBeVisible({ timeout: 8000 });
	}).toPass({ timeout: 50_000 });
	await expect(page.getByRole('button', { name: /^S1 E\d+$/ })).toHaveCount(0);
});

test('a second member sees the place the other left it, and can move it on', async ({
	browser
}) => {
	const list = `E2E Two Members Episodes ${Date.now()}`;
	const title = `Joint Episode Show ${Date.now()}`;

	// ── Owner: shares a list with the title and mints an invite ───────────────
	const ownerContext = await browser.newContext();
	const owner = await ownerContext.newPage();
	await signUp(owner, uniqueEmail());
	await seedTvItem(owner, title, list);
	await shareList(owner, list);
	let ownerShared = await openShared(owner, list);
	await owner.getByRole('button', { name: 'Invite', exact: true }).click();
	const inviteInput = owner.locator('input[readonly]');
	await expect(inviteInput).not.toHaveValue('');
	const inviteLink = await inviteInput.inputValue();

	// ── Member: their own account and browser, then the real invite link ──────
	const memberContext = await browser.newContext();
	const member = await memberContext.newPage();
	await signUp(member, uniqueEmail());
	await member.goto(inviteLink);
	await member.getByRole('button', { name: `Join ${list}` }).click();
	await expect(member).toHaveURL(/\/app/);

	// The member steps two episodes into season 2 on the list.
	let memberShared = await openShared(member, list);
	await memberShared
		.getByText(title)
		.first()
		.click({ position: { x: 4, y: 4 } });
	await expect(panel(member)).toBeVisible();
	await plus(member, 2).click();
	await plus(member, 2).click();
	await expect(panel(member).getByText('E2 of 8')).toBeVisible();
	await expect(memberShared.getByRole('button', { name: 'S2 E2' })).toBeVisible();
	await member.waitForLoadState('networkidle');

	// The owner, looking at the same list, is there too: one place per title for
	// the whole list, with no "whose progress" to it. Read from the list on open,
	// so look until the push has landed.
	await expect(async () => {
		ownerShared = await openShared(owner, list);
		await expect(ownerShared.getByRole('button', { name: 'S2 E2' })).toBeVisible({
			timeout: 8000
		});
	}).toPass({ timeout: 50_000 });

	// ...and opening the list brought it into the owner's own queue as well.
	await expect(async () => {
		await owner.goto('/app');
		await expect(owner.getByRole('button', { name: 'S2 E2' }).first()).toBeVisible({
			timeout: 8000
		});
	}).toPass({ timeout: 50_000 });

	// The owner moves it on from the queue, and the member's list follows.
	await owner
		.getByRole('button', { name: `View details for ${title}` })
		.or(owner.getByRole('button', { name: title, exact: true }))
		.first()
		.click();
	await expect(panel(owner)).toBeVisible();
	await plus(owner, 2).click();
	await expect(panel(owner).getByText('E3 of 8')).toBeVisible();
	await owner.waitForLoadState('networkidle');
	await expect(async () => {
		memberShared = await openShared(member, list);
		await expect(memberShared.getByRole('button', { name: 'S2 E3' })).toBeVisible({
			timeout: 8000
		});
	}).toPass({ timeout: 50_000 });

	await ownerContext.close();
	await memberContext.close();
});
