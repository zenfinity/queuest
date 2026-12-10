import { test, expect, type Page } from '@playwright/test';
import { uniqueEmail, signUp, seedItem, seedReturningTvItem, addAiredSeason } from './helpers';

// #347: a series you have watched every aired season of, and that is still
// returning, is caught up — not watched. It leaves the queue when you say so,
// stays out of the Watched filter, and comes back by itself when a new season
// airs. The derivation is unit-tested; what only a real run shows is the page
// agreeing with itself: the button, the dock control, the note, and the title
// reappearing from refreshed data.

const CAUGHT_UP_CONTROL = (mode: string) => ({ name: `Caught up titles: ${mode}` });
const WATCHED_CONTROL = (mode: string) => ({ name: `Watched titles: ${mode}` });

test('a returning series you mark is caught up: hidden, counted, and back when a season airs', async ({
	page
}) => {
	const stamp = Date.now();
	const show = `Returning ${stamp}`;
	const movie = `Plain ${stamp}`;
	await page.goto('/settings?__e2e=1');
	await seedReturningTvItem(page, show);
	await seedItem(page, movie);

	await page.goto('/app');
	await expect(page.getByText(show).first()).toBeVisible();
	await expect(page.getByText(movie).first()).toBeVisible();
	await expect(page.getByRole('button', CAUGHT_UP_CONTROL('Hidden'))).toBeVisible();

	// The series says "Caught up"; the movie still says "Watched".
	await expect(page.getByRole('button', { name: '✓ Watched' })).toHaveCount(1);
	await page.getByRole('button', { name: '✓ Caught up' }).click();

	// It leaves the queue and is counted under its own name — not as watched.
	await expect(page.getByText(show)).toHaveCount(0);
	await expect(page.getByText(movie).first()).toBeVisible();
	const note = page.getByRole('button', { name: '1 caught up hidden' });
	await expect(note).toBeVisible();
	await expect(page.getByText(/watched hidden/)).toHaveCount(0);

	// The Watched control is a different thing and does not bring it back.
	await page.getByRole('button', WATCHED_CONTROL('Hidden')).click();
	await expect(page.getByRole('button', WATCHED_CONTROL('Included'))).toBeVisible();
	await expect(page.getByText(show)).toHaveCount(0);
	// Two more taps take it round (Included, Only, Hidden) and back to where it was.
	await page.getByRole('button', WATCHED_CONTROL('Included')).click();
	await page.getByRole('button', WATCHED_CONTROL('Only')).click();
	await expect(page.getByRole('button', WATCHED_CONTROL('Hidden'))).toBeVisible();

	// The note puts it back, with a badge and its seasons ticked.
	await note.click();
	await expect(page.getByRole('button', CAUGHT_UP_CONTROL('Included'))).toBeVisible();
	await expect(page.getByText(show).first()).toBeVisible();
	await expect(page.locator('span:text-is("✓ Caught up")')).toBeVisible();
	await expect(page.getByRole('button', { name: '✓1' })).toBeVisible();
	await expect(page.getByRole('button', { name: '✓2' })).toBeVisible();

	// Only shows nothing but caught-up titles, and says what it is leaving out.
	await page.getByRole('button', CAUGHT_UP_CONTROL('Included')).click();
	await expect(page.getByRole('button', CAUGHT_UP_CONTROL('Only'))).toBeVisible();
	await expect(page.getByText(show).first()).toBeVisible();
	await expect(page.getByText(movie)).toHaveCount(0);
	await expect(page.getByRole('button', { name: '1 not caught up hidden' })).toBeVisible();

	// Back to hidden, then the next season airs: the refreshed data brings it back.
	await page.getByRole('button', CAUGHT_UP_CONTROL('Only')).click();
	await expect(page.getByRole('button', CAUGHT_UP_CONTROL('Hidden'))).toBeVisible();
	await expect(page.getByText(show)).toHaveCount(0);

	await page.goto('/settings?__e2e=1');
	await addAiredSeason(page, show, 3);
	await page.goto('/app');
	await expect(page.getByText(show).first()).toBeVisible();
	await expect(page.getByText(/caught up hidden/)).toHaveCount(0);
	await expect(page.getByRole('button', { name: '✓ Caught up' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'S3' })).toBeVisible();
});

test('undoing it brings the series back to the queue, with its seasons cleared', async ({
	page
}) => {
	const show = `Undo ${Date.now()}`;
	await page.goto('/settings?__e2e=1');
	await seedReturningTvItem(page, show);

	await page.goto('/app');
	await page.getByRole('button', { name: '✓ Caught up' }).click();
	await expect(page.getByText(show)).toHaveCount(0);

	// Show it, then undo: it is an ordinary queue title again, nothing ticked.
	await page.getByRole('button', CAUGHT_UP_CONTROL('Hidden')).click();
	await page.getByRole('button', { name: 'Not caught up' }).click();
	await expect(page.getByRole('button', { name: '✓ Caught up' })).toBeVisible();
	await expect(page.getByText(show).first()).toBeVisible();
	await expect(page.getByRole('button', { name: 'S1' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'S2' })).toBeVisible();
});

// A shared list has its own filter pipeline and its own writes (one list-wide
// state per title, #342), so it gets a run of its own: marking the series on
// the list catches it up there and, through the mirror, in your queue.
test('a shared list catches a series up for everyone, and says what it is hiding', async ({
	page
}: {
	page: Page;
}) => {
	test.setTimeout(120_000);
	const stamp = Date.now();
	const list = `E2E Caught Up ${stamp}`;
	const show = `Shared Returning ${stamp}`;
	await signUp(page, uniqueEmail());
	await seedReturningTvItem(page, show, list);

	await page.goto('/lists');
	await page.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	// Share lives in the list's Info panel (#350).
	await page.getByRole('button', { name: 'Info', exact: true }).click();
	await page.getByRole('button', { name: 'Share', exact: true }).click();
	await page.getByRole('button', { name: 'Share it' }).click();
	const shared = page.locator('section', {
		has: page.getByRole('heading', { name: 'Shared Lists' })
	});
	await shared.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();

	await expect(shared.getByText(show).first()).toBeVisible();
	await shared.getByRole('button', { name: '✓ Caught up' }).click();

	await expect(shared.getByText(show)).toHaveCount(0);
	await expect(shared.getByRole('button', { name: '1 caught up hidden' })).toBeVisible();

	await shared.getByRole('button', { name: '1 caught up hidden' }).click();
	await expect(shared.getByText(show).first()).toBeVisible();
	await expect(shared.locator('span:text-is("✓ Caught up")')).toBeVisible();

	// The same title in your own queue is caught up too: hidden, and counted.
	await page.goto('/app');
	await expect(page.getByRole('button', { name: '1 caught up hidden' })).toBeVisible({
		timeout: 30_000
	});
	await expect(page.getByText(show)).toHaveCount(0);
});
