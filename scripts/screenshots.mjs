#!/usr/bin/env node
// Retakes the README screenshots (#390), or says which ones may be out of date.
//
//   npm run screenshots                       retake all six
//   npm run screenshots -- --only grid-view-light,queue-gantt
//   npm run screenshots -- --check            read-only: which images may be stale
//
// It seeds the same six titles and two lists every time (scripts/screenshot-titles.json,
// a snapshot of TMDB data, so a run needs no API key; posters and logos load from
// TMDB's public image CDN, so it does need a connection), drives a real browser through
// the app, and writes docs/screenshots/*.png. The sync image signs up a throwaway
// account in the LOCAL database; nothing here touches production.
//
// Server: it uses whatever answers at SCREENSHOT_URL (default http://localhost:8788,
// where `npm run preview` listens, same as Playwright's e2e), and if nothing does it
// builds and starts one itself and stops it at the end.

import { chromium } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'docs', 'screenshots');
const BASE = process.env.SCREENSHOT_URL ?? 'http://localhost:8788';

// ── What each image is, and which source files it shows ─────────────────────
// `paths` is what `--check` watches: if any commit has touched one of them since
// the image was last committed, the image MAY be stale. (It can say "may": a change
// to a file doesn't always change what the picture shows. Retaking stays a decision.)
const NAV = ['src/routes/+layout.svelte', 'src/lib/components/AddFab.svelte'];
const DOCK = ['src/lib/components/QueueDock.svelte'];

/** @type {{ name: string, paths: string[], describe: string }[]} */
const SHOTS = [
	{
		name: 'landing-hero',
		describe: 'the landing page’s hero, with the Gantt demo',
		paths: ['src/routes/+page.svelte', 'src/lib/landing.ts']
	},
	{
		name: 'grid-view-light',
		describe: 'the queue as a grid, light mode',
		paths: [
			...NAV,
			...DOCK,
			'src/routes/app/+page.svelte',
			'src/lib/components/QueueGridView.svelte'
		]
	},
	{
		name: 'lists-collections',
		describe: 'the Lists page, one list open, dark mode',
		paths: [
			...NAV,
			...DOCK,
			'src/routes/lists/+page.svelte',
			'src/lib/components/QueueGridView.svelte'
		]
	},
	{
		name: 'queue-gantt',
		describe: 'the Gantt view grouped by provider',
		paths: [
			...NAV,
			...DOCK,
			'src/routes/app/+page.svelte',
			'src/lib/components/QueueGanttView.svelte'
		]
	},
	{
		name: 'queue-gantt-by-list',
		describe: 'the Gantt view grouped by list',
		paths: [
			...NAV,
			...DOCK,
			'src/routes/app/+page.svelte',
			'src/lib/components/QueueGanttView.svelte'
		]
	},
	{
		name: 'sync-settings',
		describe: 'Settings → Sync for a signed-in account',
		paths: ['src/routes/settings/+page.svelte']
	}
];

// ── The data every image is taken from ──────────────────────────────────────
// Two lists, three titles each; a budget of 10 h a week for 4 weeks, which is the
// "40h / mo" the Gantt shows. Severance and House of the Dragon are partly watched, so
// the season chips have something to say.
const TITLES = JSON.parse(readFileSync(join(ROOT, 'scripts', 'screenshot-titles.json'), 'utf8'));
const LISTS = {
	'Movie Night': { color: '#22c55e', titles: ['Poor Things', 'Oppenheimer', 'Dune: Part Two'] },
	'Prestige TV': {
		color: '#3b82f6',
		titles: ['The Last of Us', 'Severance', 'House of the Dragon']
	}
};
const WATCHED_SEASONS = { Severance: [1], 'House of the Dragon': [1, 2] };
// The queue lists the newest first, so titles are added in the reverse of this to read
// left to right, top to bottom, in this order.
const QUEUE_ORDER = [
	'Oppenheimer',
	'Dune: Part Two',
	'Poor Things',
	'Severance',
	'House of the Dragon',
	'The Last of Us'
];

// The services "paid for": three of the four the titles are on, so the Gantt lanes can
// say Keep or Cancel. Peacock is left out on purpose.
const SUBSCRIBED = ['HBO Max', 'Apple TV', 'Hulu'];

const VIEWPORT = { width: 1100, height: 680 };
const SCALE = 2; // 2x: sharp on a retina screen, and GitHub scales it down to fit

// ── --check: which images may be out of date ────────────────────────────────

const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();

function check(names) {
	let stale = 0;
	for (const shot of SHOTS.filter((s) => names.includes(s.name))) {
		const file = `docs/screenshots/${shot.name}.png`;
		const imageCommit = git('log', '-1', '--format=%H', '--', file);
		if (!imageCommit) {
			console.log(`  ?  ${file}: not committed yet`);
			continue;
		}
		// Commits after the image's own that touch a file it shows. Same-commit changes
		// don't count: an image committed together with its change is current.
		const since = git('log', '--format=%h %s', `${imageCommit}..HEAD`, '--', ...shot.paths)
			.split('\n')
			.filter(Boolean);
		const when = git('log', '-1', '--format=%cs', imageCommit);
		if (since.length === 0) {
			console.log(`  ok ${file} (${when})`);
			continue;
		}
		stale++;
		console.log(`  !! ${file} (${when}) may be out of date: ${since.length} commit(s) since`);
		for (const line of since.slice(0, 3)) console.log(`       ${line}`);
		if (since.length > 3) console.log(`       … and ${since.length - 3} more`);
	}
	console.log(
		stale
			? `\n${stale} image(s) may be stale. Look at them, and if they changed: npm run screenshots`
			: '\nNo image has a newer change on the files it shows.'
	);
	// Only ever a warning: it can say "may", not "is", so it never fails a build.
}

// ── The server ──────────────────────────────────────────────────────────────

async function isUp() {
	try {
		return (await fetch(BASE)).ok;
	} catch {
		return false;
	}
}

/** Starts `npm run preview` if nothing is listening; returns a function that stops it. */
async function ensureServer() {
	if (await isUp()) {
		console.log(`Using the server already running at ${BASE}`);
		return () => {};
	}
	if (process.env.SCREENSHOT_URL) {
		throw new Error(`SCREENSHOT_URL is ${BASE}, but nothing is answering there.`);
	}
	console.log('No server running: building, then starting `npm run preview`…');
	execFileSync('npm', ['run', 'build'], { cwd: ROOT, stdio: 'inherit' });
	// A process group of its own, so stopping it also stops wrangler's workers.
	const server = spawn('npm', ['run', 'preview'], { cwd: ROOT, stdio: 'ignore', detached: true });
	const stop = () => {
		try {
			process.kill(-server.pid);
		} catch {
			// already gone
		}
	};
	process.on('exit', stop);
	for (let i = 0; i < 90; i++) {
		if (await isUp()) return stop;
		await new Promise((r) => setTimeout(r, 1000));
	}
	stop();
	throw new Error('The preview server did not come up within 90 seconds.');
}

// ── Driving the app ─────────────────────────────────────────────────────────

/** A fresh browser profile with the demo data in it, as a returning visitor. */
async function newSeededPage(browser, { colorScheme }) {
	const context = await browser.newContext({
		viewport: VIEWPORT,
		deviceScaleFactor: SCALE,
		colorScheme,
		// No parallax, no scroll-reveal fades, no demo auto-rotation: a still picture.
		reducedMotion: 'reduce',
		// The service worker would only get in the way of a fresh profile.
		serviceWorkers: 'block'
	});
	const page = await context.newPage();

	await page.goto(`${BASE}/app?__e2e=1`);
	await page.waitForFunction(() => Boolean(window.__e2e));
	await page.evaluate(
		async ({ titles, order, lists, watched, subscribed }) => {
			const now = new Date().toISOString();
			for (const name of [...order].reverse()) {
				const title = titles.find((t) => t.title === name);
				const list = Object.keys(lists).find((l) => lists[l].titles.includes(name));
				await window.__e2e.addItem({
					...title,
					watched_seasons: watched[name] ?? [],
					queue_tags: { [list]: { at: now } }
				});
			}
			const colors = Object.fromEntries(Object.entries(lists).map(([n, l]) => [n, l.color]));
			localStorage.setItem('sq:queue:colors', JSON.stringify(colors));
			const services = titles
				.flatMap((t) => t.providers)
				.filter(
					(p, i, all) =>
						subscribed.includes(p.provider_name) &&
						all.findIndex((q) => q.provider_id === p.provider_id) === i
				);
			await new Promise((resolve, reject) => {
				const open = indexedDB.open('streamq');
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const tx = open.result.transaction('services', 'readwrite');
					for (const p of services) {
						tx.objectStore('services').put({
							provider_id: p.provider_id,
							provider_name: p.provider_name,
							logo_path: p.logo_path
						});
					}
					tx.oncomplete = () => resolve(undefined);
					tx.onerror = () => reject(tx.error);
				};
			});
			localStorage.setItem('sq:budget:weekly', '10');
			localStorage.setItem('sq:budget:weeks', '4');
			localStorage.setItem('sq:budget', '40');
			// Seen the welcome, so the app (not the landing page) opens.
			localStorage.setItem('sq:welcomed', '1');
		},
		{
			titles: TITLES,
			order: QUEUE_ORDER,
			lists: LISTS,
			watched: WATCHED_SEASONS,
			subscribed: SUBSCRIBED
		}
	);
	return page;
}

async function setTheme(page, scheme) {
	await page.evaluate((s) => localStorage.setItem('sq:theme', s), scheme);
}

/** Closes the first-run nudges that would sit on top of the screen being shown. */
async function settle(page) {
	await page.waitForLoadState('networkidle');
	// Posters come from TMDB's CDN: wait until every image on the page has loaded.
	await page.waitForFunction(
		() => [...document.images].every((i) => i.complete && i.naturalWidth > 0),
		{
			timeout: 20_000
		}
	);
	await page.evaluate(() => document.fonts.ready);
}

/** Screenshots the full width of the page, from `from`'s top to `to`'s bottom. */
async function shootBetween(page, from, to, path, pad = 16) {
	const a = await from.boundingBox();
	const b = await to.boundingBox();
	if (!a || !b) throw new Error('Could not find the two ends of the area to photograph.');
	const y = Math.max(0, a.y - pad);
	// The "+ Add" button is fixed to the window, so in a crop it would float over the
	// middle of the page. The full-window grid image is the one that shows it.
	await page.addStyleTag({ content: '[data-add-fab] { display: none !important; }' });
	await page.screenshot({
		path,
		clip: { x: 0, y, width: VIEWPORT.width, height: b.y + b.height + pad - y }
	});
}

/** The Gantt view without the page around it: the count line down to its caption. */
async function shootGantt(page, path) {
	await shootBetween(
		page,
		page.getByText(/^\d+ titles? · /).first(),
		page.getByText(/^Timeline sorted by/),
		path
	);
}

const take = {
	async 'landing-hero'(browser) {
		// A first-time visitor: no `sq:welcomed`, so the page shows its start button.
		const context = await browser.newContext({
			viewport: { width: 1100, height: 700 },
			deviceScaleFactor: SCALE,
			colorScheme: 'dark',
			reducedMotion: 'reduce',
			serviceWorkers: 'block'
		});
		const page = await context.newPage();
		await page.goto(`${BASE}/?landing`);
		await settle(page);
		await page.locator('#top').screenshot({ path: out('landing-hero') });
		await context.close();
	},

	async 'grid-view-light'(page) {
		await setTheme(page, 'light');
		await page.goto(`${BASE}/app`);
		await page.getByRole('button', { name: 'Card view' }).click();
		await settle(page);
		await page.screenshot({ path: out('grid-view-light') });
	},

	async 'lists-collections'(page) {
		await setTheme(page, 'dark');
		// Tall enough for an open list and the one under it.
		await page.setViewportSize({ width: VIEWPORT.width, height: 860 });
		await page.goto(`${BASE}/lists`);
		await page.getByRole('button', { name: /Movie Night/ }).click();
		await settle(page);
		const top = page.getByRole('heading', { name: 'Lists', exact: true }).first();
		const bottom = page.getByRole('button', { name: /Prestige TV/ });
		await shootBetween(page, top, bottom, out('lists-collections'), 20);
	},

	async 'queue-gantt'(page) {
		await setTheme(page, 'dark');
		await page.goto(`${BASE}/app`);
		await page.getByRole('button', { name: 'Timeline view' }).click();
		await settle(page);
		await shootGantt(page, out('queue-gantt'));
	},

	async 'queue-gantt-by-list'(page) {
		await setTheme(page, 'dark');
		await page.goto(`${BASE}/app`);
		await page.getByRole('button', { name: 'Timeline view' }).click();
		await page.getByRole('button', { name: 'Sort and filter' }).click();
		await page.getByRole('button', { name: 'List', exact: true }).click();
		// Close the menu (it closes on a click outside) so it isn't over the lanes.
		await page.mouse.click(20, VIEWPORT.height - 20);
		await page.getByText('Group lanes by').waitFor({ state: 'hidden' });
		await settle(page);
		await shootGantt(page, out('queue-gantt-by-list'));
	},

	async 'sync-settings'(page) {
		await setTheme(page, 'dark');
		await page.goto(`${BASE}/settings`);
		await page.getByRole('button', { name: 'Create account' }).click();
		const email = `demo-${Math.random().toString(36).slice(2, 7)}@example.com`;
		const passphrase = 'a-long-demo-passphrase-for-screenshots';
		await page.getByLabel('Email').fill(email);
		await page.getByLabel('Passphrase', { exact: true }).fill(passphrase);
		await page.getByLabel('Confirm passphrase').fill(passphrase);
		await page.getByRole('button', { name: 'Create account' }).click();
		await page.getByLabel("I've saved this recovery code somewhere safe.").check();
		await page.getByRole('button', { name: 'Continue' }).click();
		await page.getByRole('button', { name: 'Sign out' }).waitFor();
		await settle(page);
		await page.locator('#sync').screenshot({ path: out('sync-settings') });
	}
};

const out = (name) => join(OUT, `${name}.png`);

// ── Main ────────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const onlyArg =
	args.find((a) => a.startsWith('--only='))?.slice('--only='.length) ??
	(args.includes('--only') ? args[args.indexOf('--only') + 1] : undefined);
const names = onlyArg ? onlyArg.split(',').map((s) => s.trim()) : SHOTS.map((s) => s.name);
const unknown = names.filter((n) => !SHOTS.some((s) => s.name === n));
if (unknown.length) {
	console.error(
		`Unknown image(s): ${unknown.join(', ')}\nKnown: ${SHOTS.map((s) => s.name).join(', ')}`
	);
	process.exit(2);
}

if (args.includes('--check')) {
	console.log('README screenshots, against the files they show:\n');
	check(names);
	process.exit(0);
}

const stopServer = await ensureServer();
const browser = await chromium.launch();
try {
	for (const name of names) {
		const shot = SHOTS.find((s) => s.name === name);
		process.stdout.write(`  ${name}: ${shot.describe}… `);
		if (name === 'landing-hero') {
			await take[name](browser);
		} else {
			// Its own profile each time, so no image depends on what an earlier one did.
			const page = await newSeededPage(browser, { colorScheme: 'dark' });
			await take[name](page);
			await page.context().close();
		}
		console.log('done');
	}
	console.log(
		`\nWrote ${names.length} image(s) to docs/screenshots/. Look at them before committing.`
	);
} finally {
	await browser.close();
	stopServer();
}
