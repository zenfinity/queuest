import { test, expect } from '@playwright/test';
import { uniqueEmail, signUp } from './helpers';

// #333: queue cards show which lists a title is also in; cards inside a list
// showed none, so you couldn't tell what else a title belonged to without
// opening it. The chip rule is unit-tested; this checks the chips are actually
// on the cards of both kinds of list, and leave out the list you're looking at.

test('list cards show the other lists a title is in, personal and shared', async ({ page }) => {
	const a = `E2E Chips A ${Date.now()}`;
	const b = `E2E Chips B ${Date.now()}`;
	await signUp(page, uniqueEmail());
	await page.waitForFunction(() => Boolean((window as unknown as { __e2e?: unknown }).__e2e));
	await page.evaluate(
		async ({ a, b }) => {
			const { __e2e } = window as unknown as {
				__e2e: { addItem: (i: unknown) => Promise<unknown>; syncNow: () => Promise<void> };
			};
			const at = new Date().toISOString();
			await __e2e.addItem({
				tmdb_id: 777001,
				media_type: 'movie',
				title: 'Chip Title',
				poster_path: null,
				overview: null,
				providers: [],
				runtime_minutes: 100,
				seasons: [],
				watched_seasons: [],
				queue_tags: { [a]: { at }, [b]: { at } }
			});
			await __e2e.syncNow();
		},
		{ a, b }
	);

	// Personal list A: the card shows list B, and not A (the list it's in).
	await page.goto('/lists');
	await page.getByRole('button', { name: `Toggle ${a}`, exact: true }).click();
	const chips = page.locator('span.rounded-full');
	await expect(chips.filter({ hasText: b })).toHaveCount(1);
	await expect(chips.filter({ hasText: a })).toHaveCount(0);

	// Share A. On the shared card the title's personal lists show — both, since
	// the shared list is a different thing from your own list of the same name.
	// Share lives in the list's Info panel (#350).
	await page.getByRole('button', { name: 'Info', exact: true }).click();
	await page.getByRole('button', { name: 'Share', exact: true }).click();
	await page.getByRole('button', { name: 'Share it' }).click();
	const shared = page.locator('section', {
		has: page.getByRole('heading', { name: 'Shared Lists' })
	});
	await shared.getByRole('button', { name: `Toggle ${a}`, exact: true }).click();
	await expect(shared.locator('span.rounded-full').filter({ hasText: a })).toHaveCount(1);
	await expect(shared.locator('span.rounded-full').filter({ hasText: b })).toHaveCount(1);
});
