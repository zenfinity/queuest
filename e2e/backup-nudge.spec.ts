import { test, expect, type Page } from '@playwright/test';
import { uniqueEmail, signUp, seedItem } from './helpers';

// #258: a one-time prompt to download a backup, once the queue holds something
// worth losing and this device has never made one. What a unit test of the rule
// can't see is that it actually appears on the queue page, that dismissing it
// sticks across a reload, and that making a backup is what ends it.

const nudge = (page: Page) => page.getByRole('region', { name: 'Back up your queue' });

/** Mark the one seeded title watched from the queue page, leaving the first-visit budget callout up. */
async function markWatched(page: Page, title: string) {
	await page.goto('/settings?__e2e=1');
	await seedItem(page, title);
	await page.goto('/app');
	const card = page.locator('div', { has: page.getByText(title, { exact: true }) });
	await card.getByRole('button', { name: '✓ Watched', exact: true }).last().click();
	await expect(page.getByText(title)).toHaveCount(0);
}

const skipBudgetCallout = (page: Page) => page.getByRole('button', { name: 'Skip' }).click();

/**
 * The state most of these start from: history on the queue, and the first-visit budget
 * callout already out of the way (with sync on it never shows, because the account's
 * prefs arrive with a budget, so the flag is set directly rather than clicked).
 */
async function seedWatched(page: Page, title: string) {
	await page.goto('/settings?__e2e=1');
	await page.evaluate(() => localStorage.setItem('sq:budget-callout-dismissed', 'true'));
	await markWatched(page, title);
}

test('a queue with a little in it is left alone; watched history brings the nudge', async ({
	page
}) => {
	const stamp = Date.now();
	await page.goto('/settings?__e2e=1');
	await seedItem(page, `Plain ${stamp}`);
	await page.goto('/app');
	await expect(page.getByText(`Plain ${stamp}`, { exact: true }).first()).toBeVisible();
	await skipBudgetCallout(page);
	await expect(nudge(page)).toHaveCount(0);

	const card = page.locator('div', { has: page.getByText(`Plain ${stamp}`, { exact: true }) });
	await card.getByRole('button', { name: '✓ Watched', exact: true }).last().click();
	// The title leaving the list means the write has landed; only then is a reload safe.
	await expect(page.getByText(`Plain ${stamp}`)).toHaveCount(0);
	await page.reload();
	await expect(nudge(page)).toBeVisible();
	// Without sync, it says the truth about that: this browser is the only copy.
	await expect(nudge(page)).toContainText('live only in this browser');
});

test('it waits behind the first-visit budget callout, then takes its place', async ({ page }) => {
	await markWatched(page, `Callout ${Date.now()}`);
	// The callout is the page's one ask at a time: the nudge is not stacked on it.
	await expect(page.getByText('Set your monthly viewing budget')).toBeVisible();
	await expect(nudge(page)).toHaveCount(0);

	await skipBudgetCallout(page);
	await expect(nudge(page)).toBeVisible();
});

test('dismissing it is for good, across a reload', async ({ page }) => {
	await seedWatched(page, `Dismiss ${Date.now()}`);
	await page.reload();
	await expect(nudge(page)).toBeVisible();

	await nudge(page).getByRole('button', { name: 'Dismiss backup reminder' }).click();
	await expect(nudge(page)).toHaveCount(0);

	await page.reload();
	// Give the page time to have shown it, had it been going to.
	await expect(page.getByText('Select', { exact: true }).first()).toBeVisible();
	await expect(nudge(page)).toHaveCount(0);
	// It is kept with the other synced hint state, so it follows the account.
	const hints = await page.evaluate(() => localStorage.getItem('sq:hints'));
	expect(JSON.parse(hints ?? '{}').backup.usedAt).toBeTruthy();
});

test('it leads to the export, and making a backup is what ends it', async ({ page }) => {
	await seedWatched(page, `Export ${Date.now()}`);
	await page.reload();
	await nudge(page).getByRole('link', { name: 'Back up now' }).click();
	await expect(page).toHaveURL(/\/settings#export$/);
	await expect(page.getByRole('heading', { name: 'Export Watchlist' })).toBeVisible();

	await page.getByLabel('Export passphrase').fill('backup-test-passphrase');
	const download = page.waitForEvent('download');
	await page.getByRole('button', { name: 'Download' }).click();
	await download;
	await expect(page.getByTestId('last-backup')).toContainText('Today');

	await page.goto('/app');
	await expect(page.getByText('Select', { exact: true }).first()).toBeVisible();
	await expect(nudge(page)).toHaveCount(0);
});

test('with sync on, it says what sync does and does not protect against', async ({ page }) => {
	await signUp(page, uniqueEmail());
	await seedWatched(page, `Synced ${Date.now()}`);
	await page.reload();
	await expect(nudge(page)).toBeVisible();
	await expect(nudge(page)).toContainText('lose your passphrase and your recovery code');
	await expect(nudge(page)).not.toContainText('only in this browser');
});
