import { test, expect } from '@playwright/test';

// #258: nothing ever mentioned backups after signup. The Export section now says
// when this device last downloaded one, and what happens if you lose access. This
// drives the real download, since "the line updates after a successful export" is
// exactly the kind of wiring a unit test of the formatter can't see.

test('Settings shows the last backup, and it updates after a real export', async ({ page }) => {
	await page.goto('/settings');
	const line = page.getByTestId('last-backup');
	await expect(line).toContainText('Never');

	await page.getByLabel('Export passphrase').fill('backup-test-passphrase');
	const download = page.waitForEvent('download');
	await page.getByRole('button', { name: 'Download' }).click();
	expect((await download).suggestedFilename()).toMatch(/^queuest-\d{4}-\d{2}-\d{2}\.queuest$/);

	await expect(line).toContainText('Today');
	// And it sticks across a reload: it's this device's own record.
	await page.reload();
	await expect(page.getByTestId('last-backup')).toContainText('Today');
});

test('the "what if I lose access" explainer is there and says the hard part plainly', async ({
	page
}) => {
	await page.goto('/settings');
	await page.getByText('What if I lose access?').click();
	await expect(page.getByText('nobody, including us, can recover it')).toBeVisible();
	await expect(page.getByText("Backups don't include shared lists")).toBeVisible();
});
