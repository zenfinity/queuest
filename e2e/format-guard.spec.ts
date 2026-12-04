import { test, expect } from '@playwright/test';
import { uniqueEmail, signUp, seedItem } from './helpers';

// #336: an older build re-parsing and re-pushing a shared list strips any
// field it doesn't know. The server can't read the blob, so it enforces the
// writer's declared format. The unit test uses a fake database; this one
// sends real requests at the real SQL (local D1), because the two
// preconditions live in one ON CONFLICT … WHERE clause and a fake can only
// restate it.

test('a writer below the list’s format is refused with 426 and nothing is overwritten', async ({
	page
}) => {
	const list = `E2E Format ${Date.now()}`;
	await signUp(page, uniqueEmail());
	await seedItem(page, 'Format Title', list);

	// Promote to a shared list through the UI, so there's a real collection.
	await page.goto('/lists');
	await page.getByRole('button', { name: `Toggle ${list}`, exact: true }).click();
	// Share lives in the list's Info panel (#350).
	await page.getByRole('button', { name: 'Info', exact: true }).click();
	await page.getByRole('button', { name: 'Share', exact: true }).click();
	await page.getByRole('button', { name: 'Share it' }).click();
	// Promotion is async: wait for the shared list itself to appear.
	const shared = page.locator('section', {
		has: page.getByRole('heading', { name: 'Shared Lists' })
	});
	await expect(shared.getByRole('button', { name: `Toggle ${list}`, exact: true })).toBeVisible();

	const listing = await page.request.get('/api/collections');
	const { collections } = (await listing.json()) as { collections: { id: string }[] };
	const url = `/api/collections/${collections[0].id}/blob`;

	const read = await page.request.get(url);
	const version = Number(read.headers()['x-sync-version']);
	const body = Buffer.alloc(64, 7);

	// The app wrote the list at its own format when it was promoted. A newer
	// build than this one writes next and raises the list past it.
	const newer = await page.request.put(`${url}?version=${version}`, {
		data: body,
		headers: { 'X-Collection-Format': '99', 'Content-Type': 'application/octet-stream' }
	});
	expect(newer.status()).toBe(200);

	// A build that doesn't send the header (every build before this guard) is
	// format 1, and is refused — with 426, which it won't retry like a 409.
	const older = await page.request.put(`${url}?version=${version + 1}`, {
		data: Buffer.alloc(64, 9),
		headers: { 'Content-Type': 'application/octet-stream' }
	});
	expect(older.status()).toBe(426);
	expect(older.headers()['x-collection-min-format']).toBe('99');

	// Reading still works for everyone, and shows the newer build's write.
	const after = await page.request.get(url);
	expect(after.status()).toBe(200);
	expect(Number(after.headers()['x-sync-version'])).toBe(version + 1);
	expect(Buffer.from(await after.body()).equals(body)).toBe(true);

	// A same-format writer with a stale version is still an ordinary conflict.
	const stale = await page.request.put(`${url}?version=${version}`, {
		data: body,
		headers: { 'X-Collection-Format': '99', 'Content-Type': 'application/octet-stream' }
	});
	expect(stale.status()).toBe(409);
});
