import { test, expect } from '@playwright/test';
import { uniqueEmail, signUp, seedItem } from './helpers';

// #338: the drag handle says whose card it is — your own member color on the
// queue and personal lists — as a colored ⠿ plus a 1px edge, in a palette that is
// brighter than the list colors (600 shades on light, 400 on dark). With sync off
// there's no account to color by, so it stays the plain gray handle. The look is
// a screenshot matter; what this pins down is that the color is really there,
// really the member palette for the active theme, and really absent without sync.

const LIGHT = ['dc2626', 'ea580c', 'ca8a04', '16a34a', '0891b2', '2563eb', '7c3aed', 'db2777'];
const DARK = ['f87171', 'fb923c', 'facc15', '4ade80', '22d3ee', '60a5fa', 'a78bfa', 'f472b6'];
const rgb = (hex: string) =>
	`rgb(${[0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;

test('without sync the handle stays plain gray, with no edge', async ({ page }) => {
	await page.goto('/settings?__e2e=1');
	await seedItem(page, 'Plain Handle');
	await page.goto('/app');
	const handle = page.getByRole('button', { name: /Drag to reorder Plain Handle/ });
	await expect(handle).toBeVisible();
	await expect(handle).toHaveCSS('border-top-width', '0px');
});

for (const [theme, palette] of [
	['light', LIGHT],
	['dark', DARK]
] as const) {
	test(`signed in, the handle is your member color from the ${theme} palette`, async ({ page }) => {
		await page.addInitScript((t) => localStorage.setItem('sq:theme', t), theme);
		await signUp(page, uniqueEmail());
		await seedItem(page, 'Colored Handle');
		await page.goto('/app');
		const handle = page.getByRole('button', { name: /Drag to reorder Colored Handle/ });

		// The account id arrives a moment after load, so wait for the edge to appear.
		await expect(handle).toHaveCSS('border-top-width', '1px');
		const color = await handle.evaluate((el) => getComputedStyle(el).color);
		expect(palette.map(rgb)).toContain(color);
		// The line is the same color as the glyph.
		await expect(handle).toHaveCSS('border-top-color', color);
	});
}
