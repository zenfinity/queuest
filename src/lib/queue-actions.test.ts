import { describe, it, expect, vi, beforeEach } from 'vitest';
import { hasActiveTag, type WatchlistItem } from './types';
import { makeItem } from './test-fixtures';

const mirrorWatchedEverywhere = vi.fn();
vi.mock('./watched-mirror', () => ({
	mirrorWatchedEverywhere: (...args: unknown[]) => mirrorWatchedEverywhere(...args)
}));

const recordActivity = vi.fn();
vi.mock('./activity-log', () => ({
	recordActivity: (...args: unknown[]) => recordActivity(...args)
}));

const getAll = vi.fn();
const addItem = vi.fn();
const setWatched = vi.fn();
const removeItem = vi.fn();
const updateShowProgress = vi.fn();
const setEpisodeProgress = vi.fn();
const setQueueTag = vi.fn();
const addQueueTag = vi.fn();
const removeQueueTag = vi.fn();
const setSortOrder = vi.fn();
const setTagRank = vi.fn();
const gcTombstones = vi.fn();
const getItemByTmdbId = vi.fn();
const reviveItem = vi.fn();

vi.mock('./db', () => ({
	getAll: (...args: unknown[]) => getAll(...args),
	addItem: (...args: unknown[]) => addItem(...args),
	setWatched: (...args: unknown[]) => setWatched(...args),
	removeItem: (...args: unknown[]) => removeItem(...args),
	updateShowProgress: (...args: unknown[]) => updateShowProgress(...args),
	setEpisodeProgress: (...args: unknown[]) => setEpisodeProgress(...args),
	setQueueTag: (...args: unknown[]) => setQueueTag(...args),
	addQueueTag: (...args: unknown[]) => addQueueTag(...args),
	removeQueueTag: (...args: unknown[]) => removeQueueTag(...args),
	setSortOrder: (...args: unknown[]) => setSortOrder(...args),
	setTagRank: (...args: unknown[]) => setTagRank(...args),
	gcTombstones: (...args: unknown[]) => gcTombstones(...args),
	getItemByTmdbId: (...args: unknown[]) => getItemByTmdbId(...args),
	reviveItem: (...args: unknown[]) => reviveItem(...args)
}));

const {
	reloadQueue,
	toggleWatched,
	removeQueueItem,
	toggleSeasonProgress,
	stepEpisodeProgress,
	listCollections,
	sortByRank,
	sortByField,
	filterByService,
	visibleInList,
	hiddenInScope,
	buildItemChips,
	summarizeList,
	addItemToCollection,
	removeItemFromCollection,
	clearItemCollections,
	reorderItems,
	reorderCollectionItems,
	moveItemToEdge,
	moveCollectionItemToEdge,
	snapshotSortOrderLocally,
	snapshotTagRankLocally,
	addCollectionItemToQueue,
	bulkAddToCollection,
	bulkRemoveFromCollection,
	bulkClearCollections,
	bulkSetWatched,
	bulkRemove
} = await import('./queue-actions');

// A tiny fake of the component-side state these functions write into via callbacks,
// so assertions read naturally without a real Svelte component in the loop.
function makeDeps() {
	const state = { items: [] as WatchlistItem[], busy: new Set<number>(), error: '' };
	const deps = {
		setItems: (items: WatchlistItem[]) => {
			state.items = items;
		},
		setBusy: (id: number, isBusy: boolean) => {
			const next = new Set(state.busy);
			if (isBusy) next.add(id);
			else next.delete(id);
			state.busy = next;
		},
		setError: (message: string) => {
			state.error = message;
		}
	};
	return { state, deps };
}

beforeEach(() => {
	recordActivity.mockReset();
	mirrorWatchedEverywhere.mockReset();
	getAll.mockReset();
	addItem.mockReset();
	setWatched.mockReset();
	removeItem.mockReset();
	updateShowProgress.mockReset();
	setEpisodeProgress.mockReset();
	setQueueTag.mockReset();
	addQueueTag.mockReset();
	removeQueueTag.mockReset();
	setSortOrder.mockReset();
	setTagRank.mockReset();
	gcTombstones.mockReset().mockResolvedValue(0);
	getItemByTmdbId.mockReset();
	reviveItem.mockReset();
});

describe('reloadQueue', () => {
	it('loads items into state on success', async () => {
		const { state, deps } = makeDeps();
		const items = [makeItem()];
		getAll.mockResolvedValue(items);

		await reloadQueue(deps);

		expect(state.items).toEqual(items);
		expect(state.error).toBe('');
	});

	it('surfaces a getAll failure as an error message instead of throwing', async () => {
		const { state, deps } = makeDeps();
		getAll.mockRejectedValue(new Error('IDB is closing'));

		await reloadQueue(deps);

		expect(state.error).toBe('IDB is closing');
		expect(state.items).toEqual([]);
	});
});

describe('toggleWatched', () => {
	it('marks watched, reloads, and clears busy state on success', async () => {
		const { state, deps } = makeDeps();
		const item = makeItem({ id: 5, watched_at: null });
		setWatched.mockResolvedValue(undefined);
		getAll.mockResolvedValue([{ ...item, watched_at: '2026-01-02T00:00:00.000Z' }]);
		const onSuccess = vi.fn();

		await toggleWatched(item, deps, onSuccess);

		expect(setWatched).toHaveBeenCalledWith(5, true);
		expect(onSuccess).toHaveBeenCalledOnce();
		expect(state.items[0].watched_at).not.toBeNull();
		expect(state.busy.has(5)).toBe(false); // cleared even though busy was set mid-flight
	});

	it('mirrors the new state onto the shared lists that have the title (#337)', async () => {
		const { deps } = makeDeps();
		const item = makeItem({ id: 5, tmdb_id: 42, media_type: 'tv', watched_at: null });
		setWatched.mockResolvedValue(undefined);
		getAll.mockResolvedValue([]);

		await toggleWatched(item, deps);
		expect(mirrorWatchedEverywhere).toHaveBeenLastCalledWith([
			{ tmdb_id: 42, media_type: 'tv', watched: true }
		]);

		await toggleWatched({ ...item, watched_at: '2026-01-01T00:00:00.000Z' }, deps);
		expect(mirrorWatchedEverywhere).toHaveBeenLastCalledWith([
			{ tmdb_id: 42, media_type: 'tv', watched: false }
		]);
	});

	describe('a returning series is caught up, not watched (#347)', () => {
		const season = (n: number) => ({
			season_number: n,
			episode_count: 8,
			name: `Season ${n}`,
			runtime_minutes: 400
		});
		const returning = (overrides = {}) =>
			makeItem({
				id: 7,
				tmdb_id: 77,
				media_type: 'tv',
				seasons: [season(1), season(2)],
				release: { status: 'Returning Series' },
				...overrides
			});

		it('ticks the aired seasons and leaves watched_at alone', async () => {
			const { deps } = makeDeps();
			updateShowProgress.mockResolvedValue(undefined);
			getAll.mockResolvedValue([]);

			await toggleWatched(returning(), deps);

			expect(setWatched).not.toHaveBeenCalled();
			expect(updateShowProgress).toHaveBeenCalledWith(7, [1, 2]);
			expect(mirrorWatchedEverywhere).toHaveBeenLastCalledWith([
				{ tmdb_id: 77, media_type: 'tv', watched: false, seasons: [1, 2] }
			]);
		});

		it('undoes it by unticking them', async () => {
			const { deps } = makeDeps();
			updateShowProgress.mockResolvedValue(undefined);
			getAll.mockResolvedValue([]);

			await toggleWatched(returning({ watched_seasons: [1, 2] }), deps);

			expect(setWatched).not.toHaveBeenCalled();
			expect(updateShowProgress).toHaveBeenCalledWith(7, []);
		});

		it('still marks a series that has ended as watched', async () => {
			const { deps } = makeDeps();
			setWatched.mockResolvedValue(undefined);
			getAll.mockResolvedValue([]);

			await toggleWatched(returning({ release: null }), deps);

			expect(setWatched).toHaveBeenCalledWith(7, true);
			expect(updateShowProgress).not.toHaveBeenCalled();
		});

		it('catches up every selected series in bulk and marks the rest watched', async () => {
			const { deps } = makeDeps();
			setWatched.mockResolvedValue(undefined);
			updateShowProgress.mockResolvedValue(undefined);
			getAll.mockResolvedValue([]);
			const movie = makeItem({ id: 8, tmdb_id: 88, media_type: 'movie' });

			await bulkSetWatched([returning(), movie], true, deps);

			expect(updateShowProgress).toHaveBeenCalledWith(7, [1, 2]);
			expect(setWatched).toHaveBeenCalledWith(8, true);
			expect(setWatched).not.toHaveBeenCalledWith(7, expect.anything());
			expect(mirrorWatchedEverywhere).toHaveBeenLastCalledWith([
				{ tmdb_id: 77, media_type: 'tv', watched: false, seasons: [1, 2] },
				{ tmdb_id: 88, media_type: 'movie', watched: true }
			]);
		});
	});

	it('does not mirror a change that failed to save locally', async () => {
		const { deps } = makeDeps();
		setWatched.mockRejectedValue(new Error('storage full'));

		await toggleWatched(makeItem({ id: 5 }), deps);

		expect(mirrorWatchedEverywhere).not.toHaveBeenCalled();
	});

	it('sets an error and still clears busy state when setWatched throws', async () => {
		const { state, deps } = makeDeps();
		const item = makeItem({ id: 7 });
		setWatched.mockRejectedValue(new Error('storage full'));
		const onSuccess = vi.fn();

		await toggleWatched(item, deps, onSuccess);

		expect(state.error).toBe('storage full');
		expect(onSuccess).not.toHaveBeenCalled();
		// This is the bug #48 fixed: busy must clear via `finally` even on failure,
		// otherwise the Watch/Remove button stays disabled forever.
		expect(state.busy.has(7)).toBe(false);
	});

	it('is busy for the duration of the call', async () => {
		const { state, deps } = makeDeps();
		const item = makeItem({ id: 9 });
		let busyDuringCall: boolean | undefined;
		setWatched.mockImplementation(async () => {
			busyDuringCall = state.busy.has(9);
		});
		getAll.mockResolvedValue([]);

		await toggleWatched(item, deps);

		expect(busyDuringCall).toBe(true);
		expect(state.busy.has(9)).toBe(false);
	});
});

describe('removeQueueItem', () => {
	it('removes, reloads, and clears busy state on success', async () => {
		const { state, deps } = makeDeps();
		const item = makeItem({ id: 3 });
		removeItem.mockResolvedValue(undefined);
		getAll.mockResolvedValue([]);
		const onSuccess = vi.fn();

		await removeQueueItem(item, deps, onSuccess);

		expect(removeItem).toHaveBeenCalledWith(3);
		expect(onSuccess).toHaveBeenCalledOnce();
		expect(state.busy.has(3)).toBe(false);
	});

	it('sets an error and clears busy state when removeItem throws', async () => {
		const { state, deps } = makeDeps();
		const item = makeItem({ id: 4 });
		removeItem.mockRejectedValue(new Error('IDB transaction aborted'));

		await removeQueueItem(item, deps);

		expect(state.error).toBe('IDB transaction aborted');
		expect(state.busy.has(4)).toBe(false);
	});
});

describe('stepEpisodeProgress (#134)', () => {
	const seasons = [
		{ season_number: 1, episode_count: 10, name: 'S1', runtime_minutes: 500 },
		{ season_number: 2, episode_count: 8, name: 'S2', runtime_minutes: 400 }
	];
	const show = (over: Partial<WatchlistItem> = {}) =>
		makeItem({ id: 4, media_type: 'tv', seasons, watched_seasons: [], ...over });

	it('+ sets the position and reloads the queue', async () => {
		const { state, deps } = makeDeps();
		const reloaded = [show({ current_season: 1, current_episode: 1 })];
		setEpisodeProgress.mockResolvedValue(undefined);
		getAll.mockResolvedValue(reloaded);

		await stepEpisodeProgress(show(), 1, 1, deps);

		expect(setEpisodeProgress).toHaveBeenCalledWith(4, 1, 1);
		expect(updateShowProgress).not.toHaveBeenCalled();
		expect(state.items).toEqual(reloaded);
	});

	it('− from episode 1 clears the position', async () => {
		const { deps } = makeDeps();
		setEpisodeProgress.mockResolvedValue(undefined);
		getAll.mockResolvedValue([show()]);

		await stepEpisodeProgress(show({ current_season: 1, current_episode: 1 }), 1, -1, deps);

		expect(setEpisodeProgress).toHaveBeenCalledWith(4, null, null);
	});

	it('a step is mirrored to the shared lists with the title, and so is stepping back to none', async () => {
		const { deps } = makeDeps();
		setEpisodeProgress.mockResolvedValue(undefined);
		getAll.mockResolvedValue([show()]);

		await stepEpisodeProgress(show(), 1, 1, deps);
		expect(mirrorWatchedEverywhere).toHaveBeenLastCalledWith([
			{ tmdb_id: 100, media_type: 'tv', episode: { season: 1, episode: 1 } }
		]);

		await stepEpisodeProgress(show({ current_season: 1, current_episode: 1 }), 1, -1, deps);
		expect(mirrorWatchedEverywhere).toHaveBeenLastCalledWith([
			{ tmdb_id: 100, media_type: 'tv', episode: null }
		]);
	});

	it('a step that failed to save is not mirrored', async () => {
		const { deps } = makeDeps();
		setEpisodeProgress.mockRejectedValue(new Error('disk full'));

		await stepEpisodeProgress(show(), 1, 1, deps);

		expect(mirrorWatchedEverywhere).not.toHaveBeenCalled();
	});

	it('+ on the last episode but one ticks the season, the way tapping its chip does', async () => {
		const { deps } = makeDeps();
		updateShowProgress.mockResolvedValue(undefined);
		getAll.mockResolvedValue([show({ watched_seasons: [1] })]);

		await stepEpisodeProgress(show({ current_season: 1, current_episode: 9 }), 1, 1, deps);

		expect(setEpisodeProgress).not.toHaveBeenCalled();
		expect(updateShowProgress).toHaveBeenCalledWith(4, [1]);
		// It is logged and mirrored to shared lists like any season tick.
		expect(recordActivity).toHaveBeenCalledOnce();
		expect(mirrorWatchedEverywhere).toHaveBeenCalledOnce();
	});

	it('does nothing when the step does nothing', async () => {
		const { deps } = makeDeps();

		await stepEpisodeProgress(show(), 1, -1, deps);
		await stepEpisodeProgress(show({ watched_seasons: [1] }), 1, 1, deps);

		expect(setEpisodeProgress).not.toHaveBeenCalled();
		expect(updateShowProgress).not.toHaveBeenCalled();
		expect(getAll).not.toHaveBeenCalled();
	});

	it('applies quick taps one at a time, each from the stored row, so none is lost', async () => {
		const { deps } = makeDeps();
		getAll.mockResolvedValue([show()]);
		// The caller's copy is stale for both taps (no position yet); the stored row
		// is what moves.
		const stale = show();
		let releaseFirst!: () => void;
		setEpisodeProgress
			.mockImplementationOnce(() => new Promise<void>((r) => (releaseFirst = r)))
			.mockResolvedValue(undefined);
		getItemByTmdbId
			.mockResolvedValueOnce(show())
			.mockResolvedValueOnce(show({ current_season: 1, current_episode: 1 }));

		const first = stepEpisodeProgress(stale, 1, 1, deps);
		const second = stepEpisodeProgress(stale, 1, 1, deps);
		await Promise.resolve();
		await Promise.resolve();

		// The second tap hasn't even read the row while the first is still writing.
		expect(getItemByTmdbId).toHaveBeenCalledTimes(1);
		releaseFirst();
		await Promise.all([first, second]);

		expect(setEpisodeProgress.mock.calls).toEqual([
			[4, 1, 1],
			[4, 1, 2]
		]);
	});

	it('does nothing for a title that has been removed since', async () => {
		const { deps } = makeDeps();
		getItemByTmdbId.mockResolvedValue(show({ deleted_at: '2026-12-01T00:00:00.000Z' }));

		await stepEpisodeProgress(show(), 1, 1, deps);

		expect(setEpisodeProgress).not.toHaveBeenCalled();
	});

	it('reports a failed write instead of throwing', async () => {
		const { state, deps } = makeDeps();
		setEpisodeProgress.mockRejectedValue(new Error('disk full'));

		await stepEpisodeProgress(show(), 1, 1, deps);

		expect(state.error).toBe('disk full');
	});
});

describe('toggleSeasonProgress', () => {
	it('adds a season to watched_seasons and reloads', async () => {
		const { state, deps } = makeDeps();
		const item = makeItem({
			id: 2,
			media_type: 'tv',
			watched_seasons: [1]
		});
		const reloaded = [makeItem({ id: 2, media_type: 'tv', watched_seasons: [1, 2] })];
		updateShowProgress.mockResolvedValue(undefined);
		getAll.mockResolvedValue(reloaded);

		await toggleSeasonProgress(item, 2, deps);

		expect(updateShowProgress).toHaveBeenCalledWith(2, [1, 2]);
		expect(getAll).toHaveBeenCalledOnce();
		expect(state.items).toEqual(reloaded);
	});

	it('removes an already-watched season (toggles off)', async () => {
		const { state, deps } = makeDeps();
		const item = makeItem({
			id: 2,
			media_type: 'tv',
			watched_seasons: [1, 2]
		});
		const reloaded = [makeItem({ id: 2, media_type: 'tv', watched_seasons: [1] })];
		updateShowProgress.mockResolvedValue(undefined);
		getAll.mockResolvedValue(reloaded);

		await toggleSeasonProgress(item, 2, deps);

		expect(updateShowProgress).toHaveBeenCalledWith(2, [1]);
		expect(getAll).toHaveBeenCalledOnce();
		expect(state.items).toEqual(reloaded);
	});

	it('mirrors the new season list onto the shared lists that have the title (#329)', async () => {
		const { deps } = makeDeps();
		const item = makeItem({ id: 2, tmdb_id: 55, media_type: 'tv', watched_seasons: [1] });
		updateShowProgress.mockResolvedValue(undefined);
		getAll.mockResolvedValue([]);

		await toggleSeasonProgress(item, 2, deps);

		expect(mirrorWatchedEverywhere).toHaveBeenCalledWith([
			{ tmdb_id: 55, media_type: 'tv', seasons: [1, 2] }
		]);
	});

	it('does not mirror a season change that failed to save locally', async () => {
		const { deps } = makeDeps();
		updateShowProgress.mockRejectedValue(new Error('write failed'));

		await toggleSeasonProgress(makeItem({ id: 2, media_type: 'tv' }), 1, deps);

		expect(mirrorWatchedEverywhere).not.toHaveBeenCalled();
	});

	it('surfaces a failure as an error message', async () => {
		const { state, deps } = makeDeps();
		const item = makeItem({ id: 2, media_type: 'tv' });
		updateShowProgress.mockRejectedValue(new Error('write failed'));

		await toggleSeasonProgress(item, 1, deps);

		expect(state.error).toBe('write failed');
	});
});

const AT = '2024-01-01T00:00:00.000Z';
/** Builds a queue_tags map from plain tag names, for tests that only care
 *  which lists are active, not the per-key timestamps. */
function tags(...names: string[]): WatchlistItem['queue_tags'] {
	return Object.fromEntries(names.map((n) => [n, { at: AT }]));
}

describe('listCollections', () => {
	it('returns sorted, deduped collection names', () => {
		const items = [
			makeItem({ queue_tags: tags('Favorites') }),
			makeItem({ queue_tags: tags('Action') }),
			makeItem({ queue_tags: tags('Favorites') }),
			makeItem({ queue_tags: undefined })
		];

		const result = listCollections(items);

		expect(result).toEqual(['Action', 'Favorites']);
	});

	it('returns empty array when no items have any active tag', () => {
		const items = [makeItem(), makeItem({ queue_tags: {} })];

		const result = listCollections(items);

		expect(result).toEqual([]);
	});

	it('merges in extraNames, deduped and sorted, for collections with no items yet', () => {
		const items = [makeItem({ queue_tags: tags('Favorites') })];

		const result = listCollections(items, ['Weekend Watch', 'Favorites']);

		expect(result).toEqual(['Favorites', 'Weekend Watch']);
	});

	it('ignores a tombstoned (deleted) tag entry', () => {
		const items = [makeItem({ queue_tags: { Favorites: { at: AT, deleted: true } } })];

		expect(listCollections(items)).toEqual([]);
	});
});

describe('sortByRank', () => {
	it('sorts ranked items by rank', () => {
		const a = makeItem({ id: 1, queue_tags: { Drama: { at: AT, rank: 2 } } });
		const b = makeItem({ id: 2, queue_tags: { Drama: { at: AT, rank: 0 } } });
		const c = makeItem({ id: 3, queue_tags: { Drama: { at: AT, rank: 1 } } });

		expect(sortByRank([a, b, c], 'Drama').map((i) => i.id)).toEqual([2, 3, 1]);
	});

	it('appends unranked items after ranked ones, ordered by added_at', () => {
		const ranked = makeItem({
			id: 1,
			added_at: '2024-06-01T00:00:00.000Z',
			queue_tags: { Drama: { at: AT, rank: 0 } }
		});
		const unrankedOlder = makeItem({
			id: 2,
			added_at: '2024-01-01T00:00:00.000Z',
			queue_tags: tags('Drama')
		});
		const unrankedNewer = makeItem({
			id: 3,
			added_at: '2024-03-01T00:00:00.000Z',
			queue_tags: tags('Drama')
		});

		const result = sortByRank([unrankedNewer, ranked, unrankedOlder], 'Drama');

		expect(result.map((i) => i.id)).toEqual([1, 2, 3]);
	});

	it('is a stable no-op ordering when nothing is ranked', () => {
		const a = makeItem({ id: 1, added_at: '2024-01-01T00:00:00.000Z', queue_tags: tags('Drama') });
		const b = makeItem({ id: 2, added_at: '2024-02-01T00:00:00.000Z', queue_tags: tags('Drama') });

		expect(sortByRank([b, a], 'Drama').map((i) => i.id)).toEqual([1, 2]);
	});

	it("dir: 'desc' reverses the comparison between ranked items only", () => {
		const a = makeItem({ id: 1, queue_tags: { Drama: { at: AT, rank: 2 } } });
		const b = makeItem({ id: 2, queue_tags: { Drama: { at: AT, rank: 0 } } });
		const c = makeItem({ id: 3, queue_tags: { Drama: { at: AT, rank: 1 } } });
		const unranked = makeItem({
			id: 4,
			added_at: '2024-01-01T00:00:00.000Z',
			queue_tags: tags('Drama')
		});

		const result = sortByRank([a, b, c, unranked], 'Drama', 'desc');

		// Ranked items reverse (1, 3, 2 by descending rank); the unranked item
		// still lands last, not first — direction only flips ranked comparisons.
		expect(result.map((i) => i.id)).toEqual([1, 3, 2, 4]);
	});
});

describe('sortByField', () => {
	it('sorts by title, ascending and descending', () => {
		const a = makeItem({ id: 1, title: 'Beta' });
		const b = makeItem({ id: 2, title: 'Alpha' });

		expect(sortByField([a, b], 'title', 'asc').map((i) => i.id)).toEqual([2, 1]);
		expect(sortByField([a, b], 'title', 'desc').map((i) => i.id)).toEqual([1, 2]);
	});

	it('sorts by remaining runtime, ascending and descending', () => {
		const short = makeItem({ id: 1, runtime_minutes: 30 });
		const long = makeItem({ id: 2, runtime_minutes: 120 });

		expect(sortByField([long, short], 'runtime', 'asc').map((i) => i.id)).toEqual([1, 2]);
		expect(sortByField([long, short], 'runtime', 'desc').map((i) => i.id)).toEqual([2, 1]);
	});

	it('sorts by added_at, ascending and descending', () => {
		const older = makeItem({ id: 1, added_at: '2024-01-01T00:00:00.000Z' });
		const newer = makeItem({ id: 2, added_at: '2024-06-01T00:00:00.000Z' });

		expect(sortByField([newer, older], 'added', 'asc').map((i) => i.id)).toEqual([1, 2]);
		expect(sortByField([newer, older], 'added', 'desc').map((i) => i.id)).toEqual([2, 1]);
	});
});

describe('filterByService', () => {
	const providerA = { provider_id: 1, provider_name: 'A', logo_path: '' };
	const providerB = { provider_id: 2, provider_name: 'B', logo_path: '' };

	it("passes everything through for 'all'", () => {
		const items = [makeItem({ id: 1, providers: [providerA] }), makeItem({ id: 2, providers: [] })];
		expect(filterByService(items, 'all', new Set([1]))).toEqual(items);
	});

	it('passes everything through when nothing is subscribed yet', () => {
		const items = [makeItem({ id: 1, providers: [providerA] })];
		expect(filterByService(items, 'subscribed', new Set())).toEqual(items);
	});

	it("'subscribed' keeps only items with a subscribed provider", () => {
		const withA = makeItem({ id: 1, providers: [providerA] });
		const withB = makeItem({ id: 2, providers: [providerB] });

		expect(filterByService([withA, withB], 'subscribed', new Set([1])).map((i) => i.id)).toEqual([
			1
		]);
	});

	it("'not-subscribed' keeps items with providers, none of which are subscribed", () => {
		const withA = makeItem({ id: 1, providers: [providerA] });
		const withB = makeItem({ id: 2, providers: [providerB] });
		const noProviders = makeItem({ id: 3, providers: [] });

		expect(
			filterByService([withA, withB, noProviders], 'not-subscribed', new Set([1])).map((i) => i.id)
		).toEqual([2]);
	});
});

describe('buildItemChips (#333)', () => {
	const AT = '2026-01-01T00:00:00.000Z';
	const item = makeItem({
		queue_tags: { Drama: { at: AT }, Comedy: { at: AT }, Gone: { at: AT, deleted: true } }
	});
	const colors = { Drama: '#111111' };
	const shared = [
		{ id: 's1', name: 'Movie night', color: '#222222' },
		{ id: 's2', name: 'Date night', color: '#333333' }
	];

	it('lists active personal lists (with a fallback color) and shared lists, as separate clusters', () => {
		const chips = buildItemChips(item, shared, colors);
		expect(chips.personal).toEqual([
			{ name: 'Drama', color: '#111111' },
			{ name: 'Comedy', color: '#f97316' }
		]);
		expect(chips.shared).toEqual([
			{ name: 'Movie night', color: '#222222' },
			{ name: 'Date night', color: '#333333' }
		]);
	});

	it('leaves out the list the card is being shown in', () => {
		const chips = buildItemChips(item, shared, colors, { personal: 'Drama', sharedId: 's1' });
		expect(chips.personal.map((c) => c.name)).toEqual(['Comedy']);
		expect(chips.shared.map((c) => c.name)).toEqual(['Date night']);
	});

	it('a title that is not in the queue has no personal chips', () => {
		const chips = buildItemChips(null, shared, colors);
		expect(chips.personal).toEqual([]);
		expect(chips.shared).toHaveLength(2);
	});
});

describe('visibleInList / summarizeList (#331)', () => {
	const AT = '2026-01-01T00:00:00.000Z';
	const provider = { provider_id: 1, provider_name: 'A', logo_path: '' };
	const view = {
		watched: 'include' as const,
		caughtUp: 'hide' as const,
		serviceFilter: 'all' as const,
		subscribedIds: new Set<number>()
	};
	const items = [
		makeItem({ id: 1, queue_tags: { Drama: { at: AT } }, runtime_minutes: 100 }),
		makeItem({
			id: 2,
			queue_tags: { Drama: { at: AT } },
			runtime_minutes: 50,
			watched_at: '2026-02-01T00:00:00.000Z'
		}),
		makeItem({ id: 3, queue_tags: { Other: { at: AT } }, runtime_minutes: 70 }),
		makeItem({
			id: 4,
			queue_tags: { Drama: { at: AT } },
			runtime_minutes: 30,
			providers: [provider]
		})
	];

	it('returns only the titles tagged with the list', () => {
		expect(visibleInList(items, 'Drama', view).map((i) => i.id)).toEqual([1, 2, 4]);
	});

	it('leaves watched titles out when they are hidden, so the header stops counting them', () => {
		const hidden = visibleInList(items, 'Drama', { ...view, watched: 'hide' });
		expect(hidden.map((i) => i.id)).toEqual([1, 4]);
		expect(summarizeList(hidden)).toEqual({ count: 2, runtime: 130 });
	});

	it('shows nothing but the watched titles in Only mode, and the header follows', () => {
		const only = visibleInList(items, 'Drama', { ...view, watched: 'only' });
		expect(only.map((i) => i.id)).toEqual([2]);
		expect(summarizeList(only)).toEqual({ count: 1, runtime: 50 });
	});

	it('applies the service filter', () => {
		const subscribed = visibleInList(items, 'Drama', {
			...view,
			serviceFilter: 'subscribed',
			subscribedIds: new Set([1])
		});
		expect(subscribed.map((i) => i.id)).toEqual([4]);
	});

	it('summarizes an empty list as zero', () => {
		expect(summarizeList([])).toEqual({ count: 0, runtime: 0 });
	});
});

describe('hiddenInScope (#346)', () => {
	const AT = '2026-01-01T00:00:00.000Z';
	const WATCHED = '2026-02-01T00:00:00.000Z';
	const mine = { provider_id: 1, provider_name: 'Mine', logo_path: '' };
	const other = { provider_id: 2, provider_name: 'Other', logo_path: '' };
	const subscribedIds = new Set([1]);
	const view = {
		watched: 'include' as const,
		caughtUp: 'hide' as const,
		serviceFilter: 'all' as const,
		subscribedIds
	};
	const items = [
		makeItem({ id: 1, queue_tags: { Drama: { at: AT } }, providers: [mine] }),
		makeItem({ id: 2, queue_tags: { Drama: { at: AT } }, providers: [other] }),
		makeItem({ id: 3, queue_tags: { Drama: { at: AT } }, watched_at: WATCHED, providers: [mine] }),
		// Watched AND not on a subscribed service: it must count once, as watched.
		makeItem({ id: 4, queue_tags: { Drama: { at: AT } }, watched_at: WATCHED, providers: [other] })
	];

	it('reports nothing hidden when no filter is dropping anything', () => {
		expect(hiddenInScope(items, view)).toEqual({
			requested: 0,
			watched: 0,
			caughtUp: 0,
			service: 0
		});
	});

	it('counts watched titles that the watched switch is hiding', () => {
		expect(hiddenInScope(items, { ...view, watched: 'hide' })).toEqual({
			requested: 0,
			watched: 2,
			caughtUp: 0,
			service: 0
		});
	});

	it('counts titles the service filter is dropping, separately from watched ones', () => {
		expect(hiddenInScope(items, { ...view, serviceFilter: 'subscribed' })).toEqual({
			requested: 0,
			watched: 0,
			caughtUp: 0,
			service: 2
		});
	});

	describe('caught-up titles (#347)', () => {
		const season = (n: number) => ({
			season_number: n,
			episode_count: 8,
			name: `Season ${n}`,
			runtime_minutes: 400
		});
		const caughtUp = makeItem({
			id: 10,
			media_type: 'tv',
			queue_tags: { Drama: { at: AT } },
			providers: [mine],
			seasons: [season(1), season(2)],
			watched_seasons: [1, 2],
			release: { status: 'Returning Series' }
		});
		const mixed = [...items, caughtUp];

		it('shows a caught-up title only when asked to', () => {
			const ids = (caughtUpMode: 'hide' | 'include' | 'only') =>
				visibleInList(mixed, 'Drama', { ...view, watched: 'hide', caughtUp: caughtUpMode }).map(
					(i) => i.id
				);
			expect(ids('hide')).toEqual([1, 2]);
			expect(ids('include')).toEqual([1, 2, 10]);
			expect(ids('only')).toEqual([10]);
		});

		it('counts it apart from watched titles, and Watched does not bring it back', () => {
			expect(hiddenInScope(mixed, { ...view, watched: 'include' })).toEqual({
				requested: 0,
				watched: 0,
				caughtUp: 1,
				service: 0
			});
			expect(hiddenInScope(mixed, { ...view, watched: 'hide' })).toEqual({
				requested: 0,
				watched: 2,
				caughtUp: 1,
				service: 0
			});
		});

		it('counts everything that is not watched as hidden in Watched Only mode', () => {
			// The two watched titles stay; the two unwatched ones and the caught-up series
			// are hidden because of the mode, so all three are counted under Watched.
			expect(hiddenInScope(mixed, { ...view, watched: 'only' })).toEqual({
				requested: 0,
				watched: 3,
				caughtUp: 0,
				service: 0
			});
			expect(visibleInList(mixed, 'Drama', { ...view, watched: 'only' }).map((i) => i.id)).toEqual([
				3, 4
			]);
		});

		it('shows watched and caught-up titles together when both are on Only', () => {
			const both = { ...view, watched: 'only' as const, caughtUp: 'only' as const };
			expect(visibleInList(mixed, 'Drama', both).map((i) => i.id)).toEqual([3, 4, 10]);
			expect(hiddenInScope(mixed, both)).toEqual({
				requested: 0,
				watched: 2,
				caughtUp: 0,
				service: 0
			});
		});

		it('counts everything that is not caught up as hidden in Only mode', () => {
			expect(hiddenInScope(mixed, { ...view, watched: 'include', caughtUp: 'only' })).toEqual({
				requested: 0,
				watched: 0,
				caughtUp: 4,
				service: 0
			});
		});
	});

	it('counts a title that both filters would drop once, as watched', () => {
		expect(
			hiddenInScope(items, {
				watched: 'hide' as const,
				caughtUp: 'hide' as const,
				serviceFilter: 'subscribed',
				subscribedIds
			})
		).toEqual({ requested: 0, watched: 2, caughtUp: 0, service: 1 });
	});

	it('is not fooled by a service filter that has nothing to filter against', () => {
		// "subscribed" with no subscriptions passes everything through (see filterByService).
		expect(
			hiddenInScope(items, {
				watched: 'include' as const,
				caughtUp: 'hide' as const,
				serviceFilter: 'subscribed',
				subscribedIds: new Set()
			})
		).toEqual({ requested: 0, watched: 0, caughtUp: 0, service: 0 });
	});

	it('always adds up with what visibleInList shows, whatever the filters', () => {
		for (const watched of ['include', 'hide', 'only'] as const) {
			for (const caughtUp of ['include', 'hide', 'only'] as const) {
				for (const serviceFilter of ['all', 'subscribed', 'not-subscribed'] as const) {
					const v = { watched, caughtUp, serviceFilter, subscribedIds };
					const tagged = items.filter((i) => hasActiveTag(i, 'Drama'));
					const hidden = hiddenInScope(tagged, v);
					expect(
						visibleInList(items, 'Drama', v).length +
							hidden.watched +
							hidden.caughtUp +
							hidden.service
					).toBe(tagged.length);
				}
			}
		}
	});
});

describe('addItemToCollection / removeItemFromCollection / clearItemCollections', () => {
	it('addItemToCollection adds a tag, reloads, and clears busy state on success', async () => {
		const { state, deps } = makeDeps();
		const item = makeItem({ id: 6 });
		addQueueTag.mockResolvedValue(undefined);
		getAll.mockResolvedValue([{ ...item, queue_tags: tags('Drama') }]);

		await addItemToCollection(item, 'Drama', deps);

		expect(addQueueTag).toHaveBeenCalledWith(6, 'Drama');
		expect(state.items[0].queue_tags).toEqual(tags('Drama'));
		expect(state.busy.has(6)).toBe(false);
	});

	it('addItemToCollection sets an error and clears busy state when addQueueTag throws', async () => {
		const { state, deps } = makeDeps();
		const item = makeItem({ id: 10 });
		addQueueTag.mockRejectedValue(new Error('storage full'));

		await addItemToCollection(item, 'Drama', deps);

		expect(state.error).toBe('storage full');
		expect(state.busy.has(10)).toBe(false);
	});

	it('removeItemFromCollection removes a tag, reloads, and clears busy state on success', async () => {
		const { state, deps } = makeDeps();
		const item = makeItem({ id: 7, queue_tags: tags('Drama') });
		removeQueueTag.mockResolvedValue(undefined);
		getAll.mockResolvedValue([{ ...item, queue_tags: undefined }]);

		await removeItemFromCollection(item, 'Drama', deps);

		expect(removeQueueTag).toHaveBeenCalledWith(7, 'Drama');
		expect(state.busy.has(7)).toBe(false);
	});

	it('removeItemFromCollection sets an error and clears busy state when removeQueueTag throws', async () => {
		const { state, deps } = makeDeps();
		const item = makeItem({ id: 11, queue_tags: tags('Drama') });
		removeQueueTag.mockRejectedValue(new Error('storage full'));

		await removeItemFromCollection(item, 'Drama', deps);

		expect(state.error).toBe('storage full');
		expect(state.busy.has(11)).toBe(false);
	});

	it('clearItemCollections clears every list on success', async () => {
		const { state, deps } = makeDeps();
		const item = makeItem({ id: 8, queue_tags: tags('Action') });
		setQueueTag.mockResolvedValue(undefined);
		getAll.mockResolvedValue([{ ...item, queue_tags: undefined }]);

		await clearItemCollections(item, deps);

		expect(setQueueTag).toHaveBeenCalledWith(8, null);
		expect(state.busy.has(8)).toBe(false);
	});

	it('clearItemCollections sets an error and clears busy state when setQueueTag throws', async () => {
		const { state, deps } = makeDeps();
		const item = makeItem({ id: 12, queue_tags: tags('Action') });
		setQueueTag.mockRejectedValue(new Error('storage full'));

		await clearItemCollections(item, deps);

		expect(state.error).toBe('storage full');
		expect(state.busy.has(12)).toBe(false);
	});
});

describe('reorderItems', () => {
	it('persists the full settled order from a drag and reloads', async () => {
		const { deps } = makeDeps();
		const a = makeItem({ id: 1 });
		const b = makeItem({ id: 2 });
		const c = makeItem({ id: 3 });
		setSortOrder.mockResolvedValue(undefined);
		getAll.mockResolvedValue([c, a, b]);

		await reorderItems([c, a, b], deps);

		expect(setSortOrder).toHaveBeenCalledWith([3, 1, 2]);
		expect(getAll).toHaveBeenCalledOnce();
	});

	it('surfaces an error without touching per-item busy state', async () => {
		const { state, deps } = makeDeps();
		const a = makeItem({ id: 1 });
		const b = makeItem({ id: 2 });
		setSortOrder.mockRejectedValue(new Error('write failed'));

		await reorderItems([b, a], deps);

		expect(state.error).toBe('write failed');
		expect(state.busy.size).toBe(0);
	});
});

describe('reorderCollectionItems', () => {
	it('persists the full settled order for one list via setTagRank and reloads', async () => {
		const { deps } = makeDeps();
		const a = makeItem({ id: 1 });
		const b = makeItem({ id: 2 });
		const c = makeItem({ id: 3 });
		setTagRank.mockResolvedValue(undefined);
		getAll.mockResolvedValue([c, a, b]);

		await reorderCollectionItems([c, a, b], 'Movie Night', deps);

		expect(setTagRank).toHaveBeenCalledWith('Movie Night', [3, 1, 2]);
		expect(getAll).toHaveBeenCalledOnce();
	});

	it('surfaces a list-specific error without touching per-item busy state', async () => {
		const { state, deps } = makeDeps();
		const a = makeItem({ id: 1 });
		const b = makeItem({ id: 2 });
		setTagRank.mockRejectedValue(new Error('write failed'));

		await reorderCollectionItems([b, a], 'Movie Night', deps);

		expect(state.error).toBe('write failed');
		expect(state.busy.size).toBe(0);
	});
});

describe('moveItemToEdge', () => {
	it('moves the item to the front and persists via setSortOrder', async () => {
		const { deps } = makeDeps();
		const a = makeItem({ id: 1 });
		const b = makeItem({ id: 2 });
		const c = makeItem({ id: 3 });
		setSortOrder.mockResolvedValue(undefined);
		getAll.mockResolvedValue([c, a, b]);

		await moveItemToEdge(c, [a, b, c], 'top', deps);

		expect(setSortOrder).toHaveBeenCalledWith([3, 1, 2]);
	});

	it('moves the item to the back and persists via setSortOrder', async () => {
		const { deps } = makeDeps();
		const a = makeItem({ id: 1 });
		const b = makeItem({ id: 2 });
		const c = makeItem({ id: 3 });
		setSortOrder.mockResolvedValue(undefined);
		getAll.mockResolvedValue([b, c, a]);

		await moveItemToEdge(a, [a, b, c], 'bottom', deps);

		expect(setSortOrder).toHaveBeenCalledWith([2, 3, 1]);
	});
});

describe('moveCollectionItemToEdge', () => {
	it('moves the item to the front of the given list and persists via setTagRank', async () => {
		const { deps } = makeDeps();
		const a = makeItem({ id: 1 });
		const b = makeItem({ id: 2 });
		const c = makeItem({ id: 3 });
		setTagRank.mockResolvedValue(undefined);
		getAll.mockResolvedValue([c, a, b]);

		await moveCollectionItemToEdge(c, [a, b, c], 'Movie Night', 'top', deps);

		expect(setTagRank).toHaveBeenCalledWith('Movie Night', [3, 1, 2]);
	});

	it('moves the item to the back of the given list and persists via setTagRank', async () => {
		const { deps } = makeDeps();
		const a = makeItem({ id: 1 });
		const b = makeItem({ id: 2 });
		const c = makeItem({ id: 3 });
		setTagRank.mockResolvedValue(undefined);
		getAll.mockResolvedValue([b, c, a]);

		await moveCollectionItemToEdge(a, [a, b, c], 'Movie Night', 'bottom', deps);

		expect(setTagRank).toHaveBeenCalledWith('Movie Night', [2, 3, 1]);
	});
});

describe('snapshotSortOrderLocally', () => {
	it('stamps sort_order onto the in-memory items to match the given visible order', () => {
		const { state, deps } = makeDeps();
		const a = makeItem({ id: 1, title: 'A' });
		const b = makeItem({ id: 2, title: 'B' });
		const c = makeItem({ id: 3, title: 'C' });

		snapshotSortOrderLocally([a, b, c], [c, a, b], deps);

		expect(state.items.find((i) => i.id === 1)?.sort_order).toBe(1);
		expect(state.items.find((i) => i.id === 2)?.sort_order).toBe(2);
		expect(state.items.find((i) => i.id === 3)?.sort_order).toBe(0);
	});

	it('leaves items outside the visible order untouched, and persists in the background', () => {
		const { state, deps } = makeDeps();
		const a = makeItem({ id: 1 });
		const b = makeItem({ id: 2, sort_order: 99 });
		setSortOrder.mockResolvedValue(undefined);

		snapshotSortOrderLocally([a, b], [a], deps);

		expect(state.items.find((i) => i.id === 2)?.sort_order).toBe(99);
		expect(setSortOrder).toHaveBeenCalledWith([1]);
	});
});

describe('snapshotTagRankLocally', () => {
	it('stamps queue_tags[tag].rank onto the in-memory items to match the given visible order', () => {
		const { state, deps } = makeDeps();
		const at = '2024-01-01T00:00:00.000Z';
		const a = makeItem({ id: 1, queue_tags: { 'Movie Night': { at } } });
		const b = makeItem({ id: 2, queue_tags: { 'Movie Night': { at } } });

		snapshotTagRankLocally([a, b], [b, a], 'Movie Night', deps);

		expect(state.items.find((i) => i.id === 1)?.queue_tags?.['Movie Night'].rank).toBe(1);
		expect(state.items.find((i) => i.id === 2)?.queue_tags?.['Movie Night'].rank).toBe(0);
	});

	it('skips an item whose tag is absent or tombstoned, and persists in the background', () => {
		const { state, deps } = makeDeps();
		const at = '2024-01-01T00:00:00.000Z';
		const tagged = makeItem({ id: 1, queue_tags: { 'Movie Night': { at } } });
		const untagged = makeItem({ id: 2 });
		const tombstoned = makeItem({ id: 3, queue_tags: { 'Movie Night': { at, deleted: true } } });
		setTagRank.mockResolvedValue(undefined);

		snapshotTagRankLocally(
			[tagged, untagged, tombstoned],
			[tagged, untagged, tombstoned],
			'Movie Night',
			deps
		);

		expect(state.items.find((i) => i.id === 1)?.queue_tags?.['Movie Night'].rank).toBe(0);
		expect(state.items.find((i) => i.id === 2)?.queue_tags).toBeUndefined();
		expect(state.items.find((i) => i.id === 3)?.queue_tags?.['Movie Night'].rank).toBeUndefined();
		expect(setTagRank).toHaveBeenCalledWith('Movie Night', [1, 2, 3]);
	});
});

describe('bulkAddToCollection / bulkRemoveFromCollection / bulkClearCollections', () => {
	it('bulkAddToCollection tags every selected item and reloads once', async () => {
		const { state, deps } = makeDeps();
		const items = [makeItem({ id: 1 }), makeItem({ id: 2 }), makeItem({ id: 3 })];
		addQueueTag.mockResolvedValue(undefined);
		getAll.mockResolvedValue(items.map((i) => ({ ...i, queue_tags: tags('Movie Night') })));

		await bulkAddToCollection(items, 'Movie Night', deps);

		expect(addQueueTag).toHaveBeenCalledTimes(3);
		expect(addQueueTag).toHaveBeenCalledWith(1, 'Movie Night');
		expect(addQueueTag).toHaveBeenCalledWith(2, 'Movie Night');
		expect(addQueueTag).toHaveBeenCalledWith(3, 'Movie Night');
		expect(getAll).toHaveBeenCalledTimes(1);
		expect(state.items).toHaveLength(3);
	});

	it('bulkAddToCollection clears busy for every item, even the ones that ran before a failure', async () => {
		const { state, deps } = makeDeps();
		const items = [makeItem({ id: 1 }), makeItem({ id: 2 })];
		addQueueTag.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('write failed'));

		await bulkAddToCollection(items, 'Drama', deps);

		expect(state.error).toBe('write failed');
		expect(state.busy.has(1)).toBe(false);
		expect(state.busy.has(2)).toBe(false);
	});

	it('bulkRemoveFromCollection removes the tag from every selected item', async () => {
		const { deps } = makeDeps();
		const items = [
			makeItem({ id: 1, queue_tags: tags('Drama') }),
			makeItem({ id: 2, queue_tags: tags('Drama') })
		];
		removeQueueTag.mockResolvedValue(undefined);
		getAll.mockResolvedValue([]);

		await bulkRemoveFromCollection(items, 'Drama', deps);

		expect(removeQueueTag).toHaveBeenCalledWith(1, 'Drama');
		expect(removeQueueTag).toHaveBeenCalledWith(2, 'Drama');
	});

	it('bulkClearCollections clears every list from every selected item', async () => {
		const { deps } = makeDeps();
		const items = [
			makeItem({ id: 1, queue_tags: tags('Drama') }),
			makeItem({ id: 2, queue_tags: tags('Drama') })
		];
		setQueueTag.mockResolvedValue(undefined);
		getAll.mockResolvedValue([]);

		await bulkClearCollections(items, deps);

		expect(setQueueTag).toHaveBeenCalledWith(1, null);
		expect(setQueueTag).toHaveBeenCalledWith(2, null);
	});
});

describe('bulkSetWatched', () => {
	it('marks every selected item watched and reloads once', async () => {
		const { deps } = makeDeps();
		const items = [makeItem({ id: 1 }), makeItem({ id: 2 })];
		setWatched.mockResolvedValue(undefined);
		getAll.mockResolvedValue([]);

		await bulkSetWatched(items, true, deps);

		expect(setWatched).toHaveBeenCalledWith(1, true);
		expect(setWatched).toHaveBeenCalledWith(2, true);
		expect(getAll).toHaveBeenCalledTimes(1);
	});

	it('mirrors every selected title onto the shared lists in one pass (#337)', async () => {
		const { deps } = makeDeps();
		const items = [
			makeItem({ id: 1, tmdb_id: 10, media_type: 'movie', watched_at: '2026-06-01T00:00:00.000Z' }),
			makeItem({ id: 2, tmdb_id: 20, media_type: 'tv', watched_at: '2026-06-01T00:00:00.000Z' })
		];
		setWatched.mockResolvedValue(undefined);
		getAll.mockResolvedValue([]);

		await bulkSetWatched(items, false, deps);

		expect(mirrorWatchedEverywhere).toHaveBeenCalledOnce();
		expect(mirrorWatchedEverywhere).toHaveBeenCalledWith([
			{ tmdb_id: 10, media_type: 'movie', watched: false },
			{ tmdb_id: 20, media_type: 'tv', watched: false }
		]);
	});

	it('surfaces an error and still clears busy state', async () => {
		const { state, deps } = makeDeps();
		const items = [makeItem({ id: 5, watched_at: '2026-06-01T00:00:00.000Z' })];
		setWatched.mockRejectedValue(new Error('locked'));

		await bulkSetWatched(items, false, deps);

		expect(state.error).toBe('locked');
		expect(state.busy.has(5)).toBe(false);
	});
});

describe('bulkRemove', () => {
	it('removes every selected item and reloads once', async () => {
		const { deps } = makeDeps();
		const items = [makeItem({ id: 1 }), makeItem({ id: 2 }), makeItem({ id: 3 })];
		removeItem.mockResolvedValue(undefined);
		getAll.mockResolvedValue([]);

		await bulkRemove(items, deps);

		expect(removeItem).toHaveBeenCalledTimes(3);
		expect(getAll).toHaveBeenCalledTimes(1);
	});

	it('surfaces an error and still clears busy state for all items', async () => {
		const { state, deps } = makeDeps();
		const items = [makeItem({ id: 1 }), makeItem({ id: 2 })];
		removeItem.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('gone'));

		await bulkRemove(items, deps);

		expect(state.error).toBe('gone');
		expect(state.busy.has(1)).toBe(false);
		expect(state.busy.has(2)).toBe(false);
	});
});

// CollectionItem = Omit<WatchlistItem, 'id'> plus the two collab-only fields
// (types.ts's own doc comment) — makeItem() minus `id` is a real CollectionItem.
function makeCollectionItem(overrides: Partial<WatchlistItem> = {}) {
	const { id: _id, ...rest } = makeItem(overrides);
	return rest;
}

describe('addCollectionItemToQueue', () => {
	it('strips collab-only and queue-specific fields and calls addItem with the rest', async () => {
		const { deps } = makeDeps();
		const collectionItem = makeCollectionItem({
			tmdb_id: 42,
			title: 'Shared Movie',
			watch: { acct1: '2026-01-02T00:00:00.000Z' },
			added_by_account_id: 'acct1',
			queue_tags: { 'Movie Night': { at: '2026-01-01T00:00:00.000Z' } },
			watched_seasons: [1, 2]
		});
		addItem.mockResolvedValue({ id: 9 });
		getAll.mockResolvedValue([]);

		await addCollectionItemToQueue(collectionItem, deps);

		expect(addItem).toHaveBeenCalledOnce();
		const passed = addItem.mock.calls[0][0];
		expect(passed.tmdb_id).toBe(42);
		expect(passed.title).toBe('Shared Movie');
		expect(passed.watched_seasons).toEqual([]);
		expect(passed).not.toHaveProperty('watch');
		expect(passed).not.toHaveProperty('added_by_account_id');
		expect(passed).not.toHaveProperty('queue_tags');
		expect(passed).not.toHaveProperty('added_at');
		expect(passed).not.toHaveProperty('watched_at');
		expect(passed).not.toHaveProperty('updated_at');
		expect(getAll).toHaveBeenCalledOnce();
	});

	it('does not carry members’ removal requests into your queue (#376)', async () => {
		const { deps } = makeDeps();
		addItem.mockResolvedValue({ id: 9 });
		getAll.mockResolvedValue([]);

		await addCollectionItemToQueue(
			makeCollectionItem({
				tmdb_id: 45,
				removal_requests: { acct1: { state: 'asked', at: '2026-01-02T00:00:00.000Z' } }
			}),
			deps
		);

		expect(addItem.mock.calls[0][0]).not.toHaveProperty('removal_requests');
	});

	it('treats a live duplicate (ConstraintError) as already satisfied, not a failure', async () => {
		const { state, deps } = makeDeps();
		const collectionItem = makeCollectionItem({ tmdb_id: 7, media_type: 'tv' });
		addItem.mockRejectedValue(new DOMException('dup', 'ConstraintError'));
		getItemByTmdbId.mockResolvedValue({ id: 7, tmdb_id: 7, media_type: 'tv', deleted_at: null });
		getAll.mockResolvedValue([]);

		await addCollectionItemToQueue(collectionItem, deps);

		expect(state.error).toBe('');
		expect(reviveItem).not.toHaveBeenCalled();
		expect(getAll).toHaveBeenCalledOnce();
	});

	it('seeds the new queue row from the list’s season progress, with its stamp (#342)', async () => {
		const { deps } = makeDeps();
		const collectionItem = makeCollectionItem({
			tmdb_id: 43,
			media_type: 'tv',
			watched_seasons: [9], // the retired group array: must not be used
			shared_seasons: { seasons: [1, 2], at: '2026-01-02T00:00:00.000Z' }
		});
		addItem.mockResolvedValue({ id: 9 });
		getAll.mockResolvedValue([]);

		await addCollectionItemToQueue(collectionItem, deps);

		const passed = addItem.mock.calls[0][0];
		expect(passed.watched_seasons).toEqual([1, 2]);
		expect(passed.watched_seasons_at).toBe('2026-01-02T00:00:00.000Z');
		for (const field of ['season_watch', 'shared_seasons', 'shared_watch', 'watch']) {
			expect(passed).not.toHaveProperty(field);
		}
	});

	it('reads the list’s seasons from the old per-member entries when it has none of its own yet', async () => {
		const { deps } = makeDeps();
		const collectionItem = makeCollectionItem({
			media_type: 'tv',
			season_watch: {
				me: { seasons: [1], at: '2026-01-02T00:00:00.000Z' },
				other: { seasons: [3], at: '2026-01-03T00:00:00.000Z' }
			}
		});
		addItem.mockResolvedValue({ id: 9 });
		getAll.mockResolvedValue([]);

		await addCollectionItemToQueue(collectionItem, deps);

		expect(addItem.mock.calls[0][0].watched_seasons).toEqual([1, 3]);
	});

	it('carries the list’s watched state into the new queue row, with its time (#337, #342)', async () => {
		const { deps } = makeDeps();
		const collectionItem = makeCollectionItem({
			tmdb_id: 44,
			shared_watch: { watched: true, at: '2026-01-02T00:00:00.000Z' }
		});
		addItem.mockResolvedValue({ id: 9 });
		getAll.mockResolvedValue([]);

		await addCollectionItemToQueue(collectionItem, deps);

		expect(setWatched).toHaveBeenCalledWith(9, true, '2026-01-02T00:00:00.000Z');
	});

	it('reads a list from before #342 as watched when any member watched it', async () => {
		const { deps } = makeDeps();
		const collectionItem = makeCollectionItem({
			tmdb_id: 44,
			watch: { other: '2026-01-03T00:00:00.000Z', another: '2026-01-02T00:00:00.000Z' }
		});
		addItem.mockResolvedValue({ id: 9 });
		getAll.mockResolvedValue([]);

		await addCollectionItemToQueue(collectionItem, deps);

		expect(setWatched).toHaveBeenCalledWith(9, true, '2026-01-03T00:00:00.000Z');
	});

	it('carries it through the revive path too, and carries nothing for an unwatched title', async () => {
		const { deps } = makeDeps();
		const watched = makeCollectionItem({
			tmdb_id: 45,
			shared_watch: { watched: true, at: '2026-01-02T00:00:00.000Z' }
		});
		addItem.mockRejectedValue(new DOMException('dup', 'ConstraintError'));
		getItemByTmdbId.mockResolvedValue({
			id: 7,
			tmdb_id: 45,
			media_type: 'movie',
			deleted_at: '2024-01-01T00:00:00.000Z'
		});
		reviveItem.mockResolvedValue({ id: 7 });
		getAll.mockResolvedValue([]);

		await addCollectionItemToQueue(watched, deps);
		expect(setWatched).toHaveBeenCalledWith(7, true, '2026-01-02T00:00:00.000Z');

		setWatched.mockClear();
		await addCollectionItemToQueue(
			makeCollectionItem({ shared_watch: { watched: false, at: '2026-01-04T00:00:00.000Z' } }),
			deps
		);
		await addCollectionItemToQueue(makeCollectionItem(), deps);
		expect(setWatched).not.toHaveBeenCalled();
	});

	it('seeds the new queue row from the list’s place inside a season, with its stamp (#134)', async () => {
		const { deps } = makeDeps();
		const collectionItem = makeCollectionItem({
			tmdb_id: 44,
			media_type: 'tv',
			// A pair left on the item by an older build's share is not the list's: ignored.
			current_season: 9,
			current_episode: 9,
			current_episode_at: '2026-01-01T00:00:00.000Z',
			shared_episode: { season: 2, episode: 4, at: '2026-01-03T00:00:00.000Z' }
		});
		addItem.mockResolvedValue({ id: 9 });
		getAll.mockResolvedValue([]);

		await addCollectionItemToQueue(collectionItem, deps);

		const passed = addItem.mock.calls[0][0];
		expect(passed.current_season).toBe(2);
		expect(passed.current_episode).toBe(4);
		expect(passed.current_episode_at).toBe('2026-01-03T00:00:00.000Z');
		expect(passed).not.toHaveProperty('shared_episode');
	});

	it('takes no place from a list that has none, not even a stale pair on the item (#134)', async () => {
		const { deps } = makeDeps();
		addItem.mockResolvedValue({ id: 9 });
		getAll.mockResolvedValue([]);

		await addCollectionItemToQueue(
			makeCollectionItem({
				media_type: 'tv',
				current_season: 9,
				current_episode: 9,
				shared_episode: { at: '2026-01-03T00:00:00.000Z' }
			}),
			deps
		);

		const passed = addItem.mock.calls[0][0];
		expect(passed).not.toHaveProperty('current_season');
		expect(passed).not.toHaveProperty('current_episode');
		expect(passed).not.toHaveProperty('current_episode_at');
	});

	it('starts from nothing when the list has no progress', async () => {
		const { deps } = makeDeps();
		addItem.mockResolvedValue({ id: 9 });
		getAll.mockResolvedValue([]);

		await addCollectionItemToQueue(makeCollectionItem({ media_type: 'tv' }), deps);

		expect(addItem.mock.calls[0][0].watched_seasons).toEqual([]);
		expect(addItem.mock.calls[0][0]).not.toHaveProperty('watched_seasons_at');
	});

	it('revives a tombstoned (previously removed) row instead of leaving it deleted', async () => {
		const { state, deps } = makeDeps();
		const collectionItem = makeCollectionItem({ tmdb_id: 7, media_type: 'tv' });
		addItem.mockRejectedValue(new DOMException('dup', 'ConstraintError'));
		getItemByTmdbId.mockResolvedValue({
			id: 7,
			tmdb_id: 7,
			media_type: 'tv',
			deleted_at: '2024-01-01T00:00:00.000Z'
		});
		reviveItem.mockResolvedValue({ id: 7, tmdb_id: 7, media_type: 'tv', deleted_at: null });
		getAll.mockResolvedValue([]);

		await addCollectionItemToQueue(collectionItem, deps);

		expect(reviveItem).toHaveBeenCalledWith(7, expect.objectContaining({ tmdb_id: 7 }));
		expect(state.error).toBe('');
		expect(getAll).toHaveBeenCalledOnce();
	});

	it('surfaces a non-ConstraintError failure', async () => {
		const { state, deps } = makeDeps();
		const collectionItem = makeCollectionItem();
		addItem.mockRejectedValue(new Error('IDB write failed'));

		await addCollectionItemToQueue(collectionItem, deps);

		expect(state.error).toBe('IDB write failed');
	});
});

// What a person did is written to their activity log (#344) once it has gone
// through, and not at all if it didn't.
describe('the activity log (#344)', () => {
	const recorded = () => recordActivity.mock.calls.flatMap((c) => c[0] as unknown[]);

	it('toggleWatched records the change, with the state before and after', async () => {
		const { deps } = makeDeps();
		getAll.mockResolvedValue([]);
		const item = makeItem({ id: 5, tmdb_id: 42, title: 'Arrival', watched_at: null });

		await toggleWatched(item, deps);

		expect(recorded()).toEqual([
			{
				kind: 'watched',
				key: 'movie:42',
				title: 'Arrival',
				from: { watched: false },
				to: { watched: true }
			}
		]);
	});

	it('records an unwatch as an unwatch', async () => {
		const { deps } = makeDeps();
		getAll.mockResolvedValue([]);
		await toggleWatched(makeItem({ id: 5, watched_at: '2026-01-01T00:00:00.000Z' }), deps);
		expect(recorded()).toMatchObject([
			{ kind: 'watched', from: { watched: true }, to: { watched: false } }
		]);
	});

	it('a returning series ticking its aired seasons is a seasons entry, not a watched one', async () => {
		const { deps } = makeDeps();
		getAll.mockResolvedValue([]);
		const season = (n: number) => ({
			season_number: n,
			episode_count: 8,
			name: `S${n}`,
			runtime_minutes: 400
		});
		const item = makeItem({
			id: 8,
			tmdb_id: 77,
			media_type: 'tv',
			title: 'Severance',
			seasons: [season(1), season(2)],
			watched_seasons: [],
			release: {
				status: 'Returning Series',
				next_season: 3,
				next_season_date: '2099-01-01'
			} as never
		});

		await toggleWatched(item, deps);

		expect(recorded()).toEqual([
			{
				kind: 'seasons',
				key: 'tv:77',
				title: 'Severance',
				from: { seasons: [] },
				to: { seasons: [1, 2] }
			}
		]);
	});

	it('records nothing when the title already was in the state asked for', async () => {
		const { deps } = makeDeps();
		getAll.mockResolvedValue([]);
		await bulkSetWatched([makeItem({ id: 1, watched_at: '2026-01-01T00:00:00.000Z' })], true, deps);
		expect(recorded()).toEqual([]);
	});

	it('records nothing when the write failed', async () => {
		const { deps } = makeDeps();
		setWatched.mockRejectedValue(new Error('IDB closed'));
		await toggleWatched(makeItem({ id: 5 }), deps);
		expect(recorded()).toEqual([]);
	});

	it('removeQueueItem records the removal with what the title was like', async () => {
		const { deps } = makeDeps();
		removeItem.mockResolvedValue(undefined);
		getAll.mockResolvedValue([]);
		const item = makeItem({
			id: 3,
			tmdb_id: 9,
			media_type: 'tv',
			title: 'Ted Lasso',
			watched_at: '2026-01-01T00:00:00.000Z',
			watched_seasons: [2, 1]
		});

		await removeQueueItem(item, deps);

		expect(recorded()).toEqual([
			{
				kind: 'removed',
				key: 'tv:9',
				title: 'Ted Lasso',
				from: { watched: true, seasons: [1, 2] }
			}
		]);
	});

	it('removeQueueItem records nothing when it failed', async () => {
		const { deps } = makeDeps();
		removeItem.mockRejectedValue(new Error('IDB transaction aborted'));
		await removeQueueItem(makeItem({ id: 4 }), deps);
		expect(recorded()).toEqual([]);
	});

	it('bulkRemove records the titles that were removed, even when a later one failed', async () => {
		const { deps } = makeDeps();
		removeItem.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('gone'));
		await bulkRemove([makeItem({ id: 1, tmdb_id: 1 }), makeItem({ id: 2, tmdb_id: 2 })], deps);
		expect(recorded()).toMatchObject([{ kind: 'removed', key: 'movie:1' }]);
	});

	it('toggleSeasonProgress records the seasons before and after', async () => {
		const { deps } = makeDeps();
		updateShowProgress.mockResolvedValue(undefined);
		getAll.mockResolvedValue([]);
		const item = makeItem({ id: 2, tmdb_id: 5, media_type: 'tv', watched_seasons: [1] });

		await toggleSeasonProgress(item, 2, deps);

		expect(recorded()).toMatchObject([
			{ kind: 'seasons', key: 'tv:5', from: { seasons: [1] }, to: { seasons: [1, 2] } }
		]);
	});

	it('records a title joining or leaving a list, and not a list it was already in', async () => {
		const { deps } = makeDeps();
		addQueueTag.mockResolvedValue(undefined);
		removeQueueTag.mockResolvedValue(undefined);
		getAll.mockResolvedValue([]);
		const loose = makeItem({ id: 6, tmdb_id: 6, title: 'Dune' });
		const inDrama = makeItem({ id: 7, tmdb_id: 7, title: 'Heat', queue_tags: tags('Drama') });

		await addItemToCollection(loose, 'Drama', deps);
		await addItemToCollection(inDrama, 'Drama', deps);
		await removeItemFromCollection(inDrama, 'Drama', deps);
		await removeItemFromCollection(loose, 'Drama', deps);

		expect(recorded()).toEqual([
			{ kind: 'tagged', key: 'movie:6', title: 'Dune', list: 'Drama' },
			{ kind: 'untagged', key: 'movie:7', title: 'Heat', list: 'Drama' }
		]);
	});

	it('clearing a title’s lists records each list it left', async () => {
		const { deps } = makeDeps();
		setQueueTag.mockResolvedValue(undefined);
		getAll.mockResolvedValue([]);
		await clearItemCollections(
			makeItem({ id: 7, tmdb_id: 7, title: 'Heat', queue_tags: tags('Drama', 'Crime') }),
			deps
		);
		expect(
			recorded()
				.map((e) => (e as { list: string }).list)
				.sort()
		).toEqual(['Crime', 'Drama']);
	});

	it('a bulk assignment records one entry per title that gained the list', async () => {
		const { deps } = makeDeps();
		addQueueTag.mockResolvedValue(undefined);
		getAll.mockResolvedValue([]);
		await bulkAddToCollection(
			[makeItem({ id: 1, tmdb_id: 1 }), makeItem({ id: 2, tmdb_id: 2, queue_tags: tags('Drama') })],
			'Drama',
			deps
		);
		expect(recorded()).toMatchObject([{ kind: 'tagged', key: 'movie:1', list: 'Drama' }]);
	});

	it('copying a shared title to the queue records an add', async () => {
		const { deps } = makeDeps();
		addItem.mockResolvedValue({ id: 9 });
		getAll.mockResolvedValue([]);
		const { id: _id, ...shared } = makeItem({ tmdb_id: 42, title: 'Shared Movie' });

		await addCollectionItemToQueue(shared, deps);

		expect(recorded()).toEqual([{ kind: 'added', key: 'movie:42', title: 'Shared Movie' }]);
	});

	it('copying a title that was already in the queue records nothing', async () => {
		const { deps } = makeDeps();
		addItem.mockRejectedValue(new DOMException('dup', 'ConstraintError'));
		getItemByTmdbId.mockResolvedValue({ id: 7, tmdb_id: 7, media_type: 'movie', deleted_at: null });
		getAll.mockResolvedValue([]);
		const { id: _id, ...shared } = makeItem({ tmdb_id: 7 });

		await addCollectionItemToQueue(shared, deps);

		expect(recorded()).toEqual([]);
	});
});
