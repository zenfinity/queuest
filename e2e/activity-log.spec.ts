import { test, expect, type Page } from '@playwright/test';
import { uniqueEmail, signUp, seedItem } from './helpers';

// #344: Settings → Activity. A unit test can't see what a person sees: that the
// click they made is the sentence that appears, that a shared list's log is
// read from the list (so the other member's action shows up, by name, in
// the owner's Settings), and that the filter narrows it.

const activity = (page: Page) => page.getByRole('list', { name: 'Recent activity' });

async function openActivity(page: Page) {
	await page.goto('/settings');
	await expect(page.locator('#activity')).toBeVisible();
	return page.locator('#activity');
}

test('what you do to your queue and lists shows up under Settings → Activity', async ({ page }) => {
	const stamp = Date.now();
	const list = `E2E Activity ${stamp}`;
	const renamed = `${list} Renamed`;
	await page.goto('/settings?__e2e=1');
	await seedItem(page, `Watched ${stamp}`, list);
	await seedItem(page, `Removed ${stamp}`, list);

	// Marked watched, and removed: the two things a person most often wonders about later.
	await page.goto('/app');
	const watchedCard = page.locator('div', {
		has: page.getByText(`Watched ${stamp}`, { exact: true })
	});
	await watchedCard.getByRole('button', { name: '✓ Watched', exact: true }).last().click();
	await expect(page.getByText(`Watched ${stamp}`)).toHaveCount(0);
	const removedCard = page.locator('div', {
		has: page.getByText(`Removed ${stamp}`, { exact: true })
	});
	await removedCard.getByRole('button', { name: 'Remove', exact: true }).last().click();
	await expect(page.getByText(`Removed ${stamp}`)).toHaveCount(0);

	// A list renamed, from its Info panel.
	await page.goto('/lists');
	await page.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	await page.getByRole('button', { name: 'Info', exact: true }).click();
	await page.getByLabel('List name').fill(renamed);
	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page.getByRole('button', { name: `Toggle ${renamed}`, exact: true })).toBeVisible();

	const section = await openActivity(page);
	const log = activity(page);
	await expect(log.getByText(`marked Watched ${stamp} watched`)).toBeVisible();
	await expect(log.getByText(`removed Removed ${stamp}`)).toBeVisible();
	await expect(log.getByText(`renamed the list ${list} to ${renamed}`)).toBeVisible();
	// Your own log says "You", and says which list or queue each line is about.
	await expect(log.getByText('You').first()).toBeVisible();

	// Newest first: the rename was last.
	await expect(log.locator('li').first()).toContainText('renamed the list');

	// The filter narrows to a list; the queue's own entries aren't in it.
	await section.getByLabel('Filter activity by list').selectOption({ label: renamed });
	await expect(log.locator('li')).toHaveCount(1);
	await expect(log.locator('li').first()).toContainText('renamed the list');
	await section.getByLabel('Filter activity by list').selectOption({ label: 'Everything' });
	await expect(log.getByText(`removed Removed ${stamp}`)).toBeVisible();

	// It is still there after a reload: it is stored, not a view of this page's state.
	await page.reload();
	await expect(activity(page).getByText(`removed Removed ${stamp}`)).toBeVisible();
});

test('on a shared list, everyone’s log is the same, and shows who did what', async ({
	browser
}) => {
	test.setTimeout(120_000);
	const stamp = Date.now();
	const list = `E2E Shared Activity ${stamp}`;
	const ownerEmail = uniqueEmail();
	const memberEmail = uniqueEmail();

	// ── Owner shares a list of two titles and invites someone ─────────────────
	const ownerContext = await browser.newContext();
	const owner = await ownerContext.newPage();
	await signUp(owner, ownerEmail);
	await seedItem(owner, `Joint One ${stamp}`, list);
	await seedItem(owner, `Joint Two ${stamp}`, list);

	await owner.goto('/lists');
	await owner.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	await owner.getByRole('button', { name: 'Info', exact: true }).click();
	await owner.getByRole('button', { name: 'Share', exact: true }).click();
	await owner.getByRole('button', { name: 'Share it' }).click();
	const ownerShared = owner.locator('section', {
		has: owner.getByRole('heading', { name: 'Shared Lists' })
	});
	await ownerShared.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	await owner.getByRole('button', { name: 'Invite', exact: true }).click();
	const inviteInput = owner.locator('input[readonly]');
	await expect(inviteInput).not.toHaveValue('');
	const inviteLink = await inviteInput.inputValue();

	// ── Member joins and marks one title watched ──────────────────────────────
	const memberContext = await browser.newContext();
	const member = await memberContext.newPage();
	await signUp(member, memberEmail);
	await member.goto(inviteLink);
	await member.getByRole('button', { name: `Join ${list}` }).click();
	await expect(member).toHaveURL(/\/app/);

	await member.goto('/lists');
	const memberShared = member.locator('section', {
		has: member.getByRole('heading', { name: 'Shared Lists' })
	});
	await memberShared.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	const card = memberShared
		.locator('div', { has: member.getByText(`Joint One ${stamp}`, { exact: true }) })
		.last();
	await card.getByRole('button', { name: '✓ Watched', exact: true }).click();
	await expect(memberShared.getByText(`Joint One ${stamp}`)).not.toBeVisible();
	await member.waitForLoadState('networkidle');

	// The member's own Settings has it, as "You", and says which list it was on.
	await expect(async () => {
		await openActivity(member);
		await expect(activity(member).getByText(`marked Joint One ${stamp} watched`)).toBeVisible({
			timeout: 8000
		});
	}).toPass({ timeout: 50_000 });
	const own = activity(member).locator('li', { hasText: `marked Joint One ${stamp} watched` });
	await expect(own).toContainText('You');
	await expect(own).toContainText(`${list} (shared)`);

	// The owner reads the same log from the list: the member's action, under the member's
	// email and in their color, which was not something the owner did.
	await expect(async () => {
		await openActivity(owner);
		await expect(activity(owner).getByText(`marked Joint One ${stamp} watched`)).toBeVisible({
			timeout: 8000
		});
	}).toPass({ timeout: 50_000 });
	const theirs = activity(owner).locator('li', { hasText: `marked Joint One ${stamp} watched` });
	await expect(theirs).toContainText(memberEmail);
	await expect(theirs.locator('span.font-medium')).toHaveAttribute('style', /var\(--member-\d+\)/);

	// And the owner's own lines about the shared list are the owner's: the list they shared
	// is in their log as "You shared the list …".
	await expect(activity(owner).getByText(`shared the list ${list}`)).toBeVisible();

	// The list is a filter choice, and narrows to what happened on it.
	const section = owner.locator('#activity');
	await section.getByLabel('Filter activity by list').selectOption({ label: `${list} (shared)` });
	await expect(activity(owner).locator('li')).toHaveCount(1);
	await expect(activity(owner).locator('li').first()).toContainText(memberEmail);

	await ownerContext.close();
	await memberContext.close();
});
