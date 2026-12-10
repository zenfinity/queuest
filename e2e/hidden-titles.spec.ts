import { test, expect } from '@playwright/test';
import { uniqueEmail, signUp, seedItem } from './helpers';

// #346: the Watched control and the service filter hide titles without a word,
// so a chip on one list ("also in Together") could point at a list that looked
// like it didn't have the title. Every view that hides titles now says how many
// and why, and the note puts them back. What a unit test can't see is the page
// agreeing with itself: the count, the header, and what's actually on screen.

const WATCHED_CONTROL = (mode: string) => ({ name: `Watched titles: ${mode}` });

test('the queue says how many watched titles it is hiding, and shows them when asked', async ({
	page
}) => {
	const stamp = Date.now();
	await page.goto('/settings?__e2e=1');
	await seedItem(page, `Alpha ${stamp}`);
	await seedItem(page, `Beta ${stamp}`);

	await page.goto('/app');
	await expect(page.getByText(`Alpha ${stamp}`).first()).toBeVisible();
	// Nothing hidden, nothing said.
	await expect(page.getByText(/watched hidden/)).toHaveCount(0);

	await page.getByRole('button', { name: '✓ Watched' }).first().click();
	const note = page.getByRole('button', { name: '1 watched hidden' });
	await expect(note).toBeVisible();

	await note.click();
	await expect(page.getByRole('button', WATCHED_CONTROL('Included'))).toBeVisible();
	await expect(page.getByText(/watched hidden/)).toHaveCount(0);
	await expect(page.getByText(`Alpha ${stamp}`).first()).toBeVisible();
	await expect(page.getByText(`Beta ${stamp}`).first()).toBeVisible();
});

test('a personal list says what it is hiding, in its body and not its header', async ({ page }) => {
	const list = `E2E Hidden Note ${Date.now()}`;
	await page.goto('/settings?__e2e=1');
	await seedItem(page, 'Gamma Title', list);
	await seedItem(page, 'Delta Title', list);

	await page.goto('/lists');
	const toggle = page.getByRole('button', { name: `Toggle ${list}`, exact: true });
	await toggle.click();
	await expect(toggle).toContainText('2 titles');
	await expect(toggle).not.toContainText('hidden');

	// Watched titles are hidden by default, so marking one takes it off the list.
	await page.getByRole('button', { name: '✓ Watched' }).first().click();
	await expect(toggle).toContainText('1 title');
	// The note in the pane says what's hidden; the header doesn't repeat it (#356).
	await expect(toggle).not.toContainText('hidden');
	const note = page.getByRole('button', { name: '1 watched hidden' });
	await expect(note).toBeVisible();

	await note.click();
	await expect(toggle).toContainText('2 titles');
	await expect(toggle).not.toContainText('hidden');
	await expect(page.getByText('Gamma Title').first()).toBeVisible();
	await expect(page.getByText('Delta Title').first()).toBeVisible();
});

// The shared list is its own view with its own filter pipeline
// (SharedListSection), not the personal lists' — worth a run of its own. A
// watched mark here also reaches any other shared list with the title (#337),
// so the state that started this — one list hiding a title another still
// shows — can't be built from the UI; what's checked is that a shared list
// which hides a watched title says so.
test('a shared list that hides a watched title says so, and can show it again', async ({
	page
}) => {
	const stamp = Date.now();
	const list = `E2E Shared Hidden ${stamp}`;
	const watched = `Watched ${stamp}`;
	const unwatched = `Unwatched ${stamp}`;

	await signUp(page, uniqueEmail());
	await seedItem(page, watched, list);
	await seedItem(page, unwatched, list);
	await page.goto('/lists');
	await page.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	// Share lives in the list's Info panel (#350).
	await page.getByRole('button', { name: 'Info', exact: true }).click();
	await page.getByRole('button', { name: 'Share', exact: true }).click();
	await page.getByRole('button', { name: 'Share it' }).click();

	const shared = page.locator('section', {
		has: page.getByRole('heading', { name: 'Shared Lists' })
	});
	const toggle = shared.getByRole('button', { name: `Toggle ${list}`, exact: true });
	await toggle.click();
	await expect(toggle).toContainText('2 titles');
	await expect(shared.getByRole('button', { name: /watched hidden/ })).toHaveCount(0);

	await shared.getByRole('button', { name: '✓ Watched' }).first().click();
	await expect(toggle).toContainText('1 title');
	await expect(toggle).not.toContainText('hidden');
	const note = shared.getByRole('button', { name: '1 watched hidden' });
	await expect(note).toBeVisible();

	await note.click();
	await expect(toggle).toContainText('2 titles');
	await expect(toggle).not.toContainText('hidden');
	await expect(shared.getByText(watched).first()).toBeVisible();
	await expect(shared.getByText(unwatched).first()).toBeVisible();
});
