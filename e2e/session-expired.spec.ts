import { test, expect } from '@playwright/test';
import { uniqueEmail, signUp } from './helpers';

// #320: the server dropped a signed-in device's session, and the shared lists
// just quietly didn't load — the Lists page looked like "No shared lists yet"
// and the only trace was a sync error buried in Settings. A unit test on the
// 401 handling can't tell whether a person would actually see anything, so
// this kills the session cookie under a signed-in device and looks at the page.

test('an expired sign-in is said out loud, and signing in again fixes it', async ({ browser }) => {
	const context = await browser.newContext();
	const page = await context.newPage();
	await signUp(page, uniqueEmail());

	// The server forgets us; the device still holds its keys.
	await context.clearCookies();
	await page.goto('/lists');

	await expect(
		page.getByRole('alert').filter({ hasText: 'sign-in expired' }).first()
	).toBeVisible();
	// Not the empty state it used to masquerade as.
	await expect(page.getByText('No shared lists yet.')).not.toBeVisible();

	// Settings offers the way back, with no sign-out first.
	await page.getByRole('link', { name: 'Sign in again' }).first().click();
	await page.getByLabel('Passphrase to sign in again').fill('e2e-test-passphrase-not-secret');
	await page.getByRole('button', { name: 'Sign in again' }).click();
	await expect(page.getByLabel('Passphrase to sign in again')).not.toBeVisible();

	await page.goto('/lists');
	await expect(page.getByText('sign-in expired')).not.toBeVisible();
	await expect(page.getByText('No shared lists yet.')).toBeVisible();
});
