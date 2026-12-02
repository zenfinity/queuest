import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { WatchlistItem } from './types';
import type { CollectionItem } from './collection-sync';
import { makeItem } from './test-fixtures';

const getAll = vi.fn();
const getItemByTmdbId = vi.fn();
const setWatched = vi.fn();
const getMeta = vi.fn();
const setMeta = vi.fn();
vi.mock('./db', () => ({
	getAll: (...a: unknown[]) => getAll(...a),
	getItemByTmdbId: (...a: unknown[]) => getItemByTmdbId(...a),
	setWatched: (...a: unknown[]) => setWatched(...a),
	getMeta: (...a: unknown[]) => getMeta(...a),
	setMeta: (...a: unknown[]) => setMeta(...a)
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
	setQueueWatched,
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
		expect(plan).toEqual({ setShared: [], clearShared: [], setPersonal: [] });
	});

	it("only ever plans my own entry — someone else's mark is not a disagreement", () => {
		const plan = planWatchedSync(
			[shared(1, { watch: { [BOB]: T1 } })],
			[{ key: 'movie:1', id: 7, watched_at: null }],
			ME,
			'mirror'
		);
		expect(plan).toEqual({ setShared: [], clearShared: [], setPersonal: [] });
	});

	it('skips titles I have no personal record of, and removed shared titles', () => {
		const plan = planWatchedSync(
			[shared(1), shared(2, { deleted_at: T1 })],
			[{ key: 'movie:2', id: 8, watched_at: T1 }],
			ME,
			'mirror'
		);
		expect(plan).toEqual({ setShared: [], clearShared: [], setPersonal: [] });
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
		const row = makeItem({ id: 7, tmdb_id: 1, watched_at: null });
		getItemByTmdbId
			.mockResolvedValueOnce(row)
			.mockResolvedValue({ ...row, watched_at: T1 } as WatchlistItem);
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

describe('setQueueWatched', () => {
	beforeEach(() => {
		getItemByTmdbId.mockReset();
		setWatched.mockReset();
	});

	it('updates the queue row at once when it disagrees', async () => {
		getItemByTmdbId.mockResolvedValue(makeItem({ id: 7, tmdb_id: 1, watched_at: null }));
		expect(await setQueueWatched({ tmdb_id: 1, media_type: 'movie', watched: true })).toBe(true);
		expect(setWatched).toHaveBeenCalledWith(7, true);
	});

	it('leaves it alone when it already agrees, or when there is no row', async () => {
		getItemByTmdbId.mockResolvedValue(makeItem({ id: 7, watched_at: T1 }));
		expect(await setQueueWatched({ tmdb_id: 1, media_type: 'movie', watched: true })).toBe(false);
		getItemByTmdbId.mockResolvedValue(undefined);
		expect(await setQueueWatched({ tmdb_id: 1, media_type: 'movie', watched: true })).toBe(false);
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
			isSyncEnabled,
			getMyAccountId,
			syncCollectionItems
		])
			m.mockReset();
		isSyncEnabled.mockResolvedValue(true);
		getMyAccountId.mockResolvedValue(ME);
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
