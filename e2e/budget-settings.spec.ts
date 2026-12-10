import { test, expect, type Page } from '@playwright/test';

// The Budget page is gone (#370): its two preferences are sections of Settings, its
// suggestions are the Queue's lanes view, and /budget and /suggest are 301s.

type E2EGlobal = { __e2e: { addItem: (item: Record<string, unknown>) => Promise<unknown> } };

/** One movie streaming on Netflix, so the lanes view has a provider lane. */
async function seedNetflixMovie(page: Page, title: string): Promise<void> {
	await page.waitForFunction(() => Boolean((window as unknown as Partial<E2EGlobal>).__e2e));
	await page.evaluate(async (t: string) => {
		const { __e2e } = window as unknown as E2EGlobal;
		await __e2e.addItem({
			tmdb_id: Math.floor(Math.random() * 1_000_000),
			media_type: 'movie',
			title: t,
			poster_path: null,
			overview: null,
			providers: [{ provider_id: 8, provider_name: 'Netflix', logo_path: '/netflix.jpg' }],
			runtime_minutes: 100,
			seasons: [],
			watched_seasons: []
		});
	}, title);
}

/** The provider ids saved in IndexedDB. The button flips before the write lands, so a test
 *  that navigates right after clicking has to wait for this, not for the button. */
function storedServiceIds(page: Page): Promise<number[]> {
	return page.evaluate(
		() =>
			new Promise<number[]>((resolve, reject) => {
				const open = indexedDB.open('streamq');
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const db = open.result;
					const req = db.transaction('services').objectStore('services').getAllKeys();
					req.onerror = () => reject(req.error);
					req.onsuccess = () => {
						db.close();
						resolve(req.result as number[]);
					};
				};
			})
	);
}

test('/budget and /suggest are redirects, and there is no Budget tab', async ({ page }) => {
	await page.goto('/budget');
	await expect(page).toHaveURL(/\/settings#budget$/);
	await expect(page.getByRole('heading', { name: 'Viewing Budget' })).toBeVisible();

	await page.goto('/suggest');
	await expect(page).toHaveURL(/\/app$/);
	await expect(page.getByRole('link', { name: 'Budget', exact: true })).toHaveCount(0);
});

test('opening Settings does not set a budget; editing it does, and it survives a reload', async ({
	page
}) => {
	await page.goto('/settings');
	await expect(page.getByLabel('Hours per week')).toHaveValue('10');
	// Showing the default is not saving it: the Queue's first-visit budget prompt
	// is keyed on there being no saved budget, and has to survive a look at Settings.
	expect(await page.evaluate(() => localStorage.getItem('sq:budget:weekly'))).toBeNull();

	await page.getByLabel('Hours per week').fill('8');
	await page.getByLabel('Weeks per month').fill('3');
	await expect(page.getByText('24 hrs/month')).toBeVisible();

	await page.reload();
	await expect(page.getByLabel('Hours per week')).toHaveValue('8');
	await expect(page.getByLabel('Weeks per month')).toHaveValue('3');
	await expect(page.getByText('24 hrs/month')).toBeVisible();
});

test('the lanes view says how to get Keep / Start / Cancel, and delivers once a service is set', async ({
	page
}) => {
	const title = `Lanes ${Date.now()}`;
	await page.goto('/app?__e2e=1');
	await seedNetflixMovie(page, title);
	await page.goto('/app');
	await page.getByRole('button', { name: 'Timeline view' }).first().click();

	// No service set yet: no badges, and a pointer to where to set them.
	const note = page.locator('[data-lanes-services-note]');
	await expect(note).toBeVisible();
	await expect(page.getByText('Keep', { exact: true })).toHaveCount(0);

	await note.getByRole('link', { name: 'choose them in Settings' }).click();
	await expect(page).toHaveURL(/\/settings#services$/);
	await expect(page.getByRole('heading', { name: 'Subscribed Services' })).toBeVisible();
	await page.getByRole('button', { name: 'Netflix' }).click();
	await expect(page.getByRole('button', { name: 'Netflix' })).toHaveAttribute(
		'aria-pressed',
		'true'
	);

	await expect.poll(() => storedServiceIds(page)).toEqual([8]);

	// Back on the lanes: the note is gone and Netflix, holding queued runtime, says Keep.
	await page.goto('/app');
	await expect(page.getByText('Keep', { exact: true })).toBeVisible();
	await expect(page.locator('[data-lanes-services-note]')).toHaveCount(0);
});
