import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
	releaseChip,
	remainingRuntime,
	episodeProgress,
	stepEpisode,
	totalRemainingRuntime,
	cancelCandidates,
	formatMonthsEquivalent,
	loadBudgetPrefs,
	saveBudgetPrefs
} from './progress';
import type { ReleaseInfo } from './types';
import { makeItem } from './test-fixtures';

// releaseChip/cancelCandidates read `Date.now()`/`new Date()` internally to decide
// past-vs-future, so pin the clock rather than deriving fixtures from real wall-clock
// time — makes every date-dependent assertion below exact instead of toContain/relative.
const NOW = new Date('2026-06-15T00:00:00.000Z');
beforeEach(() => vi.setSystemTime(NOW));
afterEach(() => vi.useRealTimers());

describe('formatMonthsEquivalent', () => {
	it('returns empty string when there is no budget to divide by', () => {
		expect(formatMonthsEquivalent(600, 0)).toBe('');
		expect(formatMonthsEquivalent(600, -5)).toBe('');
	});

	it('formats a whole number of months without a decimal', () => {
		// 40 budget hours/month, 4800 minutes = 80 hours = 2 months
		expect(formatMonthsEquivalent(4800, 40)).toBe('2 months');
	});

	it('formats a fractional month to one decimal place', () => {
		// 40 budget hours/month, 3600 minutes = 60 hours = 1.5 months
		expect(formatMonthsEquivalent(3600, 40)).toBe('1.5 months');
	});

	it('uses singular "month" for exactly 1', () => {
		expect(formatMonthsEquivalent(2400, 40)).toBe('1 month');
	});

	it('floors very small amounts to "<0.1 months" instead of "0 months"', () => {
		expect(formatMonthsEquivalent(30, 40)).toBe('<0.1 months');
	});
});

describe('remainingRuntime', () => {
	it('returns full runtime for a movie', () => {
		expect(remainingRuntime(makeItem({ media_type: 'movie', runtime_minutes: 100 }))).toBe(100);
	});

	it('falls back to the default runtime when a movie has no runtime_minutes', () => {
		expect(remainingRuntime(makeItem({ media_type: 'movie', runtime_minutes: null }))).toBe(90);
	});

	it('falls back to the TV default when a show has no season data and no runtime_minutes', () => {
		expect(
			remainingRuntime(makeItem({ media_type: 'tv', runtime_minutes: null, seasons: [] }))
		).toBe(45);
	});

	it('subtracts fully-watched seasons for a TV show', () => {
		const item = makeItem({
			media_type: 'tv',
			runtime_minutes: null,
			seasons: [
				{ season_number: 1, episode_count: 10, name: 'S1', runtime_minutes: 300 },
				{ season_number: 2, episode_count: 10, name: 'S2', runtime_minutes: 300 }
			],
			watched_seasons: [1]
		});
		expect(remainingRuntime(item)).toBe(300);
	});

	it('returns 0 when every season is watched', () => {
		const item = makeItem({
			media_type: 'tv',
			runtime_minutes: null,
			seasons: [{ season_number: 1, episode_count: 10, name: 'S1', runtime_minutes: 300 }],
			watched_seasons: [1]
		});
		expect(remainingRuntime(item)).toBe(0);
	});
});

describe('episode progress (#134)', () => {
	const seasons = [
		{ season_number: 1, episode_count: 10, name: 'S1', runtime_minutes: 500 },
		{ season_number: 2, episode_count: 8, name: 'S2', runtime_minutes: 400 }
	];
	const show = (over: Partial<Parameters<typeof makeItem>[0]> = {}) =>
		makeItem({ media_type: 'tv', runtime_minutes: null, seasons, ...over });

	describe('episodeProgress', () => {
		it('reads a position inside a season that is not ticked', () => {
			expect(episodeProgress(show({ current_season: 1, current_episode: 4 }))).toEqual({
				season: 1,
				episode: 4,
				total: 10
			});
		});

		it('is null with no position, and for a movie', () => {
			expect(episodeProgress(show())).toBeNull();
			expect(
				episodeProgress(makeItem({ media_type: 'movie', current_season: 1, current_episode: 4 }))
			).toBeNull();
		});

		it('is null once that season is ticked, so a position left stale by another device is harmless', () => {
			expect(
				episodeProgress(show({ current_season: 1, current_episode: 4, watched_seasons: [1] }))
			).toBeNull();
		});

		it('is null for a season the show no longer has', () => {
			expect(episodeProgress(show({ current_season: 7, current_episode: 2 }))).toBeNull();
		});

		it('is null at or past the last episode: a finished season is ticked, not "E10 of 10"', () => {
			expect(episodeProgress(show({ current_season: 1, current_episode: 10 }))).toBeNull();
			expect(episodeProgress(show({ current_season: 1, current_episode: 11 }))).toBeNull();
		});

		it('is null for a position that is not a whole number from 1', () => {
			expect(episodeProgress(show({ current_season: 1, current_episode: 0 }))).toBeNull();
			expect(episodeProgress(show({ current_season: 1, current_episode: 2.5 }))).toBeNull();
			expect(episodeProgress(show({ current_season: 1, current_episode: null }))).toBeNull();
		});
	});

	describe('stepEpisode', () => {
		it('+ with no position starts at episode 1, and + again moves one on', () => {
			expect(stepEpisode(show(), 1, 1)).toEqual({ kind: 'progress', season: 1, episode: 1 });
			expect(stepEpisode(show({ current_season: 1, current_episode: 4 }), 1, 1)).toEqual({
				kind: 'progress',
				season: 1,
				episode: 5
			});
		});

		it('+ on the last episode but one finishes the season, which is a tick', () => {
			expect(stepEpisode(show({ current_season: 1, current_episode: 9 }), 1, 1)).toEqual({
				kind: 'complete',
				season: 1
			});
		});

		it('+ finishes a one-episode season straight away', () => {
			const one = [{ season_number: 1, episode_count: 1, name: 'S1', runtime_minutes: 45 }];
			expect(stepEpisode(show({ seasons: one }), 1, 1)).toEqual({ kind: 'complete', season: 1 });
		});

		it('− goes back one episode, and from episode 1 back to no position', () => {
			expect(stepEpisode(show({ current_season: 1, current_episode: 4 }), 1, -1)).toEqual({
				kind: 'progress',
				season: 1,
				episode: 3
			});
			expect(stepEpisode(show({ current_season: 1, current_episode: 1 }), 1, -1)).toEqual({
				kind: 'clear'
			});
		});

		it('− with no position does nothing', () => {
			expect(stepEpisode(show(), 1, -1)).toBeNull();
		});

		it('does nothing for a ticked season, an unknown one, or a movie', () => {
			expect(stepEpisode(show({ watched_seasons: [1] }), 1, 1)).toBeNull();
			expect(stepEpisode(show(), 9, 1)).toBeNull();
			expect(stepEpisode(makeItem({ media_type: 'movie' }), 1, 1)).toBeNull();
		});

		it('stepping a different season moves the one position there', () => {
			expect(stepEpisode(show({ current_season: 1, current_episode: 4 }), 2, 1)).toEqual({
				kind: 'progress',
				season: 2,
				episode: 1
			});
			// And − on a season that holds no position has nothing to take back.
			expect(stepEpisode(show({ current_season: 1, current_episode: 4 }), 2, -1)).toBeNull();
		});
	});

	describe('remainingRuntime', () => {
		it('prorates the season you are partway through', () => {
			// S1 is 500 min over 10 episodes: 4 watched leaves 6 × 50 = 300. S2 is untouched.
			expect(remainingRuntime(show({ current_season: 1, current_episode: 4 }))).toBe(300 + 400);
		});

		it('is unchanged with no position', () => {
			expect(remainingRuntime(show())).toBe(900);
		});

		it('ignores a stale position: the ticked season is simply done', () => {
			expect(
				remainingRuntime(show({ current_season: 1, current_episode: 4, watched_seasons: [1] }))
			).toBe(400);
		});

		it('works in the later season too, with the earlier one ticked', () => {
			// S2 is 400 min over 8 episodes: 3 watched leaves 5 × 50 = 250.
			expect(
				remainingRuntime(show({ current_season: 2, current_episode: 3, watched_seasons: [1] }))
			).toBe(250);
		});

		it('rounds to whole minutes', () => {
			const odd = [{ season_number: 1, episode_count: 3, name: 'S1', runtime_minutes: 100 }];
			// 2 of 3 left: 66.67
			expect(remainingRuntime(show({ seasons: odd, current_season: 1, current_episode: 1 }))).toBe(
				67
			);
		});
	});
});

describe('totalRemainingRuntime', () => {
	it('sums remainingRuntime across mixed movie/TV items', () => {
		const items = [
			makeItem({ media_type: 'movie', runtime_minutes: 100 }),
			makeItem({
				media_type: 'tv',
				runtime_minutes: null,
				seasons: [
					{ season_number: 1, episode_count: 10, name: 'S1', runtime_minutes: 300 },
					{ season_number: 2, episode_count: 10, name: 'S2', runtime_minutes: 250 }
				],
				watched_seasons: [1]
			})
		];
		// 100 (movie) + 250 (only S2 unwatched)
		expect(totalRemainingRuntime(items)).toBe(350);
	});

	it('returns 0 for an empty array', () => {
		expect(totalRemainingRuntime([])).toBe(0);
	});
});

describe('cancelCandidates', () => {
	const provider = { provider_id: 8, provider_name: 'Netflix', logo_path: '/n.png' };

	it('returns nothing when the budget is zero or negative', () => {
		const item = makeItem({ providers: [provider], runtime_minutes: 60 });
		expect(cancelCandidates([item], 0, {})).toEqual([]);
		expect(cancelCandidates([item], -5, {})).toEqual([]);
	});

	it('excludes items with no providers', () => {
		const item = makeItem({ providers: [], runtime_minutes: 60 });
		expect(cancelCandidates([item], 40, {})).toEqual([]);
	});

	it('excludes a provider whose total exceeds the budget', () => {
		const item = makeItem({ providers: [provider], runtime_minutes: 60 * 50 }); // 50h
		expect(cancelCandidates([item], 10, {})).toEqual([]); // 10h budget
	});

	it('includes a provider whose total fits comfortably within budget', () => {
		const item = makeItem({ providers: [provider], runtime_minutes: 60 }); // 1h
		const result = cancelCandidates([item], 40, {});
		expect(result).toHaveLength(1);
		expect(result[0].providerId).toBe(8);
		expect(result[0].totalMins).toBe(60);
	});

	it('excludes a provider dismissed within the last 30 days', () => {
		const item = makeItem({ providers: [provider], runtime_minutes: 60 });
		const yesterday = new Date(Date.now() - 1 * 86400000).toISOString().slice(0, 10);
		expect(cancelCandidates([item], 40, { '8': yesterday })).toEqual([]);
	});

	it('re-includes a provider dismissed more than 30 days ago', () => {
		const item = makeItem({ providers: [provider], runtime_minutes: 60 });
		const longAgo = new Date(Date.now() - 40 * 86400000).toISOString().slice(0, 10);
		expect(cancelCandidates([item], 40, { '8': longAgo })).toHaveLength(1);
	});

	it('treats a malformed dismissed-date as "not dismissed" (fails open, not closed)', () => {
		// new Date('garbage').getTime() is NaN — without the isNaN guard in
		// progress.ts, `(now - NaN) / 86400000 > 30` is false forever, which
		// would exclude the provider permanently instead of just not-yet.
		const item = makeItem({ providers: [provider], runtime_minutes: 60 });
		expect(cancelCandidates([item], 40, { '8': 'not-a-date' })).toHaveLength(1);
	});

	it('sorts multiple candidates by ascending total time', () => {
		const p2 = { provider_id: 9, provider_name: 'Hulu', logo_path: '/h.png' };
		const items = [
			makeItem({ id: 1, providers: [provider], runtime_minutes: 120 }),
			makeItem({ id: 2, providers: [p2], runtime_minutes: 30 })
		];
		const result = cancelCandidates(items, 40, {});
		expect(result.map((c) => c.providerId)).toEqual([9, 8]);
	});

	// #242 — subscribedIds narrows candidates to providers actually marked
	// subscribed, rather than just "has a thin queue under budget."
	describe('subscribedIds', () => {
		it('falls back to queue-only inference when subscribedIds is omitted or empty', () => {
			const item = makeItem({ providers: [provider], runtime_minutes: 60 });
			expect(cancelCandidates([item], 40, {})).toHaveLength(1);
			expect(cancelCandidates([item], 40, {}, new Set())).toHaveLength(1);
		});

		it('excludes a provider with a thin queue that the user never marked subscribed', () => {
			const item = makeItem({ providers: [provider], runtime_minutes: 60 });
			expect(cancelCandidates([item], 40, {}, new Set([999]))).toEqual([]);
		});

		it('includes a provider that is both thin-queued and marked subscribed', () => {
			const item = makeItem({ providers: [provider], runtime_minutes: 60 });
			const result = cancelCandidates([item], 40, {}, new Set([8]));
			expect(result).toHaveLength(1);
			expect(result[0].providerId).toBe(8);
		});
	});
});

describe('releaseChip', () => {
	it('returns null for no release info', () => {
		expect(releaseChip(null)).toBeNull();
		expect(releaseChip(undefined)).toBeNull();
	});

	it('returns null when nothing noteworthy is set', () => {
		expect(releaseChip({} as ReleaseInfo)).toBeNull();
	});

	it('flags a returning series with no confirmed date', () => {
		const r: ReleaseInfo = { status: 'Returning Series', next_season: 4 };
		expect(releaseChip(r)).toBe('S4 returning — no date yet');
	});

	it('shows a future premiere date for an upcoming season', () => {
		const r: ReleaseInfo = {
			next_season: 2,
			next_season_date: '2026-07-15',
			currently_airing: false
		};
		expect(releaseChip(r)).toBe('S2 premieres Jul 15, 2026');
	});

	it('shows "airing now" for a currently-airing season already released', () => {
		const r: ReleaseInfo = {
			next_season: 1,
			next_season_date: '2026-06-10',
			currently_airing: true
		};
		expect(releaseChip(r)).toBe('S1 airing now');
	});

	it('shows a future streaming date for a movie', () => {
		const r: ReleaseInfo = { digital_date: '2026-06-25' };
		expect(releaseChip(r)).toBe('Streaming Jun 25, 2026');
	});

	it('shows the theatrical date alone when there is no streaming estimate', () => {
		const r: ReleaseInfo = { theatrical_date: '2026-07-01' };
		expect(releaseChip(r)).toBe('Theaters Jul 1, 2026');
	});

	it('combines a future theatrical date with a streaming estimate', () => {
		const r: ReleaseInfo = { theatrical_date: '2026-07-01', streaming_estimate: '2026-09-01' };
		expect(releaseChip(r)).toBe('Theaters Jul 1, 2026 · Est. streaming ~Sep 2026');
	});

	it('shows only the streaming estimate once the theatrical date has passed', () => {
		const r: ReleaseInfo = { theatrical_date: '2026-01-01', streaming_estimate: '2026-09-01' };
		expect(releaseChip(r)).toBe('Est. streaming ~Sep 2026');
	});

	it('returns null when the theatrical date and estimate are both in the past', () => {
		// theatrical_date isFuture()-gated out, streaming_estimate has no future
		// check of its own — parts.join(' · ') || null is the guard that catches
		// the resulting empty-parts case instead of returning ''.
		const r: ReleaseInfo = { theatrical_date: '2026-01-01' };
		expect(releaseChip(r)).toBeNull();
	});
});

describe('loadBudgetPrefs / saveBudgetPrefs', () => {
	// An in-memory localStorage, so each test starts empty (jsdom's here has no clear()).
	beforeEach(() => {
		const store = new Map<string, string>();
		vi.stubGlobal('localStorage', {
			getItem: (k: string) => store.get(k) ?? null,
			setItem: (k: string, v: string) => void store.set(k, v),
			removeItem: (k: string) => void store.delete(k)
		});
	});
	afterEach(() => vi.unstubAllGlobals());

	it('falls back to 10 h over 4 weeks when nothing is saved', () => {
		expect(loadBudgetPrefs()).toEqual({ hoursPerWeek: 10, weeksPerMonth: 4 });
	});

	it('reads back what saveBudgetPrefs wrote, and keeps the monthly product in step', () => {
		saveBudgetPrefs(6, 3.5);
		expect(loadBudgetPrefs()).toEqual({ hoursPerWeek: 6, weeksPerMonth: 3.5 });
		expect(JSON.parse(localStorage.getItem('sq:budget')!)).toBe(21);
	});

	it('reads a budget saved as a single monthly figure as that many hours over 4 weeks', () => {
		localStorage.setItem('sq:budget', JSON.stringify(40));
		expect(loadBudgetPrefs()).toEqual({ hoursPerWeek: 10, weeksPerMonth: 4 });
	});

	it('prefers the weekly pair over the monthly figure when both are valid', () => {
		localStorage.setItem('sq:budget', JSON.stringify(40));
		localStorage.setItem('sq:budget:weekly', JSON.stringify(5));
		localStorage.setItem('sq:budget:weeks', JSON.stringify(3));
		expect(loadBudgetPrefs()).toEqual({ hoursPerWeek: 5, weeksPerMonth: 3 });
	});

	it('ignores a half-written or garbled pair and uses the monthly figure, then the default', () => {
		localStorage.setItem('sq:budget:weekly', JSON.stringify(5));
		localStorage.setItem('sq:budget:weeks', 'not json');
		localStorage.setItem('sq:budget', JSON.stringify(28));
		expect(loadBudgetPrefs()).toEqual({ hoursPerWeek: 7, weeksPerMonth: 4 });

		localStorage.removeItem('sq:budget');
		expect(loadBudgetPrefs()).toEqual({ hoursPerWeek: 10, weeksPerMonth: 4 });
	});

	it('rejects zero and negative values', () => {
		localStorage.setItem('sq:budget:weekly', JSON.stringify(0));
		localStorage.setItem('sq:budget:weeks', JSON.stringify(4));
		expect(loadBudgetPrefs()).toEqual({ hoursPerWeek: 10, weeksPerMonth: 4 });
	});
});
