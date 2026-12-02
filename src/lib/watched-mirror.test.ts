import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { WatchlistItem } from './types';
import type { CollectionItem } from './collection-sync';
import { makeItem } from './test-fixtures';

const getAll = vi.fn();
const getItemByTmdbId = vi.fn();
const setWatched = vi.fn();
const updateShowProgress = vi.fn();
const getMeta = vi.fn();
const setMeta = vi.fn();
const deleteMeta = vi.fn();
vi.mock('./db', () => ({
	getAll: (...a: unknown[]) => getAll(...a),
	getItemByTmdbId: (...a: unknown[]) => getItemByTmdbId(...a),
	setWatched: (...a: unknown[]) => setWatched(...a),
	updateShowProgress: (...a: unknown[]) => updateShowProgress(...a),
	getMeta: (...a: unknown[]) => getMeta(...a),
	setMeta: (...a: unknown[]) => setMeta(...a),
	deleteMeta: (...a: unknown[]) => deleteMeta(...a)
}));

const isSyncEnabled = vi.fn();
vi.mock('./sync', () => ({ isSyncEnabled: (...a: unknown[]) => isSyncEnabled(...a) }));
vi.mock('./crypto', () => ({ importDek: async () => 'dek' }));

const listCollections = vi.fn();
const getMyAccountId = vi.fn();
vi.mock('./collection-actions', () => ({
	listCollections: (...a: unknown[]) => listCollections(...a),
	getMyAccountId: (...a: unknown[]) => getMyAccountId(...a),
	openCollectionKey: async () => 'wrapped-open'
}));

const fetchCollectionState = vi.fn();
const syncCollectionItems = vi.fn();
vi.mock('./collection-sync', () => ({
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

const ME = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BOB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const T1 = '2026-08-01T00:00:00.000Z';
const T2 = '2026-08-02T00:00:00.000Z';

function shared(tmdb_id: number, over: Partial<CollectionItem> = {}): CollectionItem {
	const { id: _id, ...rest } = makeItem({ tmdb_id, media_type: 'movie' });
	return { ...rest, ...over } as CollectionItem;
}
const coll = (id: string) => ({ id, wrappedKey: 'w', memberDekVersion: 1 });

describe('planWatchedSync', () => {
	it('mirror: sets my entry on a shared list when my queue says watched', () => {
		const plan = planWatchedSync(
			[shared(1)],
			[{ key: 'movie:1', id: 7, watched_at: T1 }],
			ME,
			'mirror'
		);
		expect(plan.setShared).toEqual([{ key: 'movie:1', at: T1 }]);
		expect(plan.clearShared).toEqual([]);
	});

	it('mirror: the queue wins, so Unwatch clears my shared entry and sticks', () => {
		const plan = planWatchedSync(
			[shared(1, { watch: { [ME]: T1 } })],
			[{ key: 'movie:1', id: 7, watched_at: null }],
			ME,
			'mirror'
		);
		expect(plan.clearShared).toEqual(['movie:1']);
		expect(plan.setPersonal).toEqual([]);
	});

	it('backfill: watched wins in both directions, and never clears anything', () => {
		const plan = planWatchedSync(
			[shared(1, { watch: { [ME]: T2 } }), shared(2)],
			[
				{ key: 'movie:1', id: 7, watched_at: null },
				{ key: 'movie:2', id: 8, watched_at: T1 }
			],
			ME,
			'backfill'
		);
		expect(plan.setPersonal).toEqual([{ id: 7, key: 'movie:1', at: T2 }]);
		expect(plan.setShared).toEqual([{ key: 'movie:2', at: T1 }]);
		expect(plan.clearShared).toEqual([]);
	});

	it('does nothing where the two already agree', () => {
		const plan = planWatchedSync(
			[shared(1, { watch: { [ME]: T1 } }), shared(2)],
			[
				{ key: 'movie:1', id: 7, watched_at: T2 },
				{ key: 'movie:2', id: 8, watched_at: null }
			],
			ME,
			'mirror'
		);
		expect(plan).toEqual({ setShared: [], clearShared: [], setPersonal: [], setSeasons: [] });
	});

	it("only ever plans my own entry — someone else's mark is not a disagreement", () => {
		const plan = planWatchedSync(
			[shared(1, { watch: { [BOB]: T1 } })],
			[{ key: 'movie:1', id: 7, watched_at: null }],
			ME,
			'mirror'
		);
		expect(plan).toEqual({ setShared: [], clearShared: [], setPersonal: [], setSeasons: [] });
	});

	it('skips titles I have no personal record of, and removed shared titles', () => {
		const plan = planWatchedSync(
			[shared(1), shared(2, { deleted_at: T1 })],
			[{ key: 'movie:2', id: 8, watched_at: T1 }],
			ME,
			'mirror'
		);
		expect(plan).toEqual({ setShared: [], clearShared: [], setPersonal: [], setSeasons: [] });
	});
});

describe('an explicit action beats the one-time backfill', () => {
	const NOW = '2026-09-01T00:00:00.000Z';

	beforeEach(() => {
		for (const m of [
			getAll,
			setWatched,
			getMeta,
			setMeta,
			deleteMeta,
			isSyncEnabled,
			getMyAccountId
		])
			m.mockReset();
		isSyncEnabled.mockResolvedValue(true);
		getMyAccountId.mockResolvedValue(ME);
		deleteMeta.mockResolvedValue(undefined);
		setMeta.mockResolvedValue(undefined);
	});

	it('plans a settled title as a plain mirror even in backfill mode: the queue wins', () => {
		const plan = planWatchedSync(
			[shared(1, { watch: { [ME]: T1 } }), shared(2, { watch: { [ME]: T1 } })],
			[
				{ key: 'movie:1', id: 7, watched_at: null },
				{ key: 'movie:2', id: 8, watched_at: null }
			],
			ME,
			'backfill',
			NOW,
			new Set(['movie:1'])
		);
		// movie:1 was acted on: Unwatch sticks. movie:2 is old divergence: watched wins.
		expect(plan.clearShared).toEqual(['movie:1']);
		expect(plan.setPersonal).toEqual([{ id: 8, key: 'movie:2', at: T1 }]);
	});

	it('records a title the person acts on while the backfill is pending, and stops once it is done', async () => {
		for (const m of [getItemByTmdbId, setWatched, getMeta, setMeta]) m.mockReset();
		getItemByTmdbId.mockResolvedValue(makeItem({ id: 7, tmdb_id: 1, watched_at: T1 }));

		getMeta.mockResolvedValue(undefined);
		await setQueueProgress({ tmdb_id: 1, media_type: 'movie', watched: true });
		expect(setMeta).toHaveBeenCalledWith('watched_mirror_settled', JSON.stringify(['movie:1']));

		setMeta.mockClear();
		getMeta.mockResolvedValue('1'); // backfill done
		await setQueueProgress({ tmdb_id: 1, media_type: 'movie', watched: true });
		expect(setMeta).not.toHaveBeenCalled();
	});

	it('reconcile: an Unwatch made before the backfill finished is not undone by it', async () => {
		getMeta.mockImplementation(async (key: string) =>
			key === 'watched_mirror_settled' ? JSON.stringify(['movie:1']) : undefined
		);
		getAll.mockResolvedValue([makeItem({ id: 7, tmdb_id: 1, watched_at: null })]);
		const pushed: Record<string, CollectionItem[]> = {};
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

		const changed = await reconcileWatched(
			[{ collection: coll('A') as never, items: [shared(1, { watch: { [ME]: T1 } })] }],
			{ complete: true }
		);

		expect(changed).toBe(false);
		expect(setWatched).not.toHaveBeenCalled(); // the queue stays unwatched
		expect(pushed.A[0].watch?.[ME]).toBeUndefined(); // and the stale shared mark is cleared
		// The backfill is then complete, and the bookkeeping for it goes away.
		expect(setMeta).toHaveBeenCalledWith('watched_mirror_backfilled', '1');
		expect(deleteMeta).toHaveBeenCalledWith('watched_mirror_settled');
	});
});

describe('planWatchedSync — season progress (#329)', () => {
	const NOW = '2026-09-01T00:00:00.000Z';

	it('sets my shared entry from my queue progress when they differ', () => {
		const plan = planWatchedSync(
			[shared(1, { media_type: 'tv' })],
			[{ key: 'tv:1', id: 7, watched_at: null, seasons: [2, 1] }],
			ME,
			'mirror',
			NOW
		);
		expect(plan.setSeasons).toEqual([{ key: 'tv:1', seasons: [1, 2], at: NOW }]);
	});

	it('does nothing when my entry already matches, whatever the order', () => {
		const plan = planWatchedSync(
			[shared(1, { media_type: 'tv', season_watch: { [ME]: { seasons: [1, 2], at: T1 } } })],
			[{ key: 'tv:1', id: 7, watched_at: null, seasons: [2, 1] }],
			ME,
			'mirror',
			NOW
		);
		expect(plan.setSeasons).toEqual([]);
	});

	it('the queue wins: clearing seasons there clears my shared entry', () => {
		const plan = planWatchedSync(
			[shared(1, { media_type: 'tv', season_watch: { [ME]: { seasons: [1, 2], at: T1 } } })],
			[{ key: 'tv:1', id: 7, watched_at: null, seasons: [] }],
			ME,
			'mirror',
			NOW
		);
		expect(plan.setSeasons).toEqual([{ key: 'tv:1', seasons: [], at: NOW }]);
	});

	it("never plans another member's entry, and ignores a mark that doesn't carry seasons", () => {
		const bobOnly = shared(1, {
			media_type: 'tv',
			season_watch: { [BOB]: { seasons: [3], at: T1 } }
		});
		expect(
			planWatchedSync(
				[bobOnly],
				[{ key: 'tv:1', watched_at: null, seasons: [] }],
				ME,
				'mirror',
				NOW
			).setSeasons
		).toEqual([]);
		expect(
			planWatchedSync(
				[shared(1, { media_type: 'tv' })],
				[{ key: 'tv:1', watched_at: T1 }],
				ME,
				'mirror',
				NOW
			).setSeasons
		).toEqual([]);
	});

	it('a season-only mark leaves the watched marks alone', () => {
		const plan = planWatchedSync(
			[shared(1, { media_type: 'tv', watch: { [ME]: T1 } })],
			[{ key: 'tv:1', seasons: [1] }],
			ME,
			'mirror',
			NOW
		);
		expect(plan.clearShared).toEqual([]);
		expect(plan.setShared).toEqual([]);
		expect(plan.setSeasons).toHaveLength(1);
	});
});

describe('mirroring season progress (#329)', () => {
	let pushed: Record<string, CollectionItem[]>;
	let state: Record<string, CollectionItem[]>;

	beforeEach(() => {
		for (const m of [
			getAll,
			getItemByTmdbId,
			setWatched,
			updateShowProgress,
			getMeta,
			setMeta,
			deleteMeta,
			isSyncEnabled,
			listCollections,
			getMyAccountId,
			fetchCollectionState,
			syncCollectionItems
		])
			m.mockReset();
		isSyncEnabled.mockResolvedValue(true);
		getMyAccountId.mockResolvedValue(ME);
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

	it('writes my queue seasons as my season_watch entry on every list with the title', async () => {
		const row = makeItem({ id: 7, tmdb_id: 1, media_type: 'tv', watched_seasons: [1, 2] });
		getItemByTmdbId.mockResolvedValue(row);
		listCollections.mockResolvedValue([coll('A'), coll('B')]);
		state.A = [shared(1, { media_type: 'tv', season_watch: { [BOB]: { seasons: [3], at: T1 } } })];
		state.B = [shared(1, { media_type: 'tv' })];

		await mirrorWatchedEverywhere([{ tmdb_id: 1, media_type: 'tv', seasons: [1, 2] }]);

		expect(pushed.A[0].season_watch?.[ME]?.seasons).toEqual([1, 2]);
		expect(pushed.A[0].season_watch?.[BOB]).toEqual({ seasons: [3], at: T1 }); // untouched
		expect(pushed.B[0].season_watch?.[ME]?.seasons).toEqual([1, 2]);
	});

	it("from a shared list: updates the queue row's seasons, and the other lists but not this one", async () => {
		let row: WatchlistItem = makeItem({
			id: 7,
			tmdb_id: 1,
			media_type: 'tv',
			watched_seasons: []
		});
		getItemByTmdbId.mockImplementation(async () => row);
		updateShowProgress.mockImplementation(async (_id: number, seasons: number[]) => {
			row = { ...row, watched_seasons: seasons };
		});
		listCollections.mockResolvedValue([coll('A'), coll('B')]);
		state.A = [shared(1, { media_type: 'tv' })];
		state.B = [shared(1, { media_type: 'tv' })];

		await mirrorWatchedEverywhere([{ tmdb_id: 1, media_type: 'tv', seasons: [2] }], {
			exceptCollectionId: 'A'
		});

		expect(updateShowProgress).toHaveBeenCalledWith(7, [2]);
		expect(pushed.A).toBeUndefined();
		expect(pushed.B[0].season_watch?.[ME]?.seasons).toEqual([2]);
	});

	it('a title that is only on shared lists keeps its progress there', async () => {
		getItemByTmdbId.mockResolvedValue(undefined);
		listCollections.mockResolvedValue([coll('B')]);
		state.B = [shared(1, { media_type: 'tv' })];

		await mirrorWatchedEverywhere([{ tmdb_id: 1, media_type: 'tv', seasons: [1] }]);

		expect(updateShowProgress).not.toHaveBeenCalled();
		expect(pushed.B[0].season_watch?.[ME]?.seasons).toEqual([1]);
	});

	it("setQueueProgress updates the queue row's seasons locally and reports a change", async () => {
		getItemByTmdbId.mockResolvedValue(makeItem({ id: 7, media_type: 'tv', watched_seasons: [1] }));
		expect(await setQueueProgress({ tmdb_id: 1, media_type: 'tv', seasons: [1, 2] })).toBe(true);
		expect(updateShowProgress).toHaveBeenCalledWith(7, [1, 2]);
		updateShowProgress.mockClear();
		expect(await setQueueProgress({ tmdb_id: 1, media_type: 'tv', seasons: [1] })).toBe(false);
		expect(updateShowProgress).not.toHaveBeenCalled();
	});

	it('reconcile pushes queue progress to a list that has none, with no backfill needed', async () => {
		getMeta.mockResolvedValue('1');
		getAll.mockResolvedValue([
			makeItem({ id: 7, tmdb_id: 1, media_type: 'tv', watched_seasons: [1] })
		]);

		await reconcileWatched(
			[{ collection: coll('A') as never, items: [shared(1, { media_type: 'tv' })] }],
			{ complete: true }
		);

		expect(pushed.A[0].season_watch?.[ME]?.seasons).toEqual([1]);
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
			getMeta,
			setMeta,
			deleteMeta,
			isSyncEnabled,
			listCollections,
			getMyAccountId,
			fetchCollectionState,
			syncCollectionItems
		])
			m.mockReset();
		isSyncEnabled.mockResolvedValue(true);
		getMyAccountId.mockResolvedValue(ME);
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
		window.addEventListener(WATCHED_MIRRORED_EVENT, () => announced++, { once: false });
	});

	it('does nothing with sync off', async () => {
		isSyncEnabled.mockResolvedValue(false);
		await mirrorWatchedEverywhere([{ tmdb_id: 1, media_type: 'movie', watched: true }]);
		expect(listCollections).not.toHaveBeenCalled();
	});

	it('pushes my watched mark to every shared list that has the title, touching only mine', async () => {
		const row = makeItem({ id: 7, tmdb_id: 1, watched_at: T1 });
		getItemByTmdbId.mockResolvedValue(row);
		listCollections.mockResolvedValue([coll('A'), coll('B')]);
		state.A = [shared(1, { watch: { [BOB]: T2 } })];
		state.B = [shared(9)]; // different title: nothing to do

		await mirrorWatchedEverywhere([{ tmdb_id: 1, media_type: 'movie', watched: true }]);

		expect(pushed.A[0].watch).toEqual({ [BOB]: T2, [ME]: T1 });
		expect(pushed.B).toBeUndefined();
		expect(setWatched).not.toHaveBeenCalled(); // queue already right
		expect(announced).toBeGreaterThan(0);
	});

	it('clears my entry when the title was unwatched', async () => {
		getItemByTmdbId.mockResolvedValue(makeItem({ id: 7, tmdb_id: 1, watched_at: null }));
		listCollections.mockResolvedValue([coll('A')]);
		state.A = [shared(1, { watch: { [ME]: T1, [BOB]: T2 } })];

		await mirrorWatchedEverywhere([{ tmdb_id: 1, media_type: 'movie', watched: false }]);

		expect(pushed.A[0].watch).toEqual({ [BOB]: T2 });
	});

	it('from a shared list: updates the queue row and the OTHER lists, not the one just written', async () => {
		let row: WatchlistItem = makeItem({ id: 7, tmdb_id: 1, watched_at: null });
		getItemByTmdbId.mockImplementation(async () => row);
		setWatched.mockImplementation(async (_id: number, watched: boolean) => {
			row = { ...row, watched_at: watched ? T1 : null };
		});
		listCollections.mockResolvedValue([coll('A'), coll('B')]);
		state.A = [shared(1)];
		state.B = [shared(1)];

		await mirrorWatchedEverywhere([{ tmdb_id: 1, media_type: 'movie', watched: true }], {
			exceptCollectionId: 'A'
		});

		expect(setWatched).toHaveBeenCalledWith(7, true);
		expect(pushed.A).toBeUndefined();
		expect(pushed.B[0].watch?.[ME]).toBe(T1);
	});

	it('still mirrors between shared lists when the title is not in the queue', async () => {
		getItemByTmdbId.mockResolvedValue(undefined);
		listCollections.mockResolvedValue([coll('B')]);
		state.B = [shared(1)];

		await mirrorWatchedEverywhere([{ tmdb_id: 1, media_type: 'movie', watched: true }]);

		expect(setWatched).not.toHaveBeenCalled();
		expect(pushed.B[0].watch?.[ME]).toBeTruthy();
	});

	it('one failing list does not stop the others, and nothing throws', async () => {
		getItemByTmdbId.mockResolvedValue(makeItem({ id: 7, tmdb_id: 1, watched_at: T1 }));
		listCollections.mockResolvedValue([coll('A'), coll('B')]);
		fetchCollectionState.mockImplementation(async (id: string) => {
			if (id === 'A') throw new Error('stale key');
			return { items: [shared(1)], ballots: {} };
		});

		await expect(
			mirrorWatchedEverywhere([{ tmdb_id: 1, media_type: 'movie', watched: true }])
		).resolves.toBeUndefined();
		expect(pushed.B[0].watch?.[ME]).toBe(T1);
	});
});

describe('setQueueProgress', () => {
	beforeEach(() => {
		getItemByTmdbId.mockReset();
		setWatched.mockReset();
	});

	it('updates the queue row at once when it disagrees', async () => {
		getItemByTmdbId.mockResolvedValue(makeItem({ id: 7, tmdb_id: 1, watched_at: null }));
		expect(await setQueueProgress({ tmdb_id: 1, media_type: 'movie', watched: true })).toBe(true);
		expect(setWatched).toHaveBeenCalledWith(7, true);
	});

	it('leaves it alone when it already agrees, or when there is no row', async () => {
		getItemByTmdbId.mockResolvedValue(makeItem({ id: 7, watched_at: T1 }));
		expect(await setQueueProgress({ tmdb_id: 1, media_type: 'movie', watched: true })).toBe(false);
		getItemByTmdbId.mockResolvedValue(undefined);
		expect(await setQueueProgress({ tmdb_id: 1, media_type: 'movie', watched: true })).toBe(false);
		expect(setWatched).not.toHaveBeenCalled();
	});
});

describe('reconcileWatched', () => {
	let pushed: Record<string, CollectionItem[]>;

	beforeEach(() => {
		for (const m of [
			getAll,
			setWatched,
			getMeta,
			setMeta,
			deleteMeta,
			isSyncEnabled,
			getMyAccountId,
			syncCollectionItems
		])
			m.mockReset();
		isSyncEnabled.mockResolvedValue(true);
		getMyAccountId.mockResolvedValue(ME);
		deleteMeta.mockResolvedValue(undefined);
		setMeta.mockResolvedValue(undefined);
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

	it('first run is the watched-wins backfill: a mark made only on a shared list reaches the queue', async () => {
		getMeta.mockResolvedValue(undefined);
		getAll.mockResolvedValue([makeItem({ id: 7, tmdb_id: 1, watched_at: null })]);

		const changed = await reconcileWatched(
			[{ collection: coll('A') as never, items: [shared(1, { watch: { [ME]: T2 } })] }],
			{ complete: true }
		);

		expect(changed).toBe(true);
		expect(setWatched).toHaveBeenCalledWith(7, true, T2);
		expect(pushed.A).toBeUndefined(); // nothing to write back: it was already marked there
		expect(setMeta).toHaveBeenCalledWith('watched_mirror_backfilled', '1');
	});

	it('first run also pushes a queue-only mark out to the shared list', async () => {
		getMeta.mockResolvedValue(undefined);
		getAll.mockResolvedValue([makeItem({ id: 7, tmdb_id: 1, watched_at: T1 })]);

		await reconcileWatched([{ collection: coll('A') as never, items: [shared(1)] }], {
			complete: true
		});

		expect(pushed.A[0].watch?.[ME]).toBe(T1);
	});

	it('after the backfill the queue wins: a stale shared mark is cleared, not copied back', async () => {
		getMeta.mockResolvedValue('1');
		getAll.mockResolvedValue([makeItem({ id: 7, tmdb_id: 1, watched_at: null })]);

		const changed = await reconcileWatched(
			[{ collection: coll('A') as never, items: [shared(1, { watch: { [ME]: T1 } })] }],
			{ complete: true }
		);

		expect(changed).toBe(false);
		expect(setWatched).not.toHaveBeenCalled();
		expect(pushed.A[0].watch?.[ME]).toBeUndefined();
		expect(setMeta).not.toHaveBeenCalled();
	});

	it('does not record the backfill as done when a list could not be loaded', async () => {
		getMeta.mockResolvedValue(undefined);
		getAll.mockResolvedValue([]);

		await reconcileWatched([{ collection: coll('A') as never, items: [] }], { complete: false });

		expect(setMeta).not.toHaveBeenCalled();
	});

	it('does not record the backfill as done when a push failed', async () => {
		getMeta.mockResolvedValue(undefined);
		getAll.mockResolvedValue([makeItem({ id: 7, tmdb_id: 1, watched_at: T1 })]);
		syncCollectionItems.mockRejectedValue(new Error('offline'));

		await reconcileWatched([{ collection: coll('A') as never, items: [shared(1)] }], {
			complete: true
		});

		expect(setMeta).not.toHaveBeenCalled();
	});

	it('carries a backfilled queue mark across to a second list in the same pass', async () => {
		getMeta.mockResolvedValue(undefined);
		getAll.mockResolvedValue([makeItem({ id: 7, tmdb_id: 1, watched_at: null })]);

		await reconcileWatched(
			[
				{ collection: coll('A') as never, items: [shared(1, { watch: { [ME]: T2 } })] },
				{ collection: coll('B') as never, items: [shared(1)] }
			],
			{ complete: true }
		);

		expect(setWatched).toHaveBeenCalledTimes(1);
		expect(pushed.B[0].watch?.[ME]).toBe(T2);
	});
});
