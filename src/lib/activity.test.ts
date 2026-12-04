import { describe, it, expect } from 'vitest';
import { gzip } from './gzip';
import {
	ACTIVITY_MAX_AGE_MS,
	ACTIVITY_MAX_ENTRIES,
	activityId,
	makeEntry,
	mergeActivity,
	parseActivity,
	parseActivityEntry,
	trimActivity,
	type ActivityEntry
} from './activity';

const NOW = Date.parse('2026-12-03T12:00:00.000Z');
const ALICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BOB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function entry(over: Partial<ActivityEntry> = {}): ActivityEntry {
	return {
		id: 'a1',
		at: '2026-12-01T00:00:00.000Z',
		kind: 'added',
		key: 'movie:42',
		title: 'The Princess Bride',
		...over
	};
}

const daysAgo = (n: number) => new Date(NOW - n * 24 * 60 * 60 * 1000).toISOString();

describe('activityId / makeEntry', () => {
	it('is the same for the same action, so a retried write adds nothing the second time', () => {
		const at = '2026-12-03T10:00:00.000Z';
		const a = makeEntry({ kind: 'watched', actor: ALICE, key: 'tv:1', to: { watched: true } }, at);
		const b = makeEntry({ kind: 'watched', actor: ALICE, key: 'tv:1', to: { watched: true } }, at);
		expect(a.id).toBe(b.id);
		expect(mergeActivity([[a], [b]], NOW)).toHaveLength(1);
	});

	it('differs by who did it, what it was done to, and when', () => {
		const at = '2026-12-03T10:00:00.000Z';
		const base = { kind: 'watched' as const, key: 'tv:1', to: { watched: true } };
		const ids = new Set([
			makeEntry({ ...base, actor: ALICE }, at).id,
			makeEntry({ ...base, actor: BOB }, at).id,
			makeEntry({ ...base, actor: ALICE, key: 'tv:2' }, at).id,
			makeEntry({ ...base, actor: ALICE, to: { watched: false } }, at).id,
			makeEntry({ ...base, actor: ALICE }, '2026-12-03T10:00:00.001Z').id
		]);
		expect(ids.size).toBe(5);
	});

	it('is short and safe to store', () => {
		expect(activityId('2026-12-03T10:00:00.000Z', ['x'])).toMatch(/^[a-z0-9]+-[a-z0-9]+$/);
		expect(makeEntry({ kind: 'added' }, '2026-12-03T10:00:00.000Z').id.length).toBeLessThanOrEqual(
			40
		);
	});
});

describe('undoes (#345)', () => {
	it('is part of what an entry is, so an undo is not the change it reverses', () => {
		const at = '2026-12-03T10:00:00.000Z';
		const base = { kind: 'watched' as const, actor: ALICE, key: 'tv:1', to: { watched: false } };
		const undo = makeEntry({ ...base, undoes: 'e1' }, at);
		expect(undo.id).not.toBe(makeEntry(base, at).id);
		// Undoing two different entries at the same instant is two entries.
		expect(makeEntry({ ...base, undoes: 'e2' }, at).id).not.toBe(undo.id);
		// Retrying the same undo is the same entry.
		expect(makeEntry({ ...base, undoes: 'e1' }, at).id).toBe(undo.id);
	});

	it('leaves the id of an entry that is not an undo as it always was', () => {
		expect(
			makeEntry({ kind: 'added', actor: ALICE, key: 'movie:1' }, '2026-12-03T10:00:00.000Z').id
		).toBe(
			activityId('2026-12-03T10:00:00.000Z', [
				'added',
				ALICE,
				'movie:1',
				undefined,
				undefined,
				undefined,
				undefined
			])
		);
	});

	it('survives parsing when it is an id, and is dropped when it is anything else', () => {
		expect(parseActivityEntry(entry({ undoes: 'ab12-xyz' }))?.undoes).toBe('ab12-xyz');
		expect(parseActivityEntry(entry({ undoes: 'has spaces' }))).not.toHaveProperty('undoes');
		expect(parseActivityEntry({ ...entry(), undoes: 42 })).not.toHaveProperty('undoes');
		expect(parseActivityEntry({ ...entry(), undoes: 'x'.repeat(41) })).not.toHaveProperty('undoes');
	});
});

describe('parseActivity', () => {
	it('keeps a well-formed entry as it is', () => {
		const e = entry({
			actor: ALICE,
			kind: 'seasons',
			key: 'tv:7',
			from: { seasons: [1] },
			to: { seasons: [1, 2] },
			list: 'Weekend',
			count: 3
		});
		expect(parseActivityEntry(JSON.parse(JSON.stringify(e)))).toEqual(e);
	});

	it('drops what is not an entry, and what has an unknown kind, id or date', () => {
		expect(parseActivity('nope')).toEqual([]);
		expect(parseActivity(null)).toEqual([]);
		expect(parseActivity({ a: 1 })).toEqual([]);
		expect(
			parseActivity([
				null,
				42,
				[],
				entry({ kind: 'exploded' as never }),
				entry({ id: 'has spaces' }),
				entry({ id: '' }),
				entry({ at: 'not a date' }),
				entry({ id: 'ok' })
			]).map((e) => e.id)
		).toEqual(['ok']);
	});

	it('rebuilds entries from the allowlist: unknown fields, bad values and long text are cut', () => {
		const parsed = parseActivityEntry({
			...entry({ id: 'x1' }),
			evil: '<script>',
			__proto__: { polluted: true },
			actor: 'has spaces',
			key: 'movie:abc',
			title: 'T'.repeat(500),
			list: 'L'.repeat(500),
			from: { watched: 'yes', seasons: [1, -2, 1.5, 'x', 9999, 3], name: 'N'.repeat(500) },
			to: [],
			count: -4
		})!;
		expect(parsed).not.toHaveProperty('evil');
		expect(parsed.actor).toBeUndefined();
		expect(parsed.key).toBeUndefined();
		expect(parsed.title).toHaveLength(200);
		expect(parsed.list).toHaveLength(100);
		expect(parsed.from).toEqual({ seasons: [1, 3], name: 'N'.repeat(100) });
		expect(parsed.to).toBeUndefined();
		expect(parsed.count).toBeUndefined();
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
	});

	it('normalizes the time so entries sort the same on every client', () => {
		expect(parseActivityEntry(entry({ at: '2026-12-01T00:00:00Z' }))!.at).toBe(
			'2026-12-01T00:00:00.000Z'
		);
	});

	it('collapses duplicate ids and bounds how much of a payload it will look at', () => {
		expect(parseActivity([entry({ id: 'd' }), entry({ id: 'd', title: 'other' })])).toHaveLength(1);
		const huge = Array.from({ length: 5000 }, (_, i) => entry({ id: `e${i}` }));
		expect(parseActivity(huge).length).toBeLessThanOrEqual(ACTIVITY_MAX_ENTRIES * 2);
	});
});

describe('trimActivity', () => {
	it('drops entries older than 90 days and keeps the ones inside the window', () => {
		const kept = trimActivity(
			[
				entry({ id: 'old', at: daysAgo(91) }),
				entry({ id: 'edge', at: new Date(NOW - ACTIVITY_MAX_AGE_MS).toISOString() }),
				entry({ id: 'new', at: daysAgo(1) })
			],
			NOW
		);
		expect(kept.map((e) => e.id)).toEqual(['new', 'edge']);
	});

	it('keeps the newest 500', () => {
		const many = Array.from({ length: 700 }, (_, i) =>
			entry({ id: `e${i}`, at: new Date(NOW - i * 60_000).toISOString() })
		);
		const kept = trimActivity(many, NOW);
		expect(kept).toHaveLength(ACTIVITY_MAX_ENTRIES);
		expect(kept[0].id).toBe('e0');
		expect(kept[kept.length - 1].id).toBe('e499');
	});

	it('is newest first, and orders entries with the same time by id, the same every time', () => {
		const at = daysAgo(1);
		const a = trimActivity(
			[entry({ id: 'b', at }), entry({ id: 'a', at }), entry({ id: 'c', at })],
			NOW
		);
		const b = trimActivity(
			[entry({ id: 'c', at }), entry({ id: 'a', at }), entry({ id: 'b', at })],
			NOW
		);
		expect(a.map((e) => e.id)).toEqual(['c', 'b', 'a']);
		expect(b).toEqual(a);
	});
});

describe('mergeActivity', () => {
	it('is the union of the logs, with no duplicates', () => {
		const shared = entry({ id: 'both', at: daysAgo(2) });
		const merged = mergeActivity(
			[
				[shared, entry({ id: 'mine', at: daysAgo(1) })],
				[shared, entry({ id: 'theirs', at: daysAgo(3) })]
			],
			NOW
		);
		expect(merged.map((e) => e.id)).toEqual(['mine', 'both', 'theirs']);
	});

	it('gives the same result whichever side is merged first, and merging twice changes nothing', () => {
		const a = [entry({ id: 'a', at: daysAgo(5) }), entry({ id: 'b', at: daysAgo(4) })];
		const b = [entry({ id: 'c', at: daysAgo(3) }), entry({ id: 'b', at: daysAgo(4) })];
		const ab = mergeActivity([a, b], NOW);
		expect(mergeActivity([b, a], NOW)).toEqual(ab);
		expect(mergeActivity([ab, ab], NOW)).toEqual(ab);
		expect(mergeActivity([ab, a, b], NOW)).toEqual(ab);
	});

	// A trimmed entry mustn't come back because some other client still had it:
	// the trim is a function of the union, so the second merge cuts it again.
	it('does not bring back an entry the cap cut, when another copy still holds it', () => {
		const full = Array.from({ length: ACTIVITY_MAX_ENTRIES }, (_, i) =>
			entry({ id: `n${i}`, at: new Date(NOW - i * 1000).toISOString() })
		);
		const stale = [entry({ id: 'cut', at: new Date(NOW - 1_000_000).toISOString() })];
		const merged = mergeActivity([full, stale], NOW);
		expect(merged).toHaveLength(ACTIVITY_MAX_ENTRIES);
		expect(merged.some((e) => e.id === 'cut')).toBe(false);
		expect(mergeActivity([merged, stale], NOW)).toEqual(merged);
	});

	it('drops what has aged out of the window, even from a copy that still has it', () => {
		const merged = mergeActivity(
			[[entry({ id: 'old', at: daysAgo(100) })], [entry({ id: 'new', at: daysAgo(1) })]],
			NOW
		);
		expect(merged.map((e) => e.id)).toEqual(['new']);
	});
});

// The server refuses a blob over 2 MB (ciphertext, after gzip). A full log has to
// be a small share of that, or a list's titles would have to make room for it.
describe('size', () => {
	it('a full 500-entry log of realistic entries is a small share of the blob limit', async () => {
		const titles = [
			'The Lord of the Rings: The Fellowship of the Ring',
			'Everything Everywhere All at Once',
			'Severance',
			'Ted Lasso',
			'Spider-Man: Into the Spider-Verse'
		];
		const rand = (n: number) =>
			Array.from({ length: n }, () => Math.floor(Math.random() * 36).toString(36)).join('');
		const entries: ActivityEntry[] = Array.from({ length: ACTIVITY_MAX_ENTRIES }, (_, i) => {
			const at = new Date(NOW - i * 3_600_000).toISOString();
			const key = `tv:${Math.floor(Math.random() * 200000)}`;
			const title = titles[i % titles.length];
			const actor = i % 2 ? ALICE : BOB;
			const kind = (['added', 'watched', 'seasons', 'removed'] as const)[i % 4];
			return {
				id: `${Date.parse(at).toString(36)}-${rand(6)}`,
				at,
				kind,
				actor,
				key,
				title,
				...(kind === 'watched' ? { from: { watched: false }, to: { watched: true } } : {}),
				...(kind === 'seasons' ? { from: { seasons: [1, 2] }, to: { seasons: [1, 2, 3] } } : {}),
				...(kind === 'removed' ? { from: { watched: true, seasons: [1, 2, 3, 4] } } : {})
			};
		});
		const bytes = new TextEncoder().encode(JSON.stringify(entries));
		const compressed = await gzip(bytes);
		const limit = 2 * 1024 * 1024;
		// Raw is already modest; compressed it is a few percent of the limit.
		expect(bytes.byteLength).toBeLessThan(0.15 * limit);
		expect(compressed.byteLength).toBeLessThan(0.05 * limit);
	});
});
