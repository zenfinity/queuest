import { test, expect } from '@playwright/test';

// The landing page is the first thing a visitor sees, and until now nothing tested it
// (#392, #393). These are smoke checks, not copy checks: the features grid stays even,
// "Start a queue" gets a first-time visitor into onboarding, and the budget step asks
// in the same unit onboarding does, so the two can't drift apart again.

test('the features grid has eight cards, so its two columns stay even', async ({ page }) => {
	await page.goto('/');
	await expect(page.locator('#features h3')).toHaveCount(8);
	// The two a visitor had no way to learn of before (#392): sharing, and import.
	await expect(page.getByRole('heading', { name: 'Watch together' })).toBeVisible();
	await expect(
		page.getByRole('heading', { name: 'Bring your list, take it anywhere' })
	).toBeVisible();
});

test('"Start a queue" takes a first-time visitor into onboarding', async ({ page }) => {
	await page.goto('/');
	await page.getByRole('button', { name: 'Start a queue' }).click();
	await expect(page).toHaveURL(/\/add\?onboarding=1/);
});

test('the budget step asks for hours a week, the unit onboarding asks in (#393)', async ({
	page
}) => {
	await page.goto('/');
	const step = page
		.locator('#how')
		.getByRole('heading', { name: 'Set your watch budget' })
		.locator('..');
	await expect(step).toContainText('hours a week');
	await expect(step).not.toContainText('a month');

	await page.getByRole('button', { name: 'Start a queue' }).click();
	await expect(page.getByText('hrs/week')).toBeVisible();
});
