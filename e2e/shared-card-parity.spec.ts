import { test, expect, type Page } from '@playwright/test';
import { uniqueEmail, signUp, seedItem } from './helpers';

// #334: a shared list's cards were a forked copy of the queue's and had drifted.
// Opening the detail panel needed a click on the poster (grid) or the title
// (list), the 🚫 was only an icon, and nothing a unit test can see ties the two
// together — both type-checked the whole time. These check the behaviors the
// queue's cards have, on a shared list, in both views.

async function openSharedList(page: Page, list: string) {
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
	return shared;
}

for (const view of ['grid', 'list'] as const) {
	test(`${view}: a click anywhere on a shared card opens the detail, and 🚫 offers the library check`, async ({
		page
	}) => {
		const list = `E2E Parity ${view} ${Date.now()}`;
		await signUp(page, uniqueEmail());
		await seedItem(page, 'Parity Title', list);
		await page.evaluate((v) => localStorage.setItem('sq:view', v), view);

		const shared = await openSharedList(page, list);
		await expect(shared.getByText('Parity Title').first()).toBeVisible();

		// 🚫 is a button that opens the Kanopy/Hoopla popup, as in the queue, and
		// doesn't also open the detail panel.
		await shared.getByTitle('Not on streaming services').click();
		await expect(page.getByText('Check your library')).toBeVisible();
		await expect(page.getByRole('button', { name: '☆ Rank' })).not.toBeVisible();

		// A click on the card's own text — not the poster, not a button — opens it.
		await shared
			.getByText('Parity Title')
			.first()
			.click({ position: { x: 4, y: 4 } });
		await expect(page.getByRole('button', { name: '☆ Rank' })).toBeVisible();
	});
}

test('the shared-only controls are still there: rank, watch, and the owner remove', async ({
	page
}) => {
	const list = `E2E Shared Extras ${Date.now()}`;
	await signUp(page, uniqueEmail());
	await seedItem(page, 'Extras Title', list);
	const shared = await openSharedList(page, list);

	// ☆ ranks, and leaves the card's other controls alone.
	await shared.getByRole('button', { name: 'Rank Extras Title' }).click();
	await expect(
		shared.getByRole('button', { name: /Remove Extras Title from your ranking/ })
	).toBeVisible();

	// Owner ✕ takes two taps, since it removes the title for everyone.
	const remove = shared.getByRole('button', { name: 'Remove Extras Title from this list' });
	await remove.click();
	await expect(remove).toHaveText('Confirm');
	await remove.click();
	await expect(shared.getByText('Extras Title')).not.toBeVisible();
});

test('dragging a shared card by its handle still commits your ranking', async ({ page }) => {
	const list = `E2E Shared Drag ${Date.now()}`;
	// Tall enough that the drop-zone action bar (fixed to the bottom) isn't
	// under the cards: a drop on one of its tiles runs that tile's action instead.
	await page.setViewportSize({ width: 1280, height: 1500 });
	await signUp(page, uniqueEmail());
	await seedItem(page, 'Drag One', list);
	await seedItem(page, 'Drag Two', list);
	const shared = await openSharedList(page, list);
	await expect(shared.getByText('Drag One').first()).toBeVisible();
	await expect(shared.getByText('Drag Two').first()).toBeVisible();

	// The list chips load a moment after the cards and make them taller; measure
	// the handles only once the layout has settled, or the mouse goes down in the
	// wrong place.
	await expect(shared.locator('span.rounded-full').first()).toBeVisible();

	// Pick the first card up by its handle and drop it past the second.
	const first = shared.getByRole('button', { name: /Drag to reorder/ }).first();
	const last = shared.getByRole('button', { name: /Drag to reorder/ }).last();
	// Mouse coordinates are viewport coordinates: the handles must be on screen.
	await first.scrollIntoViewIfNeeded();
	await last.scrollIntoViewIfNeeded();
	const from = (await first.boundingBox())!;
	const to = (await last.boundingBox())!;
	await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
	await page.mouse.down();
	await page.mouse.move(from.x + from.width / 2 + 5, from.y + 10, { steps: 4 });
	await page.mouse.move(to.x + to.width / 2, to.y - 120, { steps: 12 });
	await page.mouse.up();

	// The drop became my ballot: both titles are now ranked. Wait for that to land
	// (the header counts them) before opening the panel that lists the ballot.
	await expect(shared.getByText('2 ranked')).toBeVisible();
	await shared.getByRole('button', { name: /Rankings/ }).click();
	await expect(shared.getByText('Your ballot')).toBeVisible();
	await expect(shared.getByRole('button', { name: /Drag to reorder Drag/ })).toHaveCount(4);
});
