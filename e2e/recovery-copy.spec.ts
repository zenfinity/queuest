import { test, expect } from '@playwright/test';
import { uniqueEmail, PASSPHRASE } from './helpers';

// #318: the recovery code's Copy control was small gray text that read as
// disabled, gave no sign it had worked, and did nothing at all where the
// clipboard API is unavailable. It has to look like a button and answer.

test('Copy code on the recovery screen is a real button and confirms the copy', async ({
	page,
	context
}) => {
	await context.grantPermissions(['clipboard-read', 'clipboard-write']);
	await page.goto('/settings?__e2e=1');
	await page.getByRole('button', { name: 'Create account' }).click();
	await page.getByLabel('Email').fill(uniqueEmail());
	await page.getByLabel('Passphrase', { exact: true }).fill(PASSPHRASE);
	await page.getByLabel('Confirm passphrase').fill(PASSPHRASE);
	await page.getByRole('button', { name: 'Create account' }).click();

	const copy = page.getByRole('button', { name: 'Copy code' });
	await expect(copy).toBeEnabled();
	// Continue stays locked until the person says they've saved it; Copy never is.
	await expect(page.getByRole('button', { name: 'Continue' })).toBeDisabled();

	await copy.click();
	await expect(page.getByRole('button', { name: 'Copied ✓' })).toBeVisible();

	const code = await page.locator('p.font-mono').innerText();
	expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(code.trim());
});
