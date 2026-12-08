import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { CollectionItem } from './collection-sync';
import type { SharedCollection } from './collection-actions';
import { makeItem } from './test-fixtures';

const getAll = vi.fn();
const getItemByTmdbId = vi.fn();
const setWatched = vi.fn();
const updateShowProgress = vi.fn();
const setEpisodeProgress = vi.fn();
const getMeta = vi.fn();
const deleteMeta = vi.fn();
vi.mock('./db', () => ({
	getAll: (...a: unknown[]) => getAll(...a),
	getItemByTmdbId: (...a: unknown[]) => getItemByTmdbId(...a),
	setWatched: (...a: unknown[]) => setWatched(...a),
	updateShowProgress: (...a: unknown[]) => updateShowProgress(...a),
	setEpisodeProgress: (...a: unknown[]) => setEpisodeProgress(...a),
	getMeta: (...a: unknown[]) => getMeta(...a),
	deleteMeta: (...a: unknown[]) => deleteMeta(...a)
}));

const isSyncEnabled = vi.fn();
vi.mock('./sync', () => ({ isSyncEnabled: (...a: unknown[]) => isSyncEnabled(...a) }));
vi.mock('./crypto', () => ({ importDek: async () => 'dek' }));

const listCollections = vi.fn();
vi.mock('./collection-actions', () => ({
	listCollections: (...a: unknown[]) => listCollections(...a),
	openCollectionKey: async () => 'wrapped-open'
}));

// The merge rules and the effective-state readers are the real ones: that is
// the contract under test. Only the network is replaced.
const fetchCollectionState = vi.fn();
const syncCollectionItems = vi.fn();
vi.mock('./collection-sync', async (importOriginal) => ({
	...(await importOriginal<typeof import('./collection-sync')>()),
	fetchCollectionState: (...a: unknown[]) => fetchCollectionState(...a),
	syncCollectionItems: (...a: unknown[]) => syncCollectionItems(...a)
}));

const {
	planWatchedSync,
	mirrorWatchedEverywhere,
	reconcileWatched,
	setQueueProgress,
	WATCHED_MIRRORED_EVENT
} = await import('./watched-mirror');
import type { QueueState } from './watched-mirror';

const BOB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const T1 = '2026-08-01T00:00:00.000Z';
const T2 = '2026-08-02T00:00:00.000Z';
const T3 = '2026-08-03T00:00:00.000Z';
const NOW = '2026-09-01T00:00:00.000Z';

function shared(tmdb_id: number, over: Partial<CollectionItem> = {}): CollectionItem {
	const { id: _id, ...rest } = makeItem({ tmdb_id, media_type: 'movie' });
	return { ...rest, ...over } as CollectionItem;
}
const coll = (id: string) => ({ id, wrappedKey: 'w', memberDekVersion: 1 });
function queue(over: Partial<QueueState> = {}): QueueState {
	return {
		key: 'movie:1',
		id: 7,
		watched: false,
		watchedAt: '',
		seasons: [],
		seasonsAt: '',
		episode: null,
		episodeAt: '',
		...over
	};
}
const list = (id: string, ...items: CollectionItem[]) => ({ collectionId: id, items });

describe('planWatchedSync — watched state (#342)', () => {
	it('a queue change newer than the list reaches the list, with the queue’s stamp', () => {
		const plan = planWatchedSync(
			[list('A', shared(1, { shared_watch: { watched: false, at: T1 } }))],
			[queue({ watched: true, watchedAt: T2 })],
			NOW
		);
		expect(plan.lists.get('A')).toEqual([{ key: 'movie:1', watched: { value: true, at: T2 } }]);
		expect(plan.queue).toEqual([]);
	});

	it('a list change newer than the queue reaches the queue, with the list’s stamp', () => {
		const plan = planWatchedSync(
			[list('A', shared(1, { shared_watch: { watched: true, at: T2 } }))],
			[queue({ watched: false, watchedAt: T1 })],
			NOW
		);
		expect(plan.queue).toEqual([{ id: 7, key: 'movie:1', watched: { value: true, at: T2 } }]);
		expect(plan.lists.size).toBe(0);
	});

	it('an unwatch newer than a watch wins, and keeps its own time', () => {
		const plan = planWatchedSync(
			[list('A', shared(1, { shared_watch: { watched: true, at: T1 } }))],
			[queue({ watched: false, watchedAt: T2 })],
			NOW
		);
		expect(plan.lists.get('A')).toEqual([{ key: 'movie:1', watched: { value: false, at: T2 } }]);
	});

	it('on a tie, unwatched wins: the same answer on every client', () => {
		const fromQueue = planWatchedSync(
			[list('A', shared(1, { shared_watch: { watched: false, at: T1 } }))],
			[queue({ watched: true, watchedAt: T1 })],
			NOW
		);
		expect(fromQueue.queue).toEqual([{ id: 7, key: 'movie:1', watched: { value: false, at: T1 } }]);
		const fromList = planWatchedSync(
			[list('A', shared(1, { shared_watch: { watched: true, at: T1 } }))],
			[queue({ watched: false, watchedAt: T1 })],
			NOW
		);
		expect(fromList.lists.get('A')).toEqual([
			{ key: 'movie:1', watched: { value: false, at: T1 } }
		]);
	});

	it('plans nothing where the values agree, even if the stamps differ', () => {
		const plan = planWatchedSync(
			[list('A', shared(1, { shared_watch: { watched: true, at: T1 } }))],
			[queue({ watched: true, watchedAt: T3 })],
			NOW
		);
		expect(plan.queue).toEqual([]);
		expect(plan.lists.size).toBe(0);
	});

	it('plans nothing when no one has a stamp: there is no newest to follow', () => {
		const plan = planWatchedSync([list('A', shared(1))], [queue()], NOW);
		expect(plan.queue).toEqual([]);
		expect(plan.lists.size).toBe(0);
	});

	it('reads a list from before #342 as watched when any member watched it', () => {
		const plan = planWatchedSync(
			[list('A', shared(1, { watch: { [BOB]: T1, other: T2 } }))],
			[queue()],
			NOW
		);
		// ...stamped with the newest mark, so it carries a believable time.
		expect(plan.queue).toEqual([{ id: 7, key: 'movie:1', watched: { value: true, at: T2 } }]);
	});

	it('a watched queue row still wins over a list with no marks at all', () => {
		const plan = planWatchedSync(
			[list('A', shared(1))],
			[queue({ watched: true, watchedAt: T1 })],
			NOW
		);
		expect(plan.lists.get('A')).toEqual([{ key: 'movie:1', watched: { value: true, at: T1 } }]);
	});

	it('once a list has a shared_watch, its old per-member marks are ignored', () => {
		const plan = planWatchedSync(
			[list('A', shared(1, { watch: { [BOB]: T3 }, shared_watch: { watched: false, at: T1 } }))],
			[queue({ watched: false, watchedAt: T1 })],
			NOW
		);
		expect(plan.queue).toEqual([]);
	});

	it('the newest of several holders wins, whatever order they are in', () => {
		const a = list('A', shared(1, { shared_watch: { watched: true, at: T1 } }));
		const b = list('B', shared(1, { shared_watch: { watched: false, at: T3 } }));
		const q = queue({ watched: true, watchedAt: T2 });
		for (const lists of [
			[a, b],
			[b, a]
		]) {
			const plan = planWatchedSync(lists, [q], NOW);
			expect(plan.queue).toEqual([{ id: 7, key: 'movie:1', watched: { value: false, at: T3 } }]);
			expect(plan.lists.get('A')).toEqual([{ key: 'movie:1', watched: { value: false, at: T3 } }]);
			expect(plan.lists.has('B')).toBe(false);
		}
	});

	it('two lists keep each other in step even when the title is not in the queue', () => {
		const plan = planWatchedSync(
			[
				list('A', shared(1, { shared_watch: { watched: true, at: T2 } })),
				list('B', shared(1, { shared_watch: { watched: false, at: T1 } }))
			],
			[],
			NOW
		);
		expect(plan.lists.get('B')).toEqual([{ key: 'movie:1', watched: { value: true, at: T2 } }]);
		expect(plan.lists.has('A')).toBe(false);
	});

	it('needs two holders: a title in one place alone has nothing to agree with', () => {
		expect(
			planWatchedSync([list('A', shared(1, { shared_watch: { watched: true, at: T1 } }))], [], NOW)
				.lists.size
		).toBe(0);
		expect(planWatchedSync([], [queue({ watched: true, watchedAt: T1 })], NOW).queue).toEqual([]);
	});

	it('ignores titles removed from a shared list', () => {
		const plan = planWatchedSync(
			[list('A', shared(1, { shared_watch: { watched: true, at: T2 }, deleted_at: T2 }))],
			[queue()],
			NOW
		);
		expect(plan.queue).toEqual([]);
	});
});

describe('planWatchedSync — season progress (#342)', () => {
	it('a newer queue progress reaches the list', () => {
		const plan = planWatchedSync(
			[list('A', shared(1, { shared_seasons: { seasons: [1], at: T1 } }))],
			[queue({ seasons: [1, 2], seasonsAt: T2 })],
			NOW
		);
		expect(plan.lists.get('A')).toEqual([{ key: 'movie:1', seasons: { value: [1, 2], at: T2 } }]);
	});

	it('a newer list progress reaches the queue, and clearing sticks', () => {
		const plan = planWatchedSync(
			[list('A', shared(1, { shared_seasons: { seasons: [], at: T2 } }))],
			[queue({ seasons: [1, 2], seasonsAt: T1 })],
			NOW
		);
		expect(plan.queue).toEqual([{ id: 7, key: 'movie:1', seasons: { value: [], at: T2 } }]);
	});

	it('plans nothing when the lists are the same set, in any order', () => {
		const plan = planWatchedSync(
			[list('A', shared(1, { shared_seasons: { seasons: [1, 2], at: T1 } }))],
			[queue({ seasons: [2, 1], seasonsAt: T2 })],
			NOW
		);
		expect(plan.queue).toEqual([]);
		expect(plan.lists.size).toBe(0);
	});

	it('on a tie the shorter list wins, so clearing sticks', () => {
		const plan = planWatchedSync(
			[list('A', shared(1, { shared_seasons: { seasons: [1, 2], at: T1 } }))],
			[queue({ seasons: [1], seasonsAt: T1 })],
			NOW
		);
		expect(plan.lists.get('A')).toEqual([{ key: 'movie:1', seasons: { value: [1], at: T1 } }]);
	});

	it('a stamped list outranks an unstamped queue row, however much the row holds', () => {
		const plan = planWatchedSync(
			[list('A', shared(1, { shared_seasons: { seasons: [1], at: T1 } }))],
			[queue({ seasons: [1, 2, 3] })],
			NOW
		);
		expect(plan.queue).toEqual([{ id: 7, key: 'movie:1', seasons: { value: [1], at: T1 } }]);
	});

	it('with nothing stamped, unions everyone once so no one’s progress is lost', () => {
		const plan = planWatchedSync(
			[
				list(
					'A',
					shared(1, {
						season_watch: {
							[BOB]: { seasons: [3], at: T1 },
							me: { seasons: [1], at: T2 }
						}
					})
				)
			],
			[queue({ seasons: [1, 2] })],
			NOW
		);
		expect(plan.queue).toEqual([{ id: 7, key: 'movie:1', seasons: { value: [1, 2, 3], at: NOW } }]);
		expect(plan.lists.get('A')).toEqual([
			{ key: 'movie:1', seasons: { value: [1, 2, 3], at: NOW, materialize: true } }
		]);
	});

	it('with nothing stamped, a queue row’s seasons are given to a list that has none', () => {
		const plan = planWatchedSync([list('A', shared(1))], [queue({ seasons: [1, 2] })], NOW);
		expect(plan.lists.get('A')).toEqual([
			{ key: 'movie:1', seasons: { value: [1, 2], at: NOW, materialize: true } }
		]);
		expect(plan.queue).toEqual([]);
	});

	it('plans nothing when there are no seasons anywhere', () => {
		const plan = planWatchedSync([list('A', shared(1))], [queue()], NOW);
		expect(plan.lists.size).toBe(0);
		expect(plan.queue).toEqual([]);
	});

	it('a seasons change leaves the watched state alone, and the reverse', () => {
		const plan = planWatchedSync(
			[
				list(
					'A',
					shared(1, {
						shared_watch: { watched: true, at: T1 },
						shared_seasons: { seasons: [1], at: T1 }
					})
				)
			],
			[queue({ watched: true, watchedAt: T3, seasons: [1, 2], seasonsAt: T2 })],
			NOW
		);
		expect(plan.lists.get('A')).toEqual([{ key: 'movie:1', seasons: { value: [1, 2], at: T2 } }]);
	});
});

describe('setQueueProgress', () => {
	beforeEach(() => {
		getItemByTmdbId.mockReset();
		setWatched.mockReset();
		updateShowProgress.mockReset();
	});

	it('updates the queue row at once when it disagrees', async () => {
		getItemByTmdbId.mockResolvedValue(makeItem({ id: 7, tmdb_id: 1, watched_at: null }));
		expect(await setQueueProgress({ tmdb_id: 1, media_type: 'movie', watched: true })).toBe(true);
		expect(setWatched).toHaveBeenCalledWith(7, true);
	});

	it("updates the row's seasons locally and reports a change", async () => {
		getItemByTmdbId.mockResolvedValue(
			makeItem({ id: 7, tmdb_id: 1, media_type: 'tv', watched_seasons: [1] })
		);
		expect(await setQueueProgress({ tmdb_id: 1, media_type: 'tv', seasons: [2, 1] })).toBe(true);
		expect(updateShowProgress).toHaveBeenCalledWith(7, [1, 2]);
	});

	it('leaves it alone when it already agrees, or when there is no row', async () => {
		getItemByTmdbId.mockResolvedValue(makeItem({ id: 7, watched_at: T1 }));
		expect(await setQueueProgress({ tmdb_id: 1, media_type: 'movie', watched: true })).toBe(false);
		getItemByTmdbId.mockResolvedValue(undefined);
		expect(await setQueueProgress({ tmdb_id: 1, media_type: 'movie', watched: true })).toBe(false);
		expect(setWatched).not.toHaveBeenCalled();
	});
});

describe('mirrorWatchedEverywhere', () => {
	let pushed: Record<string, CollectionItem[]>;
	let state: Record<string, CollectionItem[]>;
	let announced: number;

	beforeEach(() => {
		for (const m of [
			getAll,
			getItemByTmdbId,
			setWatched,
			updateShowProgress,
			getMeta,
			deleteMeta,
			isSyncEnabled,
			listCollections,
			fetchCollectionState,
			syncCollectionItems
		])
			m.mockReset();
		isSyncEnabled.mockResolvedValue(true);
		pushed = {};
		state = {};
		fetchCollectionState.mockImplementation(async (id: string) => ({
			items: state[id] ?? [],
			ballots: {}
		}));
		syncCollectionItems.mockImplementation(
			async (
				id: string,
				_dek: unknown,
				current: CollectionItem[],
				mutate: (m: CollectionItem[]) => CollectionItem[]
			) => {
				pushed[id] = mutate(current);
				return pushed[id];
			}
		);
		announced = 0;
		window.addEventListener(WATCHED_MIRRORED_EVENT, () => announced++);
	});

	it('does nothing with sync off', async () => {
		isSyncEnabled.mockResolvedValue(false);
		await mirrorWatchedEverywhere([{ tmdb_id: 1, media_type: 'movie', watched: true }]);
		expect(listCollections).not.toHaveBeenCalled();
	});

	it('sets the watched state on every shared list that has the title', async () => {
		getItemByTmdbId.mockResolvedValue(makeItem({ id: 7, tmdb_id: 1, watched_at: T1 }));
		listCollections.mockResolvedValue([coll('A'), coll('B')]);
		state.A = [shared(1)];
		state.B = [shared(9)]; // a different title: nothing to do

		await mirrorWatchedEverywhere([{ tmdb_id: 1, media_type: 'movie', watched: true }]);

		expect(pushed.A[0].shared_watch?.watched).toBe(true);
		expect(pushed.B).toBeUndefined();
		expect(setWatched).not.toHaveBeenCalled(); // the queue already says so
	});

	it('writes an unwatch the same way, so it sticks', async () => {
		getItemByTmdbId.mockResolvedValue(makeItem({ id: 7, tmdb_id: 1, watched_at: null }));
		listCollections.mockResolvedValue([coll('A')]);
		state.A = [shared(1, { shared_watch: { watched: true, at: T1 } })];

		await mirrorWatchedEverywhere([{ tmdb_id: 1, media_type: 'movie', watched: false }]);

		expect(pushed.A[0].shared_watch?.watched).toBe(false);
		expect(pushed.A[0].shared_watch!.at > T1).toBe(true);
	});

	it('does not write a list that already says the same', async () => {
		getItemByTmdbId.mockResolvedValue(makeItem({ id: 7, tmdb_id: 1, watched_at: T1 }));
		listCollections.mockResolvedValue([coll('A')]);
		state.A = [shared(1, { shared_watch: { watched: true, at: T1 } })];

		await mirrorWatchedEverywhere([{ tmdb_id: 1, media_type: 'movie', watched: true }]);

		expect(syncCollectionItems).not.toHaveBeenCalled();
	});

	it('is stamped after a state from a clock that runs ahead, so the action still wins', async () => {
		getItemByTmdbId.mockResolvedValue(makeItem({ id: 7, tmdb_id: 1, watched_at: T1 }));
		listCollections.mockResolvedValue([coll('A')]);
		const FUTURE = '2099-01-01T00:00:00.000Z';
		state.A = [shared(1, { shared_watch: { watched: false, at: FUTURE } })];

		await mirrorWatchedEverywhere([{ tmdb_id: 1, media_type: 'movie', watched: true }]);

		expect(pushed.A[0].shared_watch?.watched).toBe(true);
		expect(pushed.A[0].shared_watch!.at > FUTURE).toBe(true);
	});

	it('an unwatch of a title that old per-member marks made watched writes the new state and leaves the marks', async () => {
		getItemByTmdbId.mockResolvedValue(makeItem({ id: 7, tmdb_id: 1, watched_at: null }));
		listCollections.mockResolvedValue([coll('A')]);
		state.A = [shared(1, { watch: { [BOB]: T2 } })];

		await mirrorWatchedEverywhere([{ tmdb_id: 1, media_type: 'movie', watched: false }]);

		expect(pushed.A[0].shared_watch?.watched).toBe(false);
		// Stamped after the derived state it replaces, and the old map is untouched.
		expect(pushed.A[0].shared_watch!.at > T2).toBe(true);
		expect(pushed.A[0].watch).toEqual({ [BOB]: T2 });
	});

	it('does not write a title that old per-member marks already made watched', async () => {
		getItemByTmdbId.mockResolvedValue(makeItem({ id: 7, tmdb_id: 1, watched_at: T1 }));
		listCollections.mockResolvedValue([coll('A')]);
		state.A = [shared(1, { watch: { [BOB]: T2 } })];

		await mirrorWatchedEverywhere([{ tmdb_id: 1, media_type: 'movie', watched: true }]);

		expect(syncCollectionItems).not.toHaveBeenCalled();
	});

	it('from a shared list: updates the queue row and the OTHER lists, not the one just written', async () => {
		getItemByTmdbId.mockResolvedValue(makeItem({ id: 7, tmdb_id: 1, watched_at: null }));
		listCollections.mockResolvedValue([coll('A'), coll('B')]);
		state.B = [shared(1)];

		await mirrorWatchedEverywhere([{ tmdb_id: 1, media_type: 'movie', watched: true }], {
			exceptCollectionId: 'A'
		});

		expect(setWatched).toHaveBeenCalledWith(7, true);
		expect(fetchCollectionState).not.toHaveBeenCalledWith(
			'A',
			expect.anything(),
			expect.anything()
		);
		expect(pushed.A).toBeUndefined();
		expect(pushed.B[0].shared_watch?.watched).toBe(true);
		expect(announced).toBeGreaterThan(0);
	});

	it('still mirrors between shared lists when the title is not in the queue', async () => {
		getItemByTmdbId.mockResolvedValue(undefined);
		listCollections.mockResolvedValue([coll('A'), coll('B')]);
		state.B = [shared(1)];

		await mirrorWatchedEverywhere([{ tmdb_id: 1, media_type: 'movie', watched: true }], {
			exceptCollectionId: 'A'
		});

		expect(setWatched).not.toHaveBeenCalled();
		expect(pushed.B[0].shared_watch?.watched).toBe(true);
	});

	it('sets the season list on every list with the title', async () => {
		getItemByTmdbId.mockResolvedValue(
			makeItem({ id: 7, tmdb_id: 1, media_type: 'tv', watched_seasons: [1, 2] })
		);
		listCollections.mockResolvedValue([coll('A')]);
		state.A = [{ ...shared(1), media_type: 'tv' } as CollectionItem];

		await mirrorWatchedEverywhere([{ tmdb_id: 1, media_type: 'tv', seasons: [1, 2] }]);

		expect(pushed.A[0].shared_seasons?.seasons).toEqual([1, 2]);
		expect(pushed.A[0].shared_watch).toBeUndefined();
	});

	it('one failing list does not stop the others, and nothing throws', async () => {
		getItemByTmdbId.mockResolvedValue(makeItem({ id: 7, tmdb_id: 1, watched_at: T1 }));
		listCollections.mockResolvedValue([coll('A'), coll('B')]);
		state.A = [shared(1)];
		state.B = [shared(1)];
		syncCollectionItems.mockImplementationOnce(async () => {
			throw new Error('boom');
		});

		await expect(
			mirrorWatchedEverywhere([{ tmdb_id: 1, media_type: 'movie', watched: true }])
		).resolves.toBeUndefined();
		expect(pushed.B[0].shared_watch?.watched).toBe(true);
	});
});

describe('reconcileWatched', () => {
	let pushed: Record<string, CollectionItem[]>;

	beforeEach(() => {
		for (const m of [
			getAll,
			setWatched,
			updateShowProgress,
			getMeta,
			deleteMeta,
			isSyncEnabled,
			syncCollectionItems
		])
			m.mockReset();
		isSyncEnabled.mockResolvedValue(true);
		getMeta.mockResolvedValue(undefined);
		deleteMeta.mockResolvedValue(undefined);
		pushed = {};
		syncCollectionItems.mockImplementation(
			async (
				id: string,
				_dek: unknown,
				current: CollectionItem[],
				mutate: (m: CollectionItem[]) => CollectionItem[]
			) => {
				pushed[id] = mutate(current);
				return pushed[id];
			}
		);
	});

	const loaded = (id: string, ...items: CollectionItem[]) => ({
		collection: coll(id) as unknown as SharedCollection,
		items
	});

	it("a change another member made reaches this member's queue", async () => {
		getAll.mockResolvedValue([makeItem({ id: 7, tmdb_id: 1, watched_at: null })]);

		const changed = await reconcileWatched([
			loaded('A', shared(1, { shared_watch: { watched: true, at: T2 } }))
		]);

		expect(changed).toBe(true);
		// watched_at carries the list's time, and so does the stamp.
		expect(setWatched).toHaveBeenCalledWith(7, true, T2, T2);
		expect(syncCollectionItems).not.toHaveBeenCalled();
	});

	it('an unwatch made on a list reaches the queue, keeping its own time', async () => {
		getAll.mockResolvedValue([
			makeItem({ id: 7, tmdb_id: 1, watched_at: T1, watched_state_at: T1 })
		]);

		await reconcileWatched([loaded('A', shared(1, { shared_watch: { watched: false, at: T2 } }))]);

		expect(setWatched).toHaveBeenCalledWith(7, false, undefined, T2);
	});

	it('a change made in the queue that never reached a list is pushed to it', async () => {
		getAll.mockResolvedValue([
			makeItem({ id: 7, tmdb_id: 1, watched_at: T2, watched_state_at: T2 })
		]);

		const changed = await reconcileWatched([
			loaded('A', shared(1, { shared_watch: { watched: false, at: T1 } }))
		]);

		expect(changed).toBe(false); // the queue itself didn't change
		expect(pushed.A[0].shared_watch).toEqual({ watched: true, at: T2 });
	});

	it('writes nothing when everything already agrees', async () => {
		getAll.mockResolvedValue([
			makeItem({ id: 7, tmdb_id: 1, watched_at: T2, watched_state_at: T2 })
		]);

		const changed = await reconcileWatched([
			loaded('A', shared(1, { shared_watch: { watched: true, at: T2 } }))
		]);

		expect(changed).toBe(false);
		expect(setWatched).not.toHaveBeenCalled();
		expect(syncCollectionItems).not.toHaveBeenCalled();
	});

	it('a change reaches a second list in the same pass, through the queue', async () => {
		getAll.mockResolvedValue([makeItem({ id: 7, tmdb_id: 1, watched_at: null })]);

		await reconcileWatched([
			loaded('A', shared(1, { shared_watch: { watched: true, at: T2 } })),
			loaded('B', shared(1))
		]);

		expect(setWatched).toHaveBeenCalledWith(7, true, T2, T2);
		expect(pushed.B[0].shared_watch).toEqual({ watched: true, at: T2 });
		expect(pushed.A).toBeUndefined();
	});

	it("another member's season progress reaches the queue", async () => {
		getAll.mockResolvedValue([
			makeItem({ id: 7, tmdb_id: 1, media_type: 'tv', watched_seasons: [1] })
		]);

		await reconcileWatched([
			loaded('A', {
				...shared(1),
				media_type: 'tv',
				shared_seasons: { seasons: [1, 2], at: T2 }
			} as CollectionItem)
		]);

		expect(updateShowProgress).toHaveBeenCalledWith(7, [1, 2], T2);
	});

	it('does not overwrite a newer state that reached the list since it was loaded', async () => {
		getAll.mockResolvedValue([
			makeItem({ id: 7, tmdb_id: 1, watched_at: T2, watched_state_at: T2 })
		]);
		syncCollectionItems.mockImplementation(
			async (
				id: string,
				_dek: unknown,
				_current: CollectionItem[],
				mutate: (m: CollectionItem[]) => CollectionItem[]
			) => {
				// By the time the write is merged, someone has unwatched it, later.
				pushed[id] = mutate([shared(1, { shared_watch: { watched: false, at: T3 } })]);
				return pushed[id];
			}
		);

		await reconcileWatched([loaded('A', shared(1, { shared_watch: { watched: false, at: T1 } }))]);

		expect(pushed.A[0].shared_watch).toEqual({ watched: false, at: T3 });
	});

	it('the one-time union never overwrites seasons someone set since', async () => {
		getAll.mockResolvedValue([
			makeItem({ id: 7, tmdb_id: 1, media_type: 'tv', watched_seasons: [1, 2] })
		]);
		syncCollectionItems.mockImplementation(
			async (
				id: string,
				_dek: unknown,
				_current: CollectionItem[],
				mutate: (m: CollectionItem[]) => CollectionItem[]
			) => {
				pushed[id] = mutate([
					{
						...shared(1),
						media_type: 'tv',
						shared_seasons: { seasons: [], at: T3 }
					} as CollectionItem
				]);
				return pushed[id];
			}
		);

		await reconcileWatched([loaded('A', { ...shared(1), media_type: 'tv' } as CollectionItem)]);

		expect(pushed.A[0].shared_seasons).toEqual({ seasons: [], at: T3 });
	});

	it('a failed list write does not stop the queue from updating, and nothing throws', async () => {
		getAll.mockResolvedValue([
			makeItem({ id: 7, tmdb_id: 1, watched_at: null }),
			makeItem({ id: 8, tmdb_id: 2, watched_at: T2, watched_state_at: T2 })
		]);
		syncCollectionItems.mockRejectedValue(new Error('offline'));

		const changed = await reconcileWatched([
			loaded(
				'A',
				shared(1, { shared_watch: { watched: true, at: T2 } }),
				shared(2, { shared_watch: { watched: false, at: T1 } })
			)
		]);

		expect(changed).toBe(true);
		expect(setWatched).toHaveBeenCalledWith(7, true, T2, T2);
	});

	it('does nothing with sync off, or with no lists', async () => {
		isSyncEnabled.mockResolvedValue(false);
		expect(await reconcileWatched([loaded('A', shared(1))])).toBe(false);
		isSyncEnabled.mockResolvedValue(true);
		expect(await reconcileWatched([])).toBe(false);
		expect(getAll).not.toHaveBeenCalled();
	});

	it('clears out the bookmarks of the one-time backfill it replaced', async () => {
		getMeta.mockResolvedValue('1');
		getAll.mockResolvedValue([]);

		await reconcileWatched([loaded('A', shared(1))]);

		expect(deleteMeta).toHaveBeenCalledWith('watched_mirror_backfilled');
		expect(deleteMeta).toHaveBeenCalledWith('watched_mirror_settled');
	});
});

describe('the place inside a season (#134)', () => {
	const tv = (tmdb_id: number, over: Partial<CollectionItem> = {}) =>
		({ ...shared(tmdb_id), media_type: 'tv', ...over }) as CollectionItem;
	const key = 'tv:1';

	describe('planWatchedSync', () => {
		it('a step in the queue newer than the list reaches the list, with the queue’s stamp', () => {
			const plan = planWatchedSync(
				[list('A', tv(1, { shared_episode: { season: 1, episode: 2, at: T1 } }))],
				[queue({ key, episode: { season: 1, episode: 5 }, episodeAt: T2 })],
				NOW
			);
			expect(plan.lists.get('A')).toEqual([
				{ key, episode: { value: { season: 1, episode: 5 }, at: T2 } }
			]);
			expect(plan.queue).toEqual([]);
		});

		it('a step on a list newer than the queue reaches the queue, with the list’s stamp', () => {
			const plan = planWatchedSync(
				[list('A', tv(1, { shared_episode: { season: 2, episode: 3, at: T2 } }))],
				[queue({ key, episode: { season: 1, episode: 5 }, episodeAt: T1 })],
				NOW
			);
			expect(plan.queue).toEqual([
				{ id: 7, key, episode: { value: { season: 2, episode: 3 }, at: T2 } }
			]);
			expect(plan.lists.size).toBe(0);
		});

		it('stepping back to none is a value that wins, in both directions', () => {
			const fromQueue = planWatchedSync(
				[list('A', tv(1, { shared_episode: { season: 1, episode: 5, at: T1 } }))],
				[queue({ key, episode: null, episodeAt: T2 })],
				NOW
			);
			expect(fromQueue.lists.get('A')).toEqual([{ key, episode: { value: null, at: T2 } }]);

			const fromList = planWatchedSync(
				[list('A', tv(1, { shared_episode: { at: T2 } }))],
				[queue({ key, episode: { season: 1, episode: 5 }, episodeAt: T1 })],
				NOW
			);
			expect(fromList.queue).toEqual([{ id: 7, key, episode: { value: null, at: T2 } }]);
		});

		it('a place that reached a list never ticks over a newer one: stamps decide, not who copied', () => {
			const plan = planWatchedSync(
				[
					list('A', tv(1, { shared_episode: { season: 1, episode: 3, at: T1 } })),
					list('B', tv(1, { shared_episode: { season: 1, episode: 6, at: T3 } }))
				],
				[queue({ key, episode: { season: 1, episode: 4 }, episodeAt: T2 })],
				NOW
			);
			expect(plan.lists.get('A')).toEqual([
				{ key, episode: { value: { season: 1, episode: 6 }, at: T3 } }
			]);
			expect(plan.queue).toEqual([
				{ id: 7, key, episode: { value: { season: 1, episode: 6 }, at: T3 } }
			]);
			expect(plan.lists.get('B')).toBeUndefined();
		});

		it('on a tie, no place wins, the same answer on every client', () => {
			const plan = planWatchedSync(
				[list('A', tv(1, { shared_episode: { season: 1, episode: 4, at: T1 } }))],
				[queue({ key, episode: null, episodeAt: T1 })],
				NOW
			);
			expect(plan.lists.get('A')).toEqual([{ key, episode: { value: null, at: T1 } }]);
		});

		it('a holder with no stamp loses to one with a stamp', () => {
			const plan = planWatchedSync(
				[list('A', tv(1))],
				[queue({ key, episode: { season: 2, episode: 2 }, episodeAt: T1 })],
				NOW
			);
			expect(plan.lists.get('A')).toEqual([
				{ key, episode: { value: { season: 2, episode: 2 }, at: T1 } }
			]);
		});

		it('says nothing when nothing is stamped, or when every holder already agrees', () => {
			expect(
				planWatchedSync(
					[list('A', tv(1))],
					[queue({ key, episode: { season: 1, episode: 2 }, episodeAt: '' })],
					NOW
				).lists.size
			).toBe(0);
			// Same place, different stamps: equal values are never written.
			const agreed = planWatchedSync(
				[list('A', tv(1, { shared_episode: { season: 1, episode: 2, at: T1 } }))],
				[queue({ key, episode: { season: 1, episode: 2 }, episodeAt: T2 })],
				NOW
			);
			expect(agreed.lists.size).toBe(0);
			expect(agreed.queue).toEqual([]);
		});

		it('does not need the title to be in the queue: two lists agree on their own', () => {
			const plan = planWatchedSync(
				[
					list('A', tv(1, { shared_episode: { season: 1, episode: 2, at: T1 } })),
					list('B', tv(1, { shared_episode: { season: 1, episode: 7, at: T2 } }))
				],
				[],
				NOW
			);
			expect(plan.lists.get('A')).toEqual([
				{ key, episode: { value: { season: 1, episode: 7 }, at: T2 } }
			]);
			expect(plan.lists.get('B')).toBeUndefined();
		});

		it('is independent of the watched and seasons legs', () => {
			const plan = planWatchedSync(
				[
					list(
						'A',
						tv(1, {
							shared_watch: { watched: false, at: T2 },
							shared_seasons: { seasons: [1], at: T2 },
							shared_episode: { season: 2, episode: 2, at: T1 }
						})
					)
				],
				[
					queue({
						key,
						watched: false,
						watchedAt: T1,
						seasons: [1],
						seasonsAt: T2,
						episode: { season: 2, episode: 4 },
						episodeAt: T2
					})
				],
				NOW
			);
			expect(plan.lists.get('A')).toEqual([
				{ key, episode: { value: { season: 2, episode: 4 }, at: T2 } }
			]);
		});
	});

	describe('setQueueProgress', () => {
		beforeEach(() => {
			getItemByTmdbId.mockReset();
			setEpisodeProgress.mockReset();
			updateShowProgress.mockReset();
		});

		it('sets the row’s place locally and reports a change', async () => {
			getItemByTmdbId.mockResolvedValue(makeItem({ id: 7, tmdb_id: 1, media_type: 'tv' }));
			expect(
				await setQueueProgress({
					tmdb_id: 1,
					media_type: 'tv',
					episode: { season: 2, episode: 3 }
				})
			).toBe(true);
			expect(setEpisodeProgress).toHaveBeenCalledWith(7, 2, 3);
		});

		it('clears it for null, and leaves it alone when the row already agrees', async () => {
			getItemByTmdbId.mockResolvedValue(
				makeItem({ id: 7, tmdb_id: 1, media_type: 'tv', current_season: 2, current_episode: 3 })
			);
			expect(await setQueueProgress({ tmdb_id: 1, media_type: 'tv', episode: null })).toBe(true);
			expect(setEpisodeProgress).toHaveBeenCalledWith(7, null, null);

			setEpisodeProgress.mockClear();
			expect(
				await setQueueProgress({
					tmdb_id: 1,
					media_type: 'tv',
					episode: { season: 2, episode: 3 }
				})
			).toBe(false);
			expect(setEpisodeProgress).not.toHaveBeenCalled();
		});

		it('ticking seasons leaves the place for the stored row to say: a ticked season clears it', async () => {
			// The row as it is AFTER updateShowProgress cleared the place of the season it ticked.
			getItemByTmdbId
				.mockResolvedValueOnce(
					makeItem({ id: 7, tmdb_id: 1, media_type: 'tv', current_season: 2, current_episode: 3 })
				)
				.mockResolvedValueOnce(makeItem({ id: 7, tmdb_id: 1, media_type: 'tv' }));
			await setQueueProgress({ tmdb_id: 1, media_type: 'tv', seasons: [2], episode: null });
			expect(updateShowProgress).toHaveBeenCalledWith(7, [2]);
			expect(setEpisodeProgress).not.toHaveBeenCalled();
		});
	});

	describe('mirrorWatchedEverywhere', () => {
		let pushed: Record<string, CollectionItem[]>;
		let state: Record<string, CollectionItem[]>;

		beforeEach(() => {
			for (const m of [
				getAll,
				getItemByTmdbId,
				setEpisodeProgress,
				isSyncEnabled,
				listCollections,
				fetchCollectionState,
				syncCollectionItems
			])
				m.mockReset();
			isSyncEnabled.mockResolvedValue(true);
			pushed = {};
			state = {};
			fetchCollectionState.mockImplementation(async (id: string) => ({
				items: state[id] ?? [],
				ballots: {}
			}));
			syncCollectionItems.mockImplementation(
				async (
					id: string,
					_dek: unknown,
					current: CollectionItem[],
					mutate: (m: CollectionItem[]) => CollectionItem[]
				) => {
					pushed[id] = mutate(current);
					return pushed[id];
				}
			);
		});

		it('carries a step to every shared list with the title, stamped now', async () => {
			getItemByTmdbId.mockResolvedValue(
				makeItem({ id: 7, tmdb_id: 1, media_type: 'tv', current_season: 1, current_episode: 4 })
			);
			listCollections.mockResolvedValue([coll('A'), coll('B')]);
			state.A = [tv(1)];
			state.B = [tv(9)];

			await mirrorWatchedEverywhere([
				{ tmdb_id: 1, media_type: 'tv', episode: { season: 1, episode: 4 } }
			]);

			expect(pushed.A[0].shared_episode).toMatchObject({ season: 1, episode: 4 });
			expect(pushed.B).toBeUndefined();
			expect(setEpisodeProgress).not.toHaveBeenCalled(); // the queue already says so
		});

		it('carries stepping back as a stamped none, after the place it replaces', async () => {
			getItemByTmdbId.mockResolvedValue(makeItem({ id: 7, tmdb_id: 1, media_type: 'tv' }));
			listCollections.mockResolvedValue([coll('A')]);
			const FUTURE = '2099-01-01T00:00:00.000Z';
			state.A = [tv(1, { shared_episode: { season: 1, episode: 4, at: FUTURE } })];

			await mirrorWatchedEverywhere([{ tmdb_id: 1, media_type: 'tv', episode: null }]);

			const written = pushed.A[0].shared_episode!;
			expect(written.season).toBeUndefined();
			expect(written.at > FUTURE).toBe(true);
		});

		it('does not write a list that already says the same', async () => {
			getItemByTmdbId.mockResolvedValue(makeItem({ id: 7, tmdb_id: 1, media_type: 'tv' }));
			listCollections.mockResolvedValue([coll('A')]);
			state.A = [tv(1, { shared_episode: { season: 1, episode: 4, at: T1 } })];

			await mirrorWatchedEverywhere([
				{ tmdb_id: 1, media_type: 'tv', episode: { season: 1, episode: 4 } }
			]);

			expect(syncCollectionItems).not.toHaveBeenCalled();
		});

		it('from a shared list: sets the queue row and the OTHER lists, not the one just written', async () => {
			getItemByTmdbId.mockResolvedValue(makeItem({ id: 7, tmdb_id: 1, media_type: 'tv' }));
			listCollections.mockResolvedValue([coll('A'), coll('B')]);
			state.B = [tv(1)];

			await mirrorWatchedEverywhere(
				[{ tmdb_id: 1, media_type: 'tv', episode: { season: 2, episode: 2 } }],
				{ exceptCollectionId: 'A' }
			);

			expect(setEpisodeProgress).toHaveBeenCalledWith(7, 2, 2);
			expect(pushed.A).toBeUndefined();
			expect(pushed.B[0].shared_episode).toMatchObject({ season: 2, episode: 2 });
		});

		it('a season ticked on another list clears the place it sat in, on this one too', async () => {
			getItemByTmdbId.mockResolvedValue(
				makeItem({ id: 7, tmdb_id: 1, media_type: 'tv', watched_seasons: [2] })
			);
			listCollections.mockResolvedValue([coll('B')]);
			state.B = [tv(1, { shared_episode: { season: 2, episode: 3, at: T2 } })];

			await mirrorWatchedEverywhere([{ tmdb_id: 1, media_type: 'tv', seasons: [2] }]);

			expect(pushed.B[0].shared_seasons?.seasons).toEqual([2]);
			expect(pushed.B[0].shared_episode!.season).toBeUndefined();
			expect(pushed.B[0].shared_episode!.at > T2).toBe(true);
		});
	});

	describe('reconcileWatched', () => {
		let pushed: Record<string, CollectionItem[]>;

		beforeEach(() => {
			for (const m of [
				getAll,
				setEpisodeProgress,
				getMeta,
				deleteMeta,
				isSyncEnabled,
				syncCollectionItems
			])
				m.mockReset();
			isSyncEnabled.mockResolvedValue(true);
			getMeta.mockResolvedValue(undefined);
			deleteMeta.mockResolvedValue(undefined);
			pushed = {};
			syncCollectionItems.mockImplementation(
				async (
					id: string,
					_dek: unknown,
					current: CollectionItem[],
					mutate: (m: CollectionItem[]) => CollectionItem[]
				) => {
					pushed[id] = mutate(current);
					return pushed[id];
				}
			);
		});

		const loaded = (id: string, ...items: CollectionItem[]) => ({
			collection: coll(id) as unknown as SharedCollection,
			items
		});

		it("another member's step reaches the queue, with the list's stamp", async () => {
			getAll.mockResolvedValue([makeItem({ id: 7, tmdb_id: 1, media_type: 'tv' })]);

			const changed = await reconcileWatched([
				loaded('A', tv(1, { shared_episode: { season: 1, episode: 3, at: T2 } }))
			]);

			expect(changed).toBe(true);
			expect(setEpisodeProgress).toHaveBeenCalledWith(7, 1, 3, T2);
		});

		it('another member stepping back to none clears the queue’s place', async () => {
			getAll.mockResolvedValue([
				makeItem({
					id: 7,
					tmdb_id: 1,
					media_type: 'tv',
					current_season: 1,
					current_episode: 3,
					current_episode_at: T1
				})
			]);

			await reconcileWatched([loaded('A', tv(1, { shared_episode: { at: T2 } }))]);

			expect(setEpisodeProgress).toHaveBeenCalledWith(7, null, null, T2);
		});

		it('a step made in the queue that never reached a list is pushed to it', async () => {
			getAll.mockResolvedValue([
				makeItem({
					id: 7,
					tmdb_id: 1,
					media_type: 'tv',
					current_season: 1,
					current_episode: 6,
					current_episode_at: T2
				})
			]);

			const changed = await reconcileWatched([
				loaded('A', tv(1, { shared_episode: { season: 1, episode: 2, at: T1 } }))
			]);

			expect(changed).toBe(false);
			expect(pushed.A[0].shared_episode).toEqual({ season: 1, episode: 6, at: T2 });
		});

		it('a place saved before it had a stamp is dated by its row’s last edit', async () => {
			getAll.mockResolvedValue([
				makeItem({
					id: 7,
					tmdb_id: 1,
					media_type: 'tv',
					current_season: 1,
					current_episode: 6,
					updated_at: T2
				})
			]);

			await reconcileWatched([loaded('A', tv(1))]);

			expect(pushed.A[0].shared_episode).toEqual({ season: 1, episode: 6, at: T2 });
		});

		it('writes nothing when everything already agrees', async () => {
			getAll.mockResolvedValue([
				makeItem({
					id: 7,
					tmdb_id: 1,
					media_type: 'tv',
					current_season: 1,
					current_episode: 6,
					current_episode_at: T2
				})
			]);

			const changed = await reconcileWatched([
				loaded('A', tv(1, { shared_episode: { season: 1, episode: 6, at: T2 } }))
			]);

			expect(changed).toBe(false);
			expect(setEpisodeProgress).not.toHaveBeenCalled();
			expect(syncCollectionItems).not.toHaveBeenCalled();
		});

		it('does not overwrite a newer place that reached the list since it was loaded', async () => {
			getAll.mockResolvedValue([
				makeItem({
					id: 7,
					tmdb_id: 1,
					media_type: 'tv',
					current_season: 1,
					current_episode: 6,
					current_episode_at: T2
				})
			]);
			syncCollectionItems.mockImplementation(
				async (
					id: string,
					_dek: unknown,
					_current: CollectionItem[],
					mutate: (m: CollectionItem[]) => CollectionItem[]
				) => {
					pushed[id] = mutate([tv(1, { shared_episode: { season: 1, episode: 9, at: T3 } })]);
					return pushed[id];
				}
			);

			await reconcileWatched([
				loaded('A', tv(1, { shared_episode: { season: 1, episode: 2, at: T1 } }))
			]);

			expect(pushed.A[0].shared_episode).toEqual({ season: 1, episode: 9, at: T3 });
		});
	});
});
