import { test, expect, type Page } from '@playwright/test';
import { uniqueEmail, signUp, seedItem } from './helpers';

// #345: Undo from Settings → Activity. What a unit test can't see is the whole
// round trip: that the button is on the entry a person is looking at, that
// pressing it puts the title back where they'll find it (the queue, not just a
// row in storage), that the entry then says it was undone, and that on a
// shared list it is the same for the other member.

const activity = (page: Page) => page.getByRole('list', { name: 'Recent activity' });

async function openActivity(page: Page) {
	await page.goto('/settings');
	await expect(page.locator('#activity')).toBeVisible();
}

test('you can take back a mark and a removal from Settings → Activity', async ({ page }) => {
	const stamp = Date.now();
	const list = `E2E Undo ${stamp}`;
	await page.goto('/settings?__e2e=1');
	await seedItem(page, `Marked ${stamp}`, list);
	await seedItem(page, `Gone ${stamp}`, list);

	await page.goto('/app');
	const markedCard = page.locator('div', {
		has: page.getByText(`Marked ${stamp}`, { exact: true })
	});
	await markedCard.getByRole('button', { name: '✓ Watched', exact: true }).last().click();
	await expect(page.getByText(`Marked ${stamp}`)).toHaveCount(0);
	const goneCard = page.locator('div', { has: page.getByText(`Gone ${stamp}`, { exact: true }) });
	await goneCard.getByRole('button', { name: 'Remove', exact: true }).last().click();
	await expect(page.getByText(`Gone ${stamp}`)).toHaveCount(0);

	await openActivity(page);
	const log = activity(page);

	// Each undoable entry has the button; the list has more than one.
	await expect(
		log.getByRole('button', { name: `Undo: marked Marked ${stamp} watched` })
	).toBeVisible();

	// Undo the removal: the title is back in the queue, in its list, and the log says so.
	await log.getByRole('button', { name: `Undo: removed Gone ${stamp}` }).click();
	await expect(log.getByText(`undid removing Gone ${stamp}`)).toBeVisible();
	await expect(
		log.locator('li', { hasText: `removed Gone ${stamp}` }).filter({ hasNotText: 'undid' })
	).toContainText('Undone');

	// Undo the watched mark.
	await log.getByRole('button', { name: `Undo: marked Marked ${stamp} watched` }).click();
	await expect(log.getByText(`undid marking Marked ${stamp} watched`)).toBeVisible();

	await page.goto('/app');
	await expect(page.getByText(`Gone ${stamp}`, { exact: true }).first()).toBeVisible();
	await expect(page.getByText(`Marked ${stamp}`, { exact: true }).first()).toBeVisible();

	// What was undone no longer offers it again; the undo itself can be undone (redo).
	await openActivity(page);
	await expect(
		activity(page).getByRole('button', { name: `Undo: marked Marked ${stamp} watched` })
	).toHaveCount(0);
	await expect(
		activity(page).getByRole('button', { name: `Undo: undid marking Marked ${stamp} watched` })
	).toBeVisible();
});

test('an entry is not offered for undo once its title has changed since', async ({ page }) => {
	const stamp = Date.now();
	await page.goto('/settings?__e2e=1');
	await seedItem(page, `Once ${stamp}`);

	// Removed, put back, removed again.
	await page.goto('/app');
	const card = () => page.locator('div', { has: page.getByText(`Once ${stamp}`, { exact: true }) });
	await card().getByRole('button', { name: 'Remove', exact: true }).last().click();
	await expect(page.getByText(`Once ${stamp}`)).toHaveCount(0);
	await openActivity(page);
	await activity(page)
		.getByRole('button', { name: `Undo: removed Once ${stamp}` })
		.click();
	await expect(activity(page).getByText(`undid removing Once ${stamp}`)).toBeVisible();
	await page.goto('/app');
	await card().getByRole('button', { name: 'Remove', exact: true }).last().click();
	await expect(page.getByText(`Once ${stamp}`)).toHaveCount(0);

	await openActivity(page);
	const log = activity(page);
	// The newest removal is the one that can be undone. The put-back can't be: the
	// title has been removed since, and undoing it would be undoing the wrong thing.
	await expect(log.getByRole('button', { name: `Undo: removed Once ${stamp}` })).toHaveCount(1);
	await expect(log.getByRole('button', { name: `Undo: undid removing Once ${stamp}` })).toHaveCount(
		0
	);
	await expect(log.getByText(/Can’t undo: (removed|changed) since/).first()).toBeVisible();
});

test('on a shared list, a member’s action can be undone by the owner, and both see it', async ({
	browser
}) => {
	test.setTimeout(150_000);
	const stamp = Date.now();
	const list = `E2E Shared Undo ${stamp}`;
	const ownerEmail = uniqueEmail();
	const memberEmail = uniqueEmail();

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

	const memberContext = await browser.newContext();
	const member = await memberContext.newPage();
	await signUp(member, memberEmail);
	await member.goto(inviteLink);
	await member.getByRole('button', { name: `Join ${list}` }).click();
	await expect(member).toHaveURL(/\/app/);

	// The member marks one title watched: it leaves the list's view for everyone.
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

	// The owner finds it in Settings → Activity and undoes it.
	const undoButton = owner.getByRole('button', {
		name: `Undo: marked Joint One ${stamp} watched`
	});
	await expect(async () => {
		await openActivity(owner);
		await expect(undoButton).toBeVisible({ timeout: 8000 });
	}).toPass({ timeout: 50_000 });
	await undoButton.click();

	// The log now has the owner's undo, and the member's entry is marked undone.
	const undid = activity(owner).locator('li', {
		hasText: `undid marking Joint One ${stamp} watched`
	});
	await expect(undid).toBeVisible();
	await expect(undid).toContainText('You');
	await expect(
		activity(owner)
			.locator('li', { hasText: `marked Joint One ${stamp} watched` })
			.filter({ hasNotText: 'undid' })
	).toContainText('Undone');

	// The title is back on the shared list, for the owner...
	await owner.goto('/lists');
	await ownerShared
		.getByRole('button', { name: `Toggle ${list}`, exact: true })
		.first()
		.click();
	await expect(ownerShared.getByText(`Joint One ${stamp}`, { exact: true }).first()).toBeVisible();

	// ...and the member sees the undo, under the owner's email.
	await expect(async () => {
		await openActivity(member);
		await expect(
			activity(member).locator('li', { hasText: `undid marking Joint One ${stamp} watched` })
		).toContainText(ownerEmail, { timeout: 8000 });
	}).toPass({ timeout: 50_000 });

	await ownerContext.close();
	await memberContext.close();
});
