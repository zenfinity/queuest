import { test, expect, type Locator, type Page } from '@playwright/test';
import { uniqueEmail, signUp, seedItem } from './helpers';

// #350: an expanded list's footer is just Info (plus Invite on a shared list you
// own). The name, the color, Share and the delete or leave all live inside it,
// the member list shows each person in their own color with their role, and a
// shared list's Rankings sit under its cards. What a unit test can't see is the
// page: what is where, that renaming in place keeps the list open, and that
// collapsing a list disarms a delete that was waiting for its confirm.

async function sharedSection(page: Page) {
	return page.locator('section', { has: page.getByRole('heading', { name: 'Shared Lists' }) });
}

const top = async (locator: Locator) => (await locator.first().boundingBox())!.y;

test('a personal list keeps its settings in Info: rename in place, delete behind two taps', async ({
	page
}) => {
	const list = `E2E Info ${Date.now()}`;
	const renamed = `${list} Renamed`;
	await page.goto('/settings?__e2e=1');
	await seedItem(page, 'Info Title', list);

	await page.goto('/lists');
	const card = page.locator(`[data-list-card="${list}"]`);
	await card.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();

	// The footer is only Info; everything else is inside it.
	await expect(card.getByRole('button', { name: 'Info', exact: true })).toBeVisible();
	for (const name of ['Read-only link', 'Rename', 'Delete']) {
		await expect(card.getByRole('button', { name, exact: true })).toHaveCount(0);
	}
	await expect(card.getByLabel('List color')).toHaveCount(0);

	await card.getByRole('button', { name: 'Info', exact: true }).click();
	await expect(card.getByLabel('List color')).toHaveCount(1);
	// The color is a labelled control (#358): a drop in the list's color and the word
	// "Color", big enough to tap, ringed when its picker is focused.
	const colorControl = card.getByTitle('Change color');
	await expect(colorControl).toHaveText('Color');
	const picked = await card.getByLabel('List color').inputValue();
	await expect(colorControl.locator('svg path')).toHaveAttribute('fill', new RegExp(picked, 'i'));
	expect((await colorControl.boundingBox())!.height).toBeGreaterThanOrEqual(36);
	await expect(colorControl).toHaveCSS('cursor', 'pointer');
	await expect(colorControl).toHaveCSS('box-shadow', 'none');
	await card.getByLabel('List color').focus();
	await expect(colorControl).not.toHaveCSS('box-shadow', 'none');
	await expect(card.getByRole('button', { name: 'Read-only link', exact: true })).toBeVisible();
	await expect(card.getByLabel('List name')).toHaveValue(list);

	// Saving only offers itself once the name has changed, and the list stays open.
	await expect(card.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
	await card.getByLabel('List name').fill(renamed);
	await card.getByRole('button', { name: 'Save', exact: true }).click();
	const after = page.locator(`[data-list-card="${renamed}"]`);
	await expect(after.getByRole('button', { name: `Toggle ${renamed}`, exact: true })).toBeVisible();
	await expect(after.getByText('Info Title').first()).toBeVisible();
	await expect(after.getByLabel('List name')).toHaveValue(renamed);

	// Delete takes a second tap, and collapsing the list drops the first one.
	await after.getByRole('button', { name: 'Delete', exact: true }).click();
	await expect(after.getByText('Delete list? Items stay.')).toBeVisible();
	await after.getByRole('button', { name: `Toggle ${renamed}`, exact: true }).click();
	await after.getByRole('button', { name: `Toggle ${renamed}`, exact: true }).click();
	await after.getByRole('button', { name: 'Info', exact: true }).click();
	await expect(after.getByText('Delete list? Items stay.')).toHaveCount(0);

	await after.getByRole('button', { name: 'Delete', exact: true }).click();
	await after.getByRole('button', { name: 'Confirm', exact: true }).click();
	await expect(page.getByRole('button', { name: `Toggle ${renamed}`, exact: true })).toHaveCount(0);
});

test('a shared list: settings in Info, members in their colors with their role, Rankings under the cards', async ({
	browser
}) => {
	test.setTimeout(120_000);
	const stamp = Date.now();
	const list = `E2E Shared Info ${stamp}`;
	const renamed = `${list} Renamed`;
	const ownerEmail = uniqueEmail();
	const memberEmail = uniqueEmail();

	// ── Owner ────────────────────────────────────────────────────────────────
	const ownerPage = await (await browser.newContext()).newPage();
	await signUp(ownerPage, ownerEmail);
	await seedItem(ownerPage, `Info One ${stamp}`, list);
	await seedItem(ownerPage, `Info Two ${stamp}`, list);

	await ownerPage.goto('/lists');
	await ownerPage.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	await ownerPage.getByRole('button', { name: 'Info', exact: true }).click();
	await ownerPage.getByRole('button', { name: 'Share', exact: true }).click();
	await ownerPage.getByRole('button', { name: 'Share it' }).click();
	const shared = await sharedSection(ownerPage);
	await shared.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	await expect(shared.getByText(`Info Two ${stamp}`).first()).toBeVisible();

	// The footer is Invite and Info. The role label, color and the rest are inside Info.
	await expect(shared.getByRole('button', { name: 'Invite', exact: true })).toBeVisible();
	await expect(shared.getByRole('button', { name: 'Info', exact: true })).toBeVisible();
	for (const name of ['Rename', 'Delete', 'Leave']) {
		await expect(shared.getByRole('button', { name, exact: true })).toHaveCount(0);
	}
	await expect(shared.getByText('You own this')).toHaveCount(0);
	await expect(shared.getByLabel('List color')).toHaveCount(0);

	// Select stays up with the view; Rankings come after the cards, above Info.
	const select = shared.getByRole('button', { name: 'Select', exact: true });
	const rankings = shared.getByRole('button', { name: /Rankings/ });
	const info = shared.getByRole('button', { name: 'Info', exact: true });
	const cardY = await top(shared.getByText(`Info Two ${stamp}`));
	expect(await top(select)).toBeLessThan(cardY);
	expect(cardY).toBeLessThan(await top(rankings));
	expect(await top(rankings)).toBeLessThan(await top(info));

	// Invite opens Info with the link; the owner's own entry shows their color and role.
	await shared.getByRole('button', { name: 'Invite', exact: true }).click();
	const inviteInput = ownerPage.locator('input[readonly]');
	await expect(inviteInput).not.toHaveValue('');
	const inviteLink = await inviteInput.inputValue();
	await expect(shared.getByLabel('List color')).toHaveCount(1);
	await expect(shared.getByTitle('Change color')).toHaveText('Color');
	const ownerRow = shared.locator('li', { hasText: ownerEmail });
	await expect(ownerRow.locator('span.font-medium')).toHaveAttribute(
		'style',
		/var\(--member-\d+\)/
	);
	await expect(ownerRow.getByText('owner', { exact: true })).toBeVisible();

	// The owner renames in place; the header follows and the panel stays open.
	await shared.getByLabel('List name').fill(renamed);
	await shared.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(
		shared.getByRole('button', { name: `Toggle ${renamed}`, exact: true })
	).toBeVisible();
	await expect(shared.getByLabel('List name')).toHaveValue(renamed);

	// Delete takes a second tap, and collapsing the list drops the first one.
	await shared.getByRole('button', { name: 'Delete', exact: true }).click();
	await expect(shared.getByText('Delete for everyone?')).toBeVisible();
	await shared.getByRole('button', { name: `Toggle ${renamed}`, exact: true }).click();
	await shared.getByRole('button', { name: `Toggle ${renamed}`, exact: true }).click();
	await shared.getByRole('button', { name: 'Info', exact: true }).click();
	await expect(shared.getByText('Delete for everyone?')).toHaveCount(0);
	await expect(shared.getByRole('button', { name: 'Delete', exact: true })).toBeVisible();

	// ── Member ───────────────────────────────────────────────────────────────
	const memberPage = await (await browser.newContext()).newPage();
	await signUp(memberPage, memberEmail);
	await memberPage.goto(inviteLink);
	await memberPage.getByRole('button', { name: `Join ${renamed}` }).click();
	await expect(memberPage).toHaveURL(/\/app/);

	await memberPage.goto('/lists');
	const memberShared = await sharedSection(memberPage);
	await memberShared.getByRole('button', { name: `Toggle ${renamed}`, exact: true }).click();
	await memberShared.getByRole('button', { name: 'Info', exact: true }).click();

	// A member sees the name and color but can't change them, and leaves instead of deleting.
	await expect(memberShared.getByLabel('List name')).toHaveCount(0);
	await expect(memberShared.getByLabel('List color')).toHaveCount(0);
	// The color is shown as the drop alone: no "Color" label, no pointer, no hover state,
	// and the tooltip says why (#358).
	const readOnlyColor = memberShared.getByTitle(/List color — only the owner can change this/);
	await expect(readOnlyColor).toBeVisible();
	await expect(readOnlyColor).toHaveText('');
	await expect(readOnlyColor.locator('svg path')).toHaveAttribute('fill', /^#/);
	await expect(readOnlyColor).not.toHaveCSS('cursor', 'pointer');
	await expect(memberShared.getByTitle('Change color')).toHaveCount(0);
	await expect(memberShared.getByText('Color', { exact: true })).toHaveCount(0);
	await expect(memberShared.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0);
	await expect(memberShared.getByRole('button', { name: 'Invite', exact: true })).toHaveCount(0);
	await memberShared.getByRole('button', { name: 'Leave', exact: true }).click();
	await expect(memberShared.getByText('Leave this list?')).toBeVisible();
	await memberShared.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(memberShared.getByText('Leave this list?')).toHaveCount(0);

	// Both people are listed, each with their role.
	await expect(
		memberShared.locator('li', { hasText: ownerEmail }).getByText('owner')
	).toBeVisible();
	await expect(
		memberShared.locator('li', { hasText: memberEmail }).getByText('member', { exact: true })
	).toBeVisible();
});
