import { test, expect, type Page } from '@playwright/test';
import { uniqueEmail, signUp, seedItem } from './helpers';

// #253's missing flow: two people on one shared list. Everything shared-list
// related that had gone wrong (#243's silently diverged copy, #229's sort that
// did nothing, #337's marks that never reached the other member) was invisible
// to a unit test and obvious with a second person looking at the same list. So:
// one account shares a list and invites another through the real invite link;
// the second joins in their own browser; both see the same titles; and what one
// marks watched shows up for the other.

async function sharedSection(page: Page) {
	return page.locator('section', { has: page.getByRole('heading', { name: 'Shared Lists' }) });
}

async function expandShared(page: Page, list: string) {
	await page.goto('/lists');
	const shared = await sharedSection(page);
	await shared.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	return shared;
}

test('a second member joins a shared list, sees its titles, and their watched mark shows to the owner', async ({
	browser
}) => {
	test.setTimeout(120_000);
	const list = `E2E Two Members ${Date.now()}`;

	// ── Owner: shares a list with two titles and mints an invite ─────────────
	const ownerContext = await browser.newContext();
	const owner = await ownerContext.newPage();
	await signUp(owner, uniqueEmail());
	await seedItem(owner, 'Joint Title One', list);
	await seedItem(owner, 'Joint Title Two', list);

	await owner.goto('/lists');
	await owner.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	await owner.getByRole('button', { name: 'Share', exact: true }).click();
	await owner.getByRole('button', { name: 'Share it' }).click();
	let shared = await sharedSection(owner);
	await shared.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	await owner.getByRole('button', { name: 'Invite', exact: true }).click();
	const inviteInput = owner.locator('input[readonly]');
	await expect(inviteInput).not.toHaveValue('');
	const inviteLink = await inviteInput.inputValue();

	// ── Member: their own account and browser, then the real invite link ─────
	const memberContext = await browser.newContext();
	const member = await memberContext.newPage();
	await signUp(member, uniqueEmail());
	await member.goto(inviteLink);
	await member.getByRole('button', { name: `Join ${list}` }).click();
	await expect(member).toHaveURL(/\/app/);

	// Both people see the same two titles in the shared list.
	const memberShared = await expandShared(member, list);
	await expect(memberShared.getByText('Joint Title One').first()).toBeVisible();
	await expect(memberShared.getByText('Joint Title Two').first()).toBeVisible();

	// The member marks one watched. Watched titles hide by default, so it leaves
	// their own unwatched view of the list.
	const cardOne = memberShared
		.locator('div', { has: member.getByText('Joint Title One', { exact: true }) })
		.last();
	await cardOne.getByRole('button', { name: '✓ Watched', exact: true }).click();
	await expect(memberShared.getByText('Joint Title One')).not.toBeVisible();

	// The owner, looking at the same list, sees the member's watcher avatar on that
	// title. It is read from the list on open, so look until the push has landed.
	await expect(async () => {
		shared = await expandShared(owner, list);
		await expect(shared.getByText('Joint Title One').first()).toBeVisible({ timeout: 8000 });
		// "Watched by" avatars: one entry (the member's), and the owner has not
		// watched it themselves.
		await expect(shared.getByTitle('Watched by').first()).toBeVisible({ timeout: 8000 });
	}).toPass({ timeout: 50_000 });
	// The title the member did not touch has no watchers.
	const cardTwo = shared
		.locator('div', { has: owner.getByText('Joint Title Two', { exact: true }) })
		.last();
	await expect(cardTwo.getByTitle('Watched by')).toHaveCount(0);

	await ownerContext.close();
	await memberContext.close();
});
