import { test, expect, type Page } from '@playwright/test';
import { uniqueEmail, signUp, seedItem } from './helpers';

// #340: "+ Add" on a list opens /add aimed at it. The big add button names the
// list and takes its color, the default click adds there rather than to the
// queue, and once the title is in you land back on the list. A shared list is
// named by id (?shared=), since its name can match a personal list's.
//
// Search results come from TMDB on the server, which these specs don't have a
// key for, so the page's data request is answered here. The shape is what
// SvelteKit sends for a server load: devalue's flat array, where every value
// (including null and false) is referenced by index and the root is index 0.

const RESULT = {
	id: 424242,
	media_type: 'movie',
	title: 'Arrival',
	poster_path: null,
	overview: 'A linguist is recruited.',
	year: '2016',
	providers: [],
	rentable: false,
	runtime_minutes: 116,
	seasons: [],
	release: null,
	genres: [],
	cast: [],
	director: null,
	director_id: null,
	creator: null,
	imdb_id: null,
	backdrop_path: null
};

function flatten(root: unknown): unknown[] {
	const out: unknown[] = [];
	const add = (v: unknown): number => {
		const at = out.length;
		out.push(null);
		if (Array.isArray(v)) {
			out[at] = v.map(add);
		} else if (v && typeof v === 'object') {
			out[at] = Object.fromEntries(
				Object.entries(v)
					.filter(([, x]) => x !== undefined)
					.map(([k, x]) => [k, add(x)])
			);
		} else {
			out[at] = v;
		}
		return at;
	};
	add(root);
	return out;
}

/** Answers a search (a data request carrying ?q=) with one result. */
async function mockSearch(page: Page): Promise<void> {
	await page.route('**/add/__data.json*', (route) => {
		if (!new URL(route.request().url()).searchParams.get('q')) return route.fallback();
		const data = flatten({
			results: [RESULT],
			query: 'arrival',
			error: null,
			person: null,
			hasMore: false
		});
		return route.fulfill({
			contentType: 'application/json',
			body: JSON.stringify({
				type: 'data',
				nodes: [{ type: 'skip' }, { type: 'data', data, uses: { search_params: ['q'] } }]
			})
		});
	});
}

async function search(page: Page): Promise<void> {
	await page.getByRole('combobox', { name: /search movies/i }).fill('arrival');
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	await expect(page.getByText('Arrival').first()).toBeVisible();
}

// Computed colors, so the assertion is about what's painted, not how it's styled.
const PURPLE = 'rgb(139, 92, 246)'; // #8b5cf6
const BLUE = 'rgb(59, 130, 246)'; // #3b82f6
const WHITE = 'rgb(255, 255, 255)';

test('from a personal list: the button names it and wears its color, and adding returns to it', async ({
	page
}) => {
	const list = `E2E Add ${Date.now()}`;
	await page.goto('/settings?__e2e=1');
	await page.evaluate(
		(l) => localStorage.setItem('sq:queue:colors', JSON.stringify({ [l]: '#8b5cf6' })),
		list
	);
	await seedItem(page, 'Already Here', list);
	await mockSearch(page);

	await page.goto('/lists');
	// "+ Add" is inside the list's pane (#357), so the list is opened first.
	await page.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	await page.getByRole('link', { name: `Add items to ${list}`, exact: true }).click();
	await expect(page).toHaveURL(/\/add\?list=/);
	await search(page);

	// The card's button.
	const cardAdd = page.getByRole('button', { name: `+ Add to ${list}`, exact: true });
	await expect(cardAdd).toBeVisible();
	await expect(cardAdd).toHaveCSS('background-color', PURPLE);
	await expect(cardAdd).toHaveCSS('color', WHITE);

	// The big button in the detail panel's footer, same name and color, not "Queue".
	await page.getByRole('button', { name: 'View details for Arrival' }).click();
	const footerAdd = page.getByRole('button', { name: `+ Add to ${list}`, exact: true }).last();
	await expect(footerAdd).toHaveCSS('background-color', PURPLE);
	await expect(page.getByRole('button', { name: '+ Add to Queue' })).toHaveCount(0);

	// Clicking it adds to the list and then goes back to the list, opened.
	await footerAdd.click();
	await expect(page.getByRole('button', { name: `✓ Added to ${list}` }).first()).toBeVisible();
	await expect(page).toHaveURL(/\/lists\?list=/);
	await expect(page.getByRole('button', { name: `Toggle ${list}`, exact: true })).toHaveAttribute(
		'aria-expanded',
		'true'
	);
	await expect(page.getByText('Arrival').first()).toBeVisible();
	await expect(page.getByText('Already Here').first()).toBeVisible();
});

test('from a shared list: "+ Add" is on the list, the button wears its color, and adding returns to it', async ({
	page
}) => {
	const list = `E2E Shared Add ${Date.now()}`;
	await signUp(page, uniqueEmail());
	await seedItem(page, 'Seed Title', list);
	await mockSearch(page);

	await page.goto('/lists');
	await page.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	// Share lives in the list's Info panel (#350).
	await page.getByRole('button', { name: 'Info', exact: true }).click();
	await page.getByRole('button', { name: 'Share', exact: true }).click();
	await page.getByRole('button', { name: 'Share it' }).click();
	const shared = page.locator('section', {
		has: page.getByRole('heading', { name: 'Shared Lists' })
	});
	await expect(shared.getByRole('button', { name: `Toggle ${list}`, exact: true })).toBeVisible();
	// Closed, its title bar has no "+ Add" (#357); it appears with the pane.
	await expect(shared.getByRole('link', { name: `Add items to ${list}`, exact: true })).toHaveCount(
		0
	);

	// Give the shared list a color of its own (owner-only picker, in its Info panel).
	await shared.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	await shared.getByRole('button', { name: 'Info', exact: true }).click();
	await shared.getByLabel('List color').fill('#3b82f6');

	// Both a personal list and a shared list are called `list` now; the shared
	// one's "+ Add" is the one inside the Shared Lists section.
	await shared.getByRole('link', { name: `Add items to ${list}`, exact: true }).click();
	await expect(page).toHaveURL(/\/add\?shared=/);
	await search(page);

	const cardAdd = page.getByRole('button', { name: `+ Add to ${list}`, exact: true });
	await expect(cardAdd).toBeVisible();
	await expect(cardAdd).toHaveCSS('background-color', BLUE);

	await page.getByRole('button', { name: 'View details for Arrival' }).click();
	const footerAdd = page.getByRole('button', { name: `+ Add to ${list}`, exact: true }).last();
	await expect(footerAdd).toHaveCSS('background-color', BLUE);
	await footerAdd.click();

	await expect(page).toHaveURL(/\/lists\?shared=/);
	// The shared list is open, with the new title in it.
	const sharedAfter = page.locator('section', {
		has: page.getByRole('heading', { name: 'Shared Lists' })
	});
	await expect(
		sharedAfter.getByRole('button', { name: `Toggle ${list}`, exact: true })
	).toHaveAttribute('aria-expanded', 'true');
	await expect(sharedAfter.getByText('Arrival').first()).toBeVisible();
});

test('"+ Add" is in the list\'s pane, not its title bar, and stays when every title is hidden (#357)', async ({
	page
}) => {
	const list = `E2E Pane Add ${Date.now()}`;
	await page.goto('/settings?__e2e=1');
	await seedItem(page, 'Only Title', list);

	await page.goto('/lists');
	const card = page.locator(`[data-list-card="${list}"]`);
	const toggle = card.getByRole('button', { name: `Toggle ${list}`, exact: true });
	const add = card.getByRole('link', { name: `Add items to ${list}`, exact: true });

	// Closed, the title bar is one toggle and nothing else.
	await expect(add).toHaveCount(0);
	await toggle.click();
	await expect(add).toBeVisible();
	const cardBox = (await card.boundingBox())!;
	const toggleBox = (await toggle.boundingBox())!;
	expect(toggleBox.width).toBeGreaterThan(cardBox.width - 4);

	// Reachable by keyboard.
	await add.focus();
	await expect(add).toBeFocused();

	// Watched titles are hidden by default, so this leaves the list showing nothing.
	// That is when adding is most wanted: "+ Add" is still there, and "Select" is not.
	await card.getByRole('button', { name: '✓ Watched' }).first().click();
	await expect(card.getByText('Only Title')).toHaveCount(0);
	await expect(add).toBeVisible();
	await expect(card.getByRole('button', { name: 'Select', exact: true })).toHaveCount(0);
});

test('an add to somewhere else stays on /add', async ({ page }) => {
	const list = `E2E Stay ${Date.now()}`;
	await page.goto('/settings?__e2e=1');
	await seedItem(page, 'Already Here', list);
	// A second list, so the ▾ menu has something to offer.
	await seedItem(page, 'Elsewhere', `E2E Other ${Date.now()}`);
	await mockSearch(page);

	await page.goto(`/add?list=${encodeURIComponent(list)}`);
	await search(page);

	// Pick the queue from the ▾ menu instead of the list the page was opened for.
	await page.getByRole('button', { name: 'Add to a specific list' }).first().click();
	await page.getByRole('button', { name: 'Queue', exact: true }).click();
	await expect(page.getByRole('button', { name: '✓ Added to Queue' }).first()).toBeVisible();
	await page.waitForTimeout(1500);
	await expect(page).toHaveURL(/\/add\?/);
});

for (const path of ['/add', '/add?onboarding=1']) {
	test(`${path} with no list is unchanged: Add to Queue, orange, and no redirect`, async ({
		page
	}) => {
		await mockSearch(page);
		await page.goto(path);
		await search(page);

		const cardAdd = page.getByRole('button', { name: '+ Add to Queue', exact: true });
		// Tailwind computes its orange as oklch(), so this is checked by class: it's
		// the default fill, with no list color painted over it.
		await expect(cardAdd).toHaveClass(/bg-orange-500/);
		await expect(cardAdd).not.toHaveAttribute('style', /background/);

		await page.getByRole('button', { name: 'View details for Arrival' }).click();
		const footerAdd = page.getByRole('button', { name: '+ Add to Queue', exact: true }).last();
		await expect(footerAdd).toHaveClass(/bg-orange-500/);
		await footerAdd.click();
		await expect(page.getByRole('button', { name: '✓ Added to Queue' }).first()).toBeVisible();

		await page.waitForTimeout(1500);
		await expect(page).toHaveURL(/\/add/);
	});
}

test('a shared list you cannot see falls back to the queue and says so', async ({ page }) => {
	await mockSearch(page);
	await page.goto('/add?shared=not-a-real-list');
	await expect(page.getByText("That shared list isn't available")).toBeVisible();
	await search(page);
	await expect(page.getByRole('button', { name: '+ Add to Queue', exact: true })).toBeVisible();
});
