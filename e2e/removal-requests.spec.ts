import { test, expect, type Page } from '@playwright/test';
import { uniqueEmail, signUp, seedItem } from './helpers';

// #376: only the owner may remove a title from a shared list, so a member who
// wants one gone asks. Their request hides the title for them and puts it in
// front of the owner, who removes it for everyone or keeps it. What a unit test
// can't see is the two people: the member's screen after asking, the owner's
// list of requests, the answer reaching the member, and a title coming back.

const panel = (page: Page) => page.getByRole('dialog');

async function sharedSection(page: Page) {
	return page.locator('section', { has: page.getByRole('heading', { name: 'Shared Lists' }) });
}

async function openList(page: Page, list: string) {
	await page.goto('/lists');
	const shared = await sharedSection(page);
	await shared.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	return shared;
}

async function openTitle(page: Page, shared: ReturnType<Page['locator']>, title: string) {
	await shared
		.getByText(title)
		.first()
		.click({ position: { x: 4, y: 4 } });
	await expect(panel(page)).toBeVisible();
}

test('a member asks the owner to remove a title: hidden for them, answered by the owner, and recoverable', async ({
	browser
}) => {
	test.setTimeout(240_000);
	const stamp = Date.now();
	const list = `E2E Requests ${stamp}`;
	const asked = `Alpha ${stamp}`;
	const other = `Beta ${stamp}`;
	const ownerEmail = uniqueEmail();
	const memberEmail = uniqueEmail();

	// ── Owner shares a list of two titles and mints an invite ────────────────
	const ownerContext = await browser.newContext();
	const owner = await ownerContext.newPage();
	await signUp(owner, ownerEmail);
	await seedItem(owner, asked, list);
	await seedItem(owner, other, list);
	await owner.goto('/lists');
	await owner.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	await owner.getByRole('button', { name: 'Info', exact: true }).click();
	await owner.getByRole('button', { name: 'Share', exact: true }).click();
	await owner.getByRole('button', { name: 'Share it' }).click();
	const ownerShare = await sharedSection(owner);
	await ownerShare.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	await owner.getByRole('button', { name: 'Invite', exact: true }).click();
	const inviteInput = owner.locator('input[readonly]');
	await expect(inviteInput).not.toHaveValue('');
	const inviteLink = await inviteInput.inputValue();

	// ── Member joins through the real invite link ────────────────────────────
	const memberContext = await browser.newContext();
	const member = await memberContext.newPage();
	await signUp(member, memberEmail);
	await member.goto(inviteLink);
	await member.getByRole('button', { name: `Join ${list}` }).click();
	await expect(member).toHaveURL(/\/app/);

	// ── The member has a Remove, and it asks ─────────────────────────────────
	let memberShared = await openList(member, list);
	await expect(memberShared.getByText(asked).first()).toBeVisible();
	// The card's ✕ stays the owner's; the member's Remove is in the panel, where
	// there is room to say what it does.
	await expect(
		memberShared.getByRole('button', { name: /^Remove .* from this list$/ })
	).toHaveCount(0);
	await openTitle(member, memberShared, asked);
	await panel(member).getByRole('button', { name: '✕ Remove' }).click();
	await expect(
		panel(member).getByText(`Hide this for you and ask ${ownerEmail} to remove it for everyone?`)
	).toBeVisible();
	// #378: asking also signals the owner, and what crosses the wire is the kind
	// of event, never the title or who asked (the server could not read either).
	const signalled = member.waitForRequest(
		(r) => r.method() === 'POST' && /\/api\/collections\/[^/]+\/notify$/.test(r.url())
	);
	await panel(member).getByRole('button', { name: 'Hide and ask' }).click();
	await expect(panel(member)).toHaveCount(0);
	const signal = await signalled;
	expect(signal.postDataJSON()).toEqual({ kind: 'removal_request' });
	expect(signal.postData()).not.toContain(asked);
	expect(signal.postData()).not.toContain(memberEmail);

	// Hidden for them, and said so; the other title is untouched.
	await expect(memberShared.getByText(asked)).toHaveCount(0);
	await expect(memberShared.getByText(other).first()).toBeVisible();
	await expect(memberShared.getByRole('button', { name: '1 you asked to remove' })).toBeVisible();

	// ── The owner sees it: a count on the list, a strip, a marker ────────────
	await expect(async () => {
		await owner.goto('/lists');
		const header = (await sharedSection(owner)).getByRole('button', {
			name: `Toggle ${list}`,
			exact: true
		});
		await expect(header).toContainText('1 removal request', { timeout: 8000 });
	}).toPass({ timeout: 50_000 });
	const ownerShared = await openList(owner, list);
	const strip = ownerShared.getByRole('region', { name: 'Removal requests' });
	await expect(strip.getByText(asked)).toBeVisible();
	await expect(strip.getByText(`${memberEmail} asked to remove it`)).toBeVisible();
	// Still on the list for the owner, and marked.
	await expect(ownerShared.getByText('Removal requested', { exact: true })).toBeVisible();
	await expect(ownerShared.getByText(other).first()).toBeVisible();

	// ── Keep it: the title stays, the strip clears, the member still has it hidden
	await strip.getByRole('button', { name: 'Keep it' }).click();
	await expect(strip).toHaveCount(0);
	await expect(ownerShared.getByText(asked).first()).toBeVisible();
	await expect(ownerShared.getByText('Removal requested', { exact: true })).toHaveCount(0);

	await expect(async () => {
		memberShared = await openList(member, list);
		await expect(memberShared.getByRole('button', { name: '1 you asked to remove' })).toBeVisible({
			timeout: 8000
		});
	}).toPass({ timeout: 50_000 });
	await expect(memberShared.getByText(asked)).toHaveCount(0);

	// ── The member can still get it back ─────────────────────────────────────
	await memberShared.getByRole('button', { name: '1 you asked to remove' }).click();
	await expect(memberShared.getByText('Kept by owner', { exact: true })).toBeVisible();
	await openTitle(member, memberShared, asked);
	await expect(panel(member).getByText(`${ownerEmail} kept this on the list.`)).toBeVisible();
	await panel(member).getByRole('button', { name: '↩ Bring back' }).click();
	await expect(panel(member).getByRole('button', { name: '✕ Remove' })).toBeVisible();
	await panel(member).getByRole('button', { name: 'Close' }).click();
	await expect(memberShared.getByText('Kept by owner', { exact: true })).toHaveCount(0);
	await expect(memberShared.getByText(/you asked to remove/)).toHaveCount(0);
	await expect(memberShared.getByText(asked).first()).toBeVisible();

	// ── Asking again, and this time the owner removes it for everyone ────────
	await openTitle(member, memberShared, asked);
	await panel(member).getByRole('button', { name: '✕ Remove' }).click();
	await panel(member).getByRole('button', { name: 'Hide and ask' }).click();
	await expect(panel(member)).toHaveCount(0);
	await expect(memberShared.getByText(asked)).toHaveCount(0);

	let ownerAgain = ownerShared;
	await expect(async () => {
		ownerAgain = await openList(owner, list);
		await expect(
			ownerAgain.getByRole('region', { name: 'Removal requests' }).getByText(asked)
		).toBeVisible({ timeout: 8000 });
	}).toPass({ timeout: 50_000 });
	const again = ownerAgain.getByRole('region', { name: 'Removal requests' });
	await again.getByRole('button', { name: 'Remove it' }).click();
	await again.getByRole('button', { name: 'Confirm remove' }).click();
	await expect(again).toHaveCount(0);
	await expect(ownerAgain.getByText(asked)).toHaveCount(0);
	await expect(ownerAgain.getByText(other).first()).toBeVisible();

	// Gone for the member too, with nothing left hidden for them.
	await expect(async () => {
		memberShared = await openList(member, list);
		await expect(memberShared.getByText(other).first()).toBeVisible({ timeout: 8000 });
		await expect(memberShared.getByText(asked)).toHaveCount(0);
		await expect(memberShared.getByText(/you asked to remove/)).toHaveCount(0);
	}).toPass({ timeout: 50_000 });

	await ownerContext.close();
	await memberContext.close();
});
