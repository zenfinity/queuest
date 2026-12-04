import { describe, it, expect } from 'vitest';
import {
	airedSeasonNumbers,
	canCatchUp,
	hiddenByState,
	isFinishedSeries,
	isReturning,
	nextCaughtUpMode,
	toggledChange,
	watchButtonLabel,
	watchButtonTitle,
	watchedChange,
	watchState,
	watchStateOf,
	type CaughtUpMode,
	type WatchSubject
} from './caught-up';
import { makeItem } from './test-fixtures';
import type { SeasonSummary, WatchlistItem } from './types';

const TODAY = '2026-12-03';

function season(n: number, episodes = 8): SeasonSummary {
	return { season_number: n, episode_count: episodes, name: `Season ${n}`, runtime_minutes: 400 };
}

/** A returning series with three aired seasons and nothing announced. */
function returning(overrides: Partial<WatchlistItem> = {}): WatchlistItem {
	return makeItem({
		media_type: 'tv',
		seasons: [season(1), season(2), season(3)],
		release: { status: 'Returning Series' },
		...overrides
	});
}

describe('airedSeasonNumbers', () => {
	it('is every season with episodes when nothing is announced', () => {
		expect(airedSeasonNumbers(returning(), TODAY)).toEqual([1, 2, 3]);
	});

	it('leaves out a season that has no episodes yet', () => {
		const item = returning({ seasons: [season(1), season(2), season(3, 0)] });
		expect(airedSeasonNumbers(item, TODAY)).toEqual([1, 2]);
	});

	it('stops short of the season that is next to air', () => {
		const item = returning({
			seasons: [season(1), season(2), season(3)],
			release: {
				status: 'Returning Series',
				next_season: 3,
				next_season_date: '2027-02-01'
			}
		});
		expect(airedSeasonNumbers(item, TODAY)).toEqual([1, 2]);
	});

	it('counts the next season once its date has passed, a stale copy catching up', () => {
		const item = returning({
			release: {
				status: 'Returning Series',
				next_season: 3,
				next_season_date: '2026-11-01'
			}
		});
		expect(airedSeasonNumbers(item, TODAY)).toEqual([1, 2, 3]);
	});

	it('counts the next season on the day it airs', () => {
		const item = returning({
			release: { status: 'Returning Series', next_season: 3, next_season_date: TODAY }
		});
		expect(airedSeasonNumbers(item, TODAY)).toEqual([1, 2, 3]);
	});

	it('is empty without season data', () => {
		expect(airedSeasonNumbers(returning({ seasons: undefined }), TODAY)).toEqual([]);
	});
});

describe('isReturning / canCatchUp', () => {
	it('is true for a returning series with seasons', () => {
		expect(isReturning(returning())).toBe(true);
		expect(canCatchUp(returning(), TODAY)).toBe(true);
	});

	it('is false for a movie, a series with no release info, and one that has ended', () => {
		expect(isReturning(makeItem({ release: { status: 'Returning Series' } }))).toBe(false);
		expect(isReturning(returning({ release: null }))).toBe(false);
		expect(isReturning(returning({ release: { status: 'Ended' } }))).toBe(false);
	});

	it('is false for a returning series whose seasons are not known', () => {
		expect(canCatchUp(returning({ seasons: [] }), TODAY)).toBe(false);
	});
});

describe('watchState', () => {
	it('is caught up when every aired season is ticked', () => {
		expect(watchState(returning({ watched_seasons: [1, 2, 3] }), TODAY)).toBe('caught-up');
	});

	it('is none while an aired season is not ticked', () => {
		expect(watchState(returning({ watched_seasons: [1, 2] }), TODAY)).toBe('none');
		expect(watchState(returning(), TODAY)).toBe('none');
	});

	it('is caught up on a season short of the one that is next to air', () => {
		const item = returning({
			watched_seasons: [1, 2],
			release: { status: 'Returning Series', next_season: 3, next_season_date: '2027-02-01' }
		});
		expect(watchState(item, TODAY)).toBe('caught-up');
	});

	it('stops being caught up when a new season airs', () => {
		const ticked = [1, 2, 3];
		const before = returning({
			watched_seasons: ticked,
			release: { status: 'Returning Series', next_season: 4, next_season_date: '2027-02-01' },
			seasons: [season(1), season(2), season(3), season(4, 0)]
		});
		expect(watchState(before, TODAY)).toBe('caught-up');
		const after = { ...before, seasons: [...before.seasons!.slice(0, 3), season(4)] };
		expect(watchState(after, TODAY)).toBe('caught-up'); // aired in the data, but not yet by date
		expect(watchState(after, '2027-02-02')).toBe('none');
	});

	it('is caught up rather than watched when a returning series has both', () => {
		const item = returning({ watched_seasons: [1, 2, 3], watched_at: '2026-06-01T00:00:00Z' });
		expect(watchState(item, TODAY)).toBe('caught-up');
	});

	it('leaves a returning series that was marked watched before as watched', () => {
		const item = returning({ watched_at: '2026-06-01T00:00:00Z', watched_seasons: [] });
		expect(watchState(item, TODAY)).toBe('watched');
	});

	it('is watched or none for a movie and for an ended series', () => {
		expect(watchState(makeItem({ watched_at: '2026-06-01T00:00:00Z' }), TODAY)).toBe('watched');
		expect(watchState(makeItem(), TODAY)).toBe('none');
		const ended = returning({ release: null, watched_seasons: [1, 2, 3] });
		expect(watchState(ended, TODAY)).toBe('none');
		expect(watchState({ ...ended, watched_at: '2026-06-01T00:00:00Z' }, TODAY)).toBe('watched');
	});

	it('reads a shared title from its list-wide values', () => {
		const subject: WatchSubject = returning();
		expect(watchStateOf(subject, false, [1, 2, 3], TODAY)).toBe('caught-up');
		expect(watchStateOf(subject, true, [], TODAY)).toBe('watched');
		expect(watchStateOf(subject, false, [1], TODAY)).toBe('none');
	});
});

describe('isFinishedSeries', () => {
	it('is a series that has ended with every season ticked', () => {
		const ended = returning({ release: null, watched_seasons: [1, 2, 3] });
		expect(isFinishedSeries(ended)).toBe(true);
	});

	it('is not a returning series, a movie, or one with a season left', () => {
		expect(isFinishedSeries(returning({ watched_seasons: [1, 2, 3] }))).toBe(false);
		expect(isFinishedSeries(makeItem())).toBe(false);
		expect(isFinishedSeries(returning({ release: null, watched_seasons: [1, 2] }))).toBe(false);
		expect(isFinishedSeries(returning({ release: null, seasons: [], watched_seasons: [] }))).toBe(
			false
		);
	});
});

describe('watchedChange', () => {
	it('ticks the aired seasons of a returning series and leaves watched_at alone', () => {
		expect(watchedChange(returning(), [], true, TODAY)).toEqual({
			watched: false,
			seasons: [1, 2, 3]
		});
	});

	it('keeps seasons that were ticked, in order, without repeating them', () => {
		expect(watchedChange(returning(), [3, 1], true, TODAY)).toEqual({
			watched: false,
			seasons: [1, 2, 3]
		});
	});

	it('does not tick the season that is next to air', () => {
		const item = returning({
			release: { status: 'Returning Series', next_season: 3, next_season_date: '2027-02-01' }
		});
		expect(watchedChange(item, [], true, TODAY).seasons).toEqual([1, 2]);
	});

	it('sets watched for a movie, an ended series, and a returning series with no seasons', () => {
		expect(watchedChange(makeItem(), [], true, TODAY)).toEqual({ watched: true, seasons: null });
		expect(watchedChange(returning({ release: null }), [], true, TODAY)).toEqual({
			watched: true,
			seasons: null
		});
		expect(watchedChange(returning({ seasons: [] }), [], true, TODAY)).toEqual({
			watched: true,
			seasons: null
		});
	});

	it('undoes caught up by unticking the aired seasons, and clears a leftover watched_at', () => {
		expect(watchedChange(returning(), [1, 2, 3], false, TODAY)).toEqual({
			watched: false,
			seasons: []
		});
	});

	it('keeps a tick on a season that has not aired when undoing', () => {
		const item = returning({
			seasons: [season(1), season(2), season(3, 0)]
		});
		expect(watchedChange(item, [1, 2, 3], false, TODAY).seasons).toEqual([3]);
	});

	it('just clears watched for a watched title', () => {
		expect(watchedChange(makeItem(), [], false, TODAY)).toEqual({ watched: false, seasons: null });
	});
});

describe('toggledChange', () => {
	it('marks a title with something left, and undoes one that is caught up or watched', () => {
		expect(toggledChange(returning(), TODAY)).toEqual({ watched: false, seasons: [1, 2, 3] });
		expect(toggledChange(returning({ watched_seasons: [1, 2, 3] }), TODAY)).toEqual({
			watched: false,
			seasons: []
		});
		expect(toggledChange(makeItem({ watched_at: '2026-06-01T00:00:00Z' }), TODAY)).toEqual({
			watched: false,
			seasons: null
		});
		expect(toggledChange(makeItem(), TODAY)).toEqual({ watched: true, seasons: null });
	});
});

describe('hiddenByState', () => {
	const modes: CaughtUpMode[] = ['hide', 'include', 'only'];
	const states = ['none', 'watched', 'caught-up'] as const;

	it('hides watched by the Watched switch and caught up by its own control', () => {
		expect(hiddenByState('none', { showWatched: false, caughtUp: 'hide' })).toBeNull();
		expect(hiddenByState('watched', { showWatched: false, caughtUp: 'hide' })).toBe('watched');
		expect(hiddenByState('watched', { showWatched: true, caughtUp: 'hide' })).toBeNull();
		expect(hiddenByState('caught-up', { showWatched: true, caughtUp: 'hide' })).toBe('caught-up');
		expect(hiddenByState('caught-up', { showWatched: false, caughtUp: 'include' })).toBeNull();
	});

	it('keeps the two switches apart', () => {
		// Watched on does not bring caught-up titles back, and Include does not bring watched ones.
		expect(hiddenByState('caught-up', { showWatched: true, caughtUp: 'hide' })).toBe('caught-up');
		expect(hiddenByState('watched', { showWatched: false, caughtUp: 'include' })).toBe('watched');
	});

	it('shows only caught-up titles in Only mode, whatever the Watched switch says', () => {
		for (const showWatched of [false, true]) {
			expect(hiddenByState('caught-up', { showWatched, caughtUp: 'only' })).toBeNull();
			expect(hiddenByState('none', { showWatched, caughtUp: 'only' })).toBe('caught-up');
			expect(hiddenByState('watched', { showWatched, caughtUp: 'only' })).toBe('caught-up');
		}
	});

	it('only ever names one cause', () => {
		for (const mode of modes)
			for (const state of states)
				for (const showWatched of [false, true]) {
					const by = hiddenByState(state, { showWatched, caughtUp: mode });
					expect([null, 'watched', 'caught-up']).toContain(by);
				}
	});
});

describe('nextCaughtUpMode', () => {
	it('cycles hide → include → only → hide', () => {
		expect(nextCaughtUpMode('hide')).toBe('include');
		expect(nextCaughtUpMode('include')).toBe('only');
		expect(nextCaughtUpMode('only')).toBe('hide');
	});
});

describe('watch button wording', () => {
	it('offers "Caught up" on a returning series and "Watched" on anything else', () => {
		expect(watchButtonLabel(returning(), 'card', TODAY)).toBe('✓ Caught up');
		expect(watchButtonLabel(returning(), 'detail', TODAY)).toBe('✓ Caught up');
		expect(watchButtonLabel(returning(), 'row', TODAY)).toBe('✓');
		expect(watchButtonLabel(makeItem(), 'card', TODAY)).toBe('✓ Watched');
		expect(watchButtonLabel(returning({ release: null }), 'card', TODAY)).toBe('✓ Watched');
	});

	it('offers the matching undo', () => {
		const caughtUp = returning({ watched_seasons: [1, 2, 3] });
		expect(watchButtonLabel(caughtUp, 'card', TODAY)).toBe('Not caught up');
		expect(watchButtonLabel(caughtUp, 'detail', TODAY)).toBe('↩ Not caught up');
		expect(watchButtonLabel(caughtUp, 'row', TODAY)).toBe('Unwatch');
		const watched = makeItem({ watched_at: '2026-06-01T00:00:00Z' });
		expect(watchButtonLabel(watched, 'card', TODAY)).toBe('Unwatch');
		expect(watchButtonLabel(watched, 'detail', TODAY)).toBe('↩ Unwatch');
	});

	it('says in the tooltip what the button will do', () => {
		expect(watchButtonTitle(returning(), TODAY)).toMatch(/tick every season/);
		expect(watchButtonTitle(returning({ watched_seasons: [1, 2, 3] }), TODAY)).toMatch(/untick/);
		expect(watchButtonTitle(makeItem(), TODAY)).toBe('Mark as watched');
	});
});
