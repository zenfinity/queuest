import { describe, it, expect } from 'vitest';
import type { CollectionItem } from './collection-sync';
import { sharedViewId, sharedWatchedAt, sharedAsQueueItem } from './shared-view';

const T1 = '2026-09-01T00:00:00.000Z';
const T2 = '2026-09-02T00:00:00.000Z';

function item(over: Partial<CollectionItem> = {}): CollectionItem {
	return {
		tmdb_id: 42,
		media_type: 'tv',
		title: 'Severance',
		poster_path: null,
		overview: null,
		providers: [],
		runtime_minutes: 50,
		seasons: [
			{ season_number: 1, episode_count: 9, name: 'Season 1', runtime_minutes: 450 },
			{ season_number: 2, episode_count: 10, name: 'Season 2', runtime_minutes: 500 }
		],
		watched_seasons: [],
		added_at: '2026-08-01T00:00:00.000Z',
		watched_at: null,
		updated_at: '2026-08-01T00:00:00.000Z',
		...over
	};
}

describe('sharedViewId', () => {
	it('is negative, so it never collides with a queue row', () => {
		expect(sharedViewId(item())).toBeLessThan(0);
		expect(sharedViewId(item({ tmdb_id: 1, media_type: 'movie' }))).toBeLessThan(0);
	});

	it('is stable, and tells a movie from a show with the same TMDB id', () => {
		const movie = sharedViewId(item({ media_type: 'movie' }));
		const show = sharedViewId(item({ media_type: 'tv' }));
		expect(movie).toBe(sharedViewId(item({ media_type: 'movie' })));
		expect(movie).not.toBe(show);
	});

	it('differs between titles', () => {
		expect(sharedViewId(item({ tmdb_id: 1 }))).not.toBe(sharedViewId(item({ tmdb_id: 2 })));
	});
});

describe('sharedWatchedAt', () => {
	it('is null when the list has no watched state, or has an unwatch', () => {
		expect(sharedWatchedAt(item())).toBeNull();
		expect(sharedWatchedAt(item({ shared_watch: { watched: false, at: T1 } }))).toBeNull();
	});

	it("is the list's stamp when watched", () => {
		expect(sharedWatchedAt(item({ shared_watch: { watched: true, at: T1 } }))).toBe(T1);
	});

	it('derives from the older per-member marks until the list has its own', () => {
		expect(sharedWatchedAt(item({ watch: { a: T1, b: T2 } }))).toBe(T2);
	});
});

describe('sharedAsQueueItem', () => {
	it("reads the list's state, not the row's own", () => {
		const view = sharedAsQueueItem(
			item({
				watched_at: '2020-01-01T00:00:00.000Z', // a queue row's own mark, copied in
				watched_seasons: [1], // ditto
				current_season: 2, // ditto
				current_episode: 9,
				shared_watch: { watched: true, at: T2 },
				shared_seasons: { seasons: [2], at: T1 },
				shared_episode: { season: 1, episode: 3, at: T1 }
			})
		);

		expect(view.watched_at).toBe(T2);
		expect(view.watched_seasons).toEqual([2]);
		expect(view.current_season).toBe(1);
		expect(view.current_episode).toBe(3);
	});

	it('has no place when the list has none, whatever the copied row said', () => {
		const view = sharedAsQueueItem(item({ current_season: 2, current_episode: 4 }));

		expect(view.current_season).toBeNull();
		expect(view.current_episode).toBeNull();
		expect(view.current_episode_at).toBeUndefined();
	});

	it("carries the list's stamp for the place, so a copy made from it is dated by the list", () => {
		const view = sharedAsQueueItem(item({ shared_episode: { season: 1, episode: 3, at: T1 } }));
		expect(view.current_episode_at).toBe(T1);

		// A stamped "none" has a stamp too: it is a value, and its date matters.
		const none = sharedAsQueueItem(item({ shared_episode: { at: T2 } }));
		expect(none.current_season).toBeNull();
		expect(none.current_episode_at).toBe(T2);
	});

	it('uses the synthetic id unless the caller names one', () => {
		expect(sharedAsQueueItem(item()).id).toBe(sharedViewId(item()));
		expect(sharedAsQueueItem(item(), { id: -1 }).id).toBe(-1);
	});

	it('leaves the media-server mark to the caller, since it depends on who is looking', () => {
		expect(sharedAsQueueItem(item()).in_library_at).toBeNull();
		expect(sharedAsQueueItem(item(), { inLibraryAt: T1 }).in_library_at).toBe(T1);
	});

	it('keeps the title details the views read', () => {
		const view = sharedAsQueueItem(item({ title: 'Severance', providers: [] }));
		expect(view.title).toBe('Severance');
		expect(view.seasons).toHaveLength(2);
	});

	it('does not change the item it was given', () => {
		const original = item({ shared_watch: { watched: true, at: T1 } });
		const before = JSON.stringify(original);
		sharedAsQueueItem(original);
		expect(JSON.stringify(original)).toBe(before);
	});
});
