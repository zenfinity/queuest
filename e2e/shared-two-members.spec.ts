import { test, expect, type Page } from '@playwright/test';
import { uniqueEmail, signUp, seedItem } from './helpers';

// #253's missing flow: two people on one shared list. Everything shared-list
// related that had gone wrong (#243's silently diverged copy, #229's sort that
// did nothing, #337's marks that never reached the other member) was invisible
// to a unit test and obvious with a second person looking at the same list. So:
// one account shares a list and invites another through the real invite link;
// the second joins in their own browser; both see the same titles; and what one
// marks watched is watched for the other (#342: a shared list has one watched
// state, not one per member), reaches the owner's own queue, and unwatching it
// sticks.

async function sharedSection(page: Page) {
	return page.locator('section', { has: page.getByRole('heading', { name: 'Shared Lists' }) });
}

async function expandShared(page: Page, list: string) {
	await page.goto('/lists');
	const shared = await sharedSection(page);
	await shared.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	return shared;
}

test('a second member’s watched mark is the whole list’s: the owner sees it, their queue follows, and an unwatch sticks', async ({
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
	// Share lives in the list's Info panel (#350).
	await owner.getByRole('button', { name: 'Info', exact: true }).click();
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

	// The owner, looking at the same list, sees it watched too: there is one
	// watched state per title, so it is hidden for the owner as well, and the
	// list says so. It is read from the list on open, so look until the push has
	// landed. There is no per-member "Watched by" anywhere.
	await expect(async () => {
		shared = await expandShared(owner, list);
		await expect(shared.getByText('Joint Title Two').first()).toBeVisible({ timeout: 8000 });
		await expect(shared.getByText('Joint Title One')).not.toBeVisible();
		await expect(shared.getByRole('button', { name: '1 watched hidden' })).toBeVisible({
			timeout: 8000
		});
	}).toPass({ timeout: 50_000 });
	await expect(shared.getByTitle('Watched by')).toHaveCount(0);

	// The owner's own queue has the title too (it stayed there when the list was
	// shared), and follows the list: it is watched, so the queue hides it.
	await expect(async () => {
		await owner.goto('/app');
		await expect(owner.getByText('Joint Title Two').first()).toBeVisible({ timeout: 8000 });
		await expect(owner.getByRole('button', { name: '1 watched hidden' })).toBeVisible({
			timeout: 8000
		});
	}).toPass({ timeout: 50_000 });
	await expect(owner.getByText('Joint Title One')).not.toBeVisible();

	// The owner changes their mind in the queue. An unwatch sticks: it reaches the
	// list, and the member, who marked it watched in the first place, sees the
	// title unwatched again.
	await owner.getByRole('button', { name: '1 watched hidden' }).click();
	const ownerCardOne = owner
		.locator('div', { has: owner.getByText('Joint Title One', { exact: true }) })
		.last();
	await ownerCardOne.getByRole('button', { name: /Unwatch/ }).click();
	await expect(ownerCardOne.getByRole('button', { name: /Unwatch/ })).toHaveCount(0);
	await owner.waitForLoadState('networkidle');

	await expect(async () => {
		const again = await expandShared(member, list);
		await expect(again.getByText('Joint Title One').first()).toBeVisible({ timeout: 8000 });
	}).toPass({ timeout: 50_000 });

	await ownerContext.close();
	await memberContext.close();
});
