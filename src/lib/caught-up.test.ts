import { describe, it, expect } from 'vitest';
import {
	airedSeasonNumbers,
	canCatchUp,
	hiddenByState,
	stateFilterSummary,
	CAUGHT_UP_LABEL,
	WATCHED_LABEL,
	isFinishedSeries,
	isReturning,
	nextStateMode,
	toggledChange,
	watchButtonLabel,
	watchButtonTitle,
	watchedChange,
	watchState,
	watchStateOf,
	type StateMode,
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
	const modes: StateMode[] = ['hide', 'include', 'only'];
	const states = ['none', 'watched', 'caught-up'] as const;

	it('hides watched titles by the Watched control and caught-up ones by their own', () => {
		expect(hiddenByState('none', { watched: 'hide', caughtUp: 'hide' })).toBeNull();
		expect(hiddenByState('watched', { watched: 'hide', caughtUp: 'hide' })).toBe('watched');
		expect(hiddenByState('watched', { watched: 'include', caughtUp: 'hide' })).toBeNull();
		expect(hiddenByState('caught-up', { watched: 'include', caughtUp: 'hide' })).toBe('caught-up');
		expect(hiddenByState('caught-up', { watched: 'hide', caughtUp: 'include' })).toBeNull();
	});

	it('keeps the two controls apart', () => {
		// Including watched does not bring caught-up titles back, and the reverse.
		expect(hiddenByState('caught-up', { watched: 'include', caughtUp: 'hide' })).toBe('caught-up');
		expect(hiddenByState('watched', { watched: 'hide', caughtUp: 'include' })).toBe('watched');
	});

	it('shows only caught-up titles in Caught up Only mode, whatever Watched says', () => {
		for (const watched of ['hide', 'include'] as const) {
			expect(hiddenByState('caught-up', { watched, caughtUp: 'only' })).toBeNull();
			expect(hiddenByState('none', { watched, caughtUp: 'only' })).toBe('caught-up');
			expect(hiddenByState('watched', { watched, caughtUp: 'only' })).toBe('caught-up');
		}
	});

	it('shows only watched titles in Watched Only mode, whatever Caught up says', () => {
		for (const caughtUp of ['hide', 'include'] as const) {
			expect(hiddenByState('watched', { watched: 'only', caughtUp })).toBeNull();
			expect(hiddenByState('none', { watched: 'only', caughtUp })).toBe('watched');
			expect(hiddenByState('caught-up', { watched: 'only', caughtUp })).toBe('watched');
		}
	});

	it('shows watched and caught-up titles together when both are on Only', () => {
		const both = { watched: 'only', caughtUp: 'only' } as const;
		expect(hiddenByState('watched', both)).toBeNull();
		expect(hiddenByState('caught-up', both)).toBeNull();
		// What is left out is counted under Watched.
		expect(hiddenByState('none', both)).toBe('watched');
	});

	it('always shows a title with something left to watch, unless an Only mode is on', () => {
		for (const watched of ['hide', 'include'] as const)
			for (const caughtUp of ['hide', 'include'] as const)
				expect(hiddenByState('none', { watched, caughtUp })).toBeNull();
	});

	it('only ever names one cause', () => {
		for (const watched of modes)
			for (const caughtUp of modes)
				for (const state of states) {
					const by = hiddenByState(state, { watched, caughtUp });
					expect([null, 'watched', 'caught-up']).toContain(by);
				}
	});
});

describe('stateFilterSummary', () => {
	it('is empty when both controls are on Hide', () => {
		expect(stateFilterSummary({ watched: 'hide', caughtUp: 'hide' })).toBe('');
	});

	it('says what each control is letting in', () => {
		expect(stateFilterSummary({ watched: 'include', caughtUp: 'hide' })).toBe(' · showing watched');
		expect(stateFilterSummary({ watched: 'only', caughtUp: 'hide' })).toBe(' · only watched');
		expect(stateFilterSummary({ watched: 'hide', caughtUp: 'include' })).toBe(
			' · showing caught up'
		);
		expect(stateFilterSummary({ watched: 'hide', caughtUp: 'only' })).toBe(' · only caught up');
		expect(stateFilterSummary({ watched: 'include', caughtUp: 'only' })).toBe(
			' · showing watched · only caught up'
		);
	});
});

describe('the dock labels', () => {
	it('words each mode of the two controls the same way', () => {
		expect(CAUGHT_UP_LABEL).toEqual({
			hide: 'Caught up',
			include: '✓ Caught up',
			only: 'Only caught up'
		});
		expect(WATCHED_LABEL).toEqual({ hide: 'Watched', include: '✓ Watched', only: 'Only watched' });
	});
});

describe('nextStateMode', () => {
	it('cycles hide → include → only → hide', () => {
		expect(nextStateMode('hide')).toBe('include');
		expect(nextStateMode('include')).toBe('only');
		expect(nextStateMode('only')).toBe('hide');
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
