import { test, expect, type Page } from '@playwright/test';
import { uniqueEmail, signUp } from './helpers';

// A title's TMDB and IMDb ids sit in the detail panel's IDs section, each with a
// Copy button that puts the bare id on the clipboard, so you can paste it into
// another tool. Nothing a unit test sees covers the button itself, the clipboard
// it writes, or that a shared list's panel has the ids too (a shared item is a
// different object from a queue row, and the ids ride along in the blob).

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });
test.setTimeout(150_000);

const panel = (page: Page) => page.getByRole('dialog');

/** Seeds a movie with the ids we want to see, rather than random ones. */
async function seedWithIds(
	page: Page,
	title: string,
	ids: { tmdb_id: number; imdb_id?: string },
	queueTag?: string
) {
	await page.waitForFunction(() => Boolean((window as unknown as { __e2e?: unknown }).__e2e));
	await page.evaluate(
		async ({ t, i, tag }) => {
			const { __e2e } = window as unknown as {
				__e2e: {
					addItem: (item: Record<string, unknown>) => Promise<unknown>;
					syncNow: () => Promise<void>;
				};
			};
			await __e2e.addItem({
				...i,
				media_type: 'movie',
				title: t,
				poster_path: null,
				overview: null,
				providers: [],
				runtime_minutes: 100,
				seasons: [],
				watched_seasons: [],
				queue_tags: tag ? { [tag]: { at: new Date().toISOString() } } : undefined
			});
			await __e2e.syncNow();
		},
		{ t: title, i: ids, tag: queueTag }
	);
}

async function openQueueDetail(page: Page, title: string) {
	await page.goto('/app');
	await page
		.getByRole('button', { name: `View details for ${title}` })
		.or(page.getByRole('button', { name: title, exact: true }))
		.first()
		.click();
	await expect(panel(page)).toBeVisible();
}

const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

test('the panel shows both ids, and Copy puts the bare id on the clipboard', async ({ page }) => {
	const stamp = Date.now();
	const title = `Ids Movie ${stamp}`;
	await signUp(page, uniqueEmail());
	await seedWithIds(page, title, { tmdb_id: 603, imdb_id: 'tt0133093' });

	await openQueueDetail(page, title);
	const p = panel(page);
	await expect(p.getByText('TMDB movie', { exact: true })).toBeVisible();
	await expect(p.getByText('603', { exact: true })).toBeVisible();
	await expect(p.getByText('tt0133093', { exact: true })).toBeVisible();

	// TMDB: the number alone, no label or URL around it. The button says so, then
	// goes back to Copy.
	const copyTmdb = p.getByRole('button', { name: 'Copy TMDB movie ID 603' });
	await copyTmdb.click();
	await expect(copyTmdb).toHaveText('Copied ✓');
	expect(await clipboard(page)).toBe('603');

	// IMDb: its own button, its own value, and the TMDB button is untouched.
	const copyImdb = p.getByRole('button', { name: 'Copy IMDb ID tt0133093' });
	await copyImdb.click();
	await expect(copyImdb).toHaveText('Copied ✓');
	await expect(copyTmdb).toHaveText('Copy');
	expect(await clipboard(page)).toBe('tt0133093');

	await expect(copyImdb).toHaveText('Copy', { timeout: 5000 });
});

test('a title with no IMDb id shows only its TMDB one', async ({ page }) => {
	const stamp = Date.now();
	const title = `No Imdb ${stamp}`;
	await signUp(page, uniqueEmail());
	await seedWithIds(page, title, { tmdb_id: 4242 });

	await openQueueDetail(page, title);
	const p = panel(page);
	await expect(p.getByRole('button', { name: 'Copy TMDB movie ID 4242' })).toBeVisible();
	await expect(p.getByRole('button', { name: /Copy IMDb ID/ })).toHaveCount(0);
});

test('a shared list’s panel has the same ids to copy', async ({ page }) => {
	const stamp = Date.now();
	const list = `Ids Shared ${stamp}`;
	const title = `Shared Ids ${stamp}`;
	await signUp(page, uniqueEmail());
	await seedWithIds(page, title, { tmdb_id: 8675309, imdb_id: 'tt0000001' }, list);

	await page.goto('/lists');
	await page.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	await page.getByRole('button', { name: 'Info', exact: true }).click();
	await page.getByRole('button', { name: 'Share', exact: true }).click();
	await page.getByRole('button', { name: 'Share it' }).click();
	const shared = page.locator('section', {
		has: page.getByRole('heading', { name: 'Shared Lists' })
	});
	await shared.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	await shared
		.getByText(title)
		.first()
		.click({ position: { x: 4, y: 4 } });

	const p = panel(page);
	await expect(p).toBeVisible();
	await p.getByRole('button', { name: 'Copy TMDB movie ID 8675309' }).click();
	expect(await clipboard(page)).toBe('8675309');
	await p.getByRole('button', { name: 'Copy IMDb ID tt0000001' }).click();
	expect(await clipboard(page)).toBe('tt0000001');
});
