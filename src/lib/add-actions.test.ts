import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SearchResult } from './types';
import { makeItem } from './test-fixtures';

const addItem = vi.fn();
const addQueueTag = vi.fn();
const getItemByTmdbId = vi.fn();
const reviveItem = vi.fn();
const addItemsToSharedCollection = vi.fn();
const recordActivity = vi.fn();

vi.mock('./db', () => ({
	addItem: (...args: unknown[]) => addItem(...args),
	addQueueTag: (...args: unknown[]) => addQueueTag(...args),
	getItemByTmdbId: (...args: unknown[]) => getItemByTmdbId(...args),
	reviveItem: (...args: unknown[]) => reviveItem(...args),
	nowIso: () => '2024-01-01T00:00:00.000Z'
}));
vi.mock('./activity-log', () => ({
	recordActivity: (...args: unknown[]) => recordActivity(...args)
}));
vi.mock('./collection-actions', () => ({
	addItemsToSharedCollection: (...args: unknown[]) => addItemsToSharedCollection(...args)
}));

const {
	addSearchResultToQueue,
	addSearchResultToList,
	isDestinationEmpty,
	resolveAddDestination,
	isAddToDestination,
	addHrefForList,
	addHrefForSharedList,
	listsHrefForList,
	listsHrefForSharedList,
	wantsSearchFocus,
	opensAddForSearch
} = await import('./add-actions');

function makeResult(overrides: Partial<SearchResult> = {}): SearchResult {
	return {
		id: 100,
		media_type: 'movie',
		title: 'Arrival',
		poster_path: null,
		overview: '',
		year: '2016',
		providers: [],
		rentable: false,
		runtime_minutes: 116,
		seasons: [],
		release: null,
		genres: [],
		cast: [],
		director: null,
		director_id: null,
		creator: null,
		imdb_id: null,
		backdrop_path: null,
		...overrides
	};
}

function makeDeps() {
	const state = {
		adding: new Set<number>(),
		added: new Set<number>(),
		errors: new Map<number, string>()
	};
	const deps = {
		setAdding: (id: number, isAdding: boolean) => {
			const next = new Set(state.adding);
			if (isAdding) next.add(id);
			else next.delete(id);
			state.adding = next;
		},
		setAdded: (id: number, isAdded: boolean) => {
			const next = new Set(state.added);
			if (isAdded) next.add(id);
			else next.delete(id);
			state.added = next;
		},
		setError: (id: number, message: string) => {
			const next = new Map(state.errors);
			if (message) next.set(id, message);
			else next.delete(id);
			state.errors = next;
		}
	};
	return { state, deps };
}

beforeEach(() => {
	recordActivity.mockReset();
	addItem.mockReset();
	addQueueTag.mockReset();
	getItemByTmdbId.mockReset();
	reviveItem.mockReset();
	addItemsToSharedCollection.mockReset();
});

const COLLECTION = {
	id: 'coll-1',
	name: 'Movie Night',
	color: null,
	ownerUserId: 'owner-1',
	role: 'owner' as const,
	wrappedKey: 'wrapped',
	dekVersion: 1,
	memberDekVersion: 1
};

describe('addSearchResultToQueue', () => {
	it('marks the item added on success and clears busy state', async () => {
		const { state, deps } = makeDeps();
		addItem.mockResolvedValue(undefined);

		await addSearchResultToQueue(makeResult({ id: 1 }), deps);

		expect(state.added.has(1)).toBe(true);
		expect(state.adding.has(1)).toBe(false);
		expect(state.errors.has(1)).toBe(false);
	});

	it('treats a duplicate (ConstraintError) as a successful add', async () => {
		const { state, deps } = makeDeps();
		addItem.mockRejectedValue(new DOMException('dup', 'ConstraintError'));
		getItemByTmdbId.mockResolvedValue({ id: 2, tmdb_id: 2, deleted_at: null });

		await addSearchResultToQueue(makeResult({ id: 2 }), deps);

		expect(state.added.has(2)).toBe(true);
		expect(state.errors.has(2)).toBe(false);
		// No target list on this path — nothing to additively tag.
		expect(addQueueTag).not.toHaveBeenCalled();
		// A live duplicate is already satisfied — nothing to revive.
		expect(reviveItem).not.toHaveBeenCalled();
	});

	it('revives a tombstoned (previously removed) row instead of leaving it deleted', async () => {
		const { state, deps } = makeDeps();
		addItem.mockRejectedValue(new DOMException('dup', 'ConstraintError'));
		getItemByTmdbId.mockResolvedValue({
			id: 2,
			tmdb_id: 2,
			deleted_at: '2024-01-01T00:00:00.000Z'
		});
		reviveItem.mockResolvedValue({ id: 2, tmdb_id: 2, deleted_at: null });

		await addSearchResultToQueue(makeResult({ id: 2 }), deps);

		expect(reviveItem).toHaveBeenCalledWith(2, expect.objectContaining({ tmdb_id: 2 }));
		expect(state.added.has(2)).toBe(true);
		expect(state.errors.has(2)).toBe(false);
		// Reviving a plain "Add to Queue" re-add carries no list — same as a
		// fresh add, and distinct from addQueueTag's "already active elsewhere" path.
		expect(addQueueTag).not.toHaveBeenCalled();
	});

	it('surfaces a non-ConstraintError failure and still clears the busy flag', async () => {
		const { state, deps } = makeDeps();
		addItem.mockRejectedValue(new Error('IDB write failed'));

		await addSearchResultToQueue(makeResult({ id: 3 }), deps);

		expect(state.errors.get(3)).toBe('IDB write failed');
		expect(state.added.has(3)).toBe(false);
		// This is the bug #48 fixed: busy must clear via `finally` even on
		// failure, or the button stays disabled forever.
		expect(state.adding.has(3)).toBe(false);
	});
});

describe('addSearchResultToList', () => {
	it('creates the item pre-tagged for a personal list, without touching shared collections', async () => {
		const { state, deps } = makeDeps();
		addItem.mockResolvedValue({ id: 10 });

		await addSearchResultToList(makeResult({ id: 10 }), { tag: 'Date Night' }, deps);

		expect(addItem).toHaveBeenCalledWith(
			expect.objectContaining({ queue_tags: { 'Date Night': { at: expect.any(String) } } })
		);
		expect(addItemsToSharedCollection).not.toHaveBeenCalled();
		expect(state.added.has(10)).toBe(true);
	});

	it('additively tags an already-queued title instead of silently no-oping (#274)', async () => {
		const { state, deps } = makeDeps();
		addItem.mockRejectedValue(new DOMException('dup', 'ConstraintError'));
		getItemByTmdbId.mockResolvedValue({ id: 99, tmdb_id: 99, deleted_at: null });
		addQueueTag.mockResolvedValue(undefined);

		await addSearchResultToList(makeResult({ id: 99 }), { tag: 'Date Night' }, deps);

		expect(addQueueTag).toHaveBeenCalledWith(99, 'Date Night');
		expect(state.added.has(99)).toBe(true);
	});

	it('revives a tombstoned (previously removed) row into the target list, rather than a silent no-op', async () => {
		const { state, deps } = makeDeps();
		addItem.mockRejectedValue(new DOMException('dup', 'ConstraintError'));
		getItemByTmdbId.mockResolvedValue({
			id: 99,
			tmdb_id: 99,
			deleted_at: '2024-01-01T00:00:00.000Z'
		});
		reviveItem.mockResolvedValue({ id: 99, tmdb_id: 99, deleted_at: null });

		await addSearchResultToList(makeResult({ id: 99 }), { tag: 'Date Night' }, deps);

		// The revive itself carries the target tag (via the item's own
		// queue_tags) — addQueueTag is only for the still-live-elsewhere case.
		expect(reviveItem).toHaveBeenCalledWith(
			99,
			expect.objectContaining({ queue_tags: { 'Date Night': { at: expect.any(String) } } })
		);
		expect(addQueueTag).not.toHaveBeenCalled();
		expect(state.added.has(99)).toBe(true);
	});

	it('creates the item untagged, then hands it to the shared collection', async () => {
		const { state, deps } = makeDeps();
		const created = { id: 20, tmdb_id: 20, title: 'Arrival' };
		addItem.mockResolvedValue(created);
		addItemsToSharedCollection.mockResolvedValue(true);

		await addSearchResultToList(makeResult({ id: 20 }), { collection: COLLECTION }, deps);

		expect(addItem).toHaveBeenCalledWith(expect.objectContaining({ queue_tags: undefined }));
		expect(addItemsToSharedCollection).toHaveBeenCalledWith(
			COLLECTION,
			[created],
			expect.anything()
		);
		expect(state.added.has(20)).toBe(true);
	});

	it('surfaces the shared-collection error and leaves the item unmarked, not lost', async () => {
		const { state, deps } = makeDeps();
		addItem.mockResolvedValue({ id: 30 });
		addItemsToSharedCollection.mockImplementation(async (_coll, _items, deps2) => {
			deps2.setError('Could not confirm your membership in this list. Try reopening it first.');
			return false;
		});

		await addSearchResultToList(makeResult({ id: 30 }), { collection: COLLECTION }, deps);

		expect(state.added.has(30)).toBe(false);
		expect(state.errors.get(30)).toBe(
			'Could not confirm your membership in this list. Try reopening it first.'
		);
		// The local add already happened — the failure is only in the shared push.
		expect(addItem).toHaveBeenCalled();
	});
});

describe('isDestinationEmpty', () => {
	it('is empty for an empty item list', () => {
		expect(isDestinationEmpty([], 'Movie Night')).toBe(true);
	});

	it('is empty when no item carries the tag', () => {
		const items = [makeItem({ queue_tags: { 'Date Night': { at: '2024-01-01T00:00:00.000Z' } } })];
		expect(isDestinationEmpty(items, 'Movie Night')).toBe(true);
	});

	it('is not empty when an item carries the tag as active', () => {
		const items = [makeItem({ queue_tags: { 'Movie Night': { at: '2024-01-01T00:00:00.000Z' } } })];
		expect(isDestinationEmpty(items, 'Movie Night')).toBe(false);
	});

	it('is empty when the only carrier has the tag tombstoned (deleted)', () => {
		const items = [
			makeItem({
				queue_tags: { 'Movie Night': { at: '2024-01-01T00:00:00.000Z', deleted: true } }
			})
		];
		expect(isDestinationEmpty(items, 'Movie Night')).toBe(true);
	});
});

// ── Adding from a list (#340) ──────────────────────────────────────────────

describe('the links between /lists and /add', () => {
	it('names a personal list by its name and a shared list by its id', () => {
		expect(addHrefForList('Date Night')).toBe('/add?list=Date%20Night');
		expect(addHrefForSharedList('abc-123')).toBe('/add?shared=abc-123');
		expect(listsHrefForList('Date Night')).toBe('/lists?list=Date%20Night');
		expect(listsHrefForSharedList('abc-123')).toBe('/lists?shared=abc-123');
	});

	it('escapes names that would otherwise break the query string', () => {
		expect(addHrefForList('Rom & Com #1')).toBe('/add?list=Rom%20%26%20Com%20%231');
	});
});

describe('resolveAddDestination', () => {
	const shared = [
		{ ...COLLECTION, id: 'c1', name: 'Movie Night', color: null },
		{ ...COLLECTION, id: 'c2', name: 'Date Night', color: '#123456' }
	];
	const known = {
		sharedCollections: shared,
		queueColors: { 'Date Night': '#ef4444' } as Record<string, string>,
		sharedListColors: { c1: '#22c55e' } as Record<string, string>
	};

	it('is null with neither param: plain "add to my queue"', () => {
		expect(resolveAddDestination({ list: null, shared: null }, known)).toBeNull();
	});

	it('resolves a personal list by name, with its stored color', () => {
		const dest = resolveAddDestination({ list: 'Date Night', shared: null }, known);
		expect(dest).toEqual({
			label: 'Date Night',
			target: { tag: 'Date Night' },
			color: '#ef4444',
			listHref: '/lists?list=Date%20Night'
		});
	});

	it('leaves a personal list without a stored color uncolored, so the button stays orange', () => {
		const dest = resolveAddDestination({ list: 'Brand New', shared: null }, known);
		expect(dest?.color).toBeNull();
		expect(dest?.target).toEqual({ tag: 'Brand New' });
	});

	it('resolves a shared list by id to the collection itself', () => {
		const dest = resolveAddDestination({ list: null, shared: 'c1' }, known);
		expect(dest?.label).toBe('Movie Night');
		expect(dest?.target).toEqual({ collection: shared[0] });
		expect(dest?.listHref).toBe('/lists?shared=c1');
	});

	it("uses the shared list's color from the page's color map, else its own, else the derived default", () => {
		expect(resolveAddDestination({ list: null, shared: 'c1' }, known)?.color).toBe('#22c55e');
		// Not in the map yet: the collection's own synced color.
		expect(resolveAddDestination({ list: null, shared: 'c2' }, known)?.color).toBe('#123456');
		// Neither: the deterministic default, never null (a shared list always has a color).
		const bare = { ...known, sharedListColors: {}, sharedCollections: [shared[0]] };
		expect(resolveAddDestination({ list: null, shared: 'c1' }, bare)?.color).toMatch(
			/^#[0-9a-f]{6}$/
		);
	});

	it('does not confuse a shared list with a personal list of the same name', () => {
		// "Date Night" exists as both. ?list= is the personal one, ?shared= the shared one.
		const personal = resolveAddDestination({ list: 'Date Night', shared: null }, known);
		const sharedDest = resolveAddDestination({ list: null, shared: 'c2' }, known);
		expect(personal?.target).toEqual({ tag: 'Date Night' });
		expect(sharedDest?.target).toEqual({ collection: shared[1] });
	});

	it("is null for a shared list you can't see, rather than falling back to the personal param or guessing", () => {
		expect(resolveAddDestination({ list: null, shared: 'gone' }, known)).toBeNull();
		expect(resolveAddDestination({ list: 'Date Night', shared: 'gone' }, known)).toBeNull();
		// Lists not loaded yet resolves the same way; the page waits on its own flag.
		expect(
			resolveAddDestination({ list: null, shared: 'c1' }, { ...known, sharedCollections: [] })
		).toBeNull();
	});
});

describe('isAddToDestination', () => {
	const personal = resolveAddDestination(
		{ list: 'Date Night', shared: null },
		{ sharedCollections: [], queueColors: {}, sharedListColors: {} }
	);
	const sharedDest = resolveAddDestination(
		{ list: null, shared: COLLECTION.id },
		{ sharedCollections: [COLLECTION], queueColors: {}, sharedListColors: {} }
	);

	it('is true only for an add into the list the page was opened for', () => {
		expect(isAddToDestination(personal, { tag: 'Date Night' })).toBe(true);
		expect(isAddToDestination(sharedDest, { collection: COLLECTION })).toBe(true);
	});

	it('is false for a different list, the other kind of list, or no destination', () => {
		expect(isAddToDestination(personal, { tag: 'Horror' })).toBe(false);
		expect(isAddToDestination(personal, { collection: COLLECTION })).toBe(false);
		expect(isAddToDestination(sharedDest, { tag: COLLECTION.name })).toBe(false);
		expect(isAddToDestination(sharedDest, { collection: { ...COLLECTION, id: 'other' } })).toBe(
			false
		);
		expect(isAddToDestination(null, { tag: 'Date Night' })).toBe(false);
	});
});

describe('the activity log (#344)', () => {
	const recorded = () => recordActivity.mock.calls.flatMap((c) => c[0] as unknown[]);

	it('records a title added to the queue, and the list it went into', async () => {
		const { deps } = makeDeps();
		addItem.mockResolvedValue(makeItem({ id: 1 }));

		await addSearchResultToList(makeResult({ id: 100, title: 'Arrival' }), { tag: 'Sci-fi' }, deps);

		expect(recorded()).toEqual([
			{ kind: 'added', key: 'movie:100', title: 'Arrival', list: 'Sci-fi' }
		]);
	});

	it('records a plain add with no list', async () => {
		const { deps } = makeDeps();
		addItem.mockResolvedValue(makeItem({ id: 1 }));

		await addSearchResultToQueue(makeResult({ id: 7, media_type: 'tv', title: 'Severance' }), deps);

		expect(recorded()).toEqual([{ kind: 'added', key: 'tv:7', title: 'Severance' }]);
	});

	it('a removed title added again is an add', async () => {
		const { deps } = makeDeps();
		addItem.mockRejectedValue(new DOMException('dup', 'ConstraintError'));
		getItemByTmdbId.mockResolvedValue(makeItem({ id: 4, deleted_at: '2026-01-01T00:00:00.000Z' }));
		reviveItem.mockResolvedValue(makeItem({ id: 4 }));

		await addSearchResultToQueue(makeResult({ id: 100 }), deps);

		expect(recorded()).toMatchObject([{ kind: 'added', key: 'movie:100' }]);
	});

	it('a title already in the queue that gains a list is a "tagged", and one that gains nothing is nothing', async () => {
		const { deps } = makeDeps();
		addItem.mockRejectedValue(new DOMException('dup', 'ConstraintError'));
		getItemByTmdbId.mockResolvedValue(makeItem({ id: 4, deleted_at: null }));
		addQueueTag.mockResolvedValue(undefined);

		await addSearchResultToList(makeResult({ id: 100 }), { tag: 'Weekend' }, deps);
		expect(recorded()).toMatchObject([{ kind: 'tagged', key: 'movie:100', list: 'Weekend' }]);

		recordActivity.mockReset();
		await addSearchResultToQueue(makeResult({ id: 100 }), deps);
		expect(recorded()).toEqual([]);
	});

	it('records nothing when the add failed', async () => {
		const { deps } = makeDeps();
		addItem.mockRejectedValue(new Error('storage full'));
		await addSearchResultToQueue(makeResult(), deps);
		expect(recorded()).toEqual([]);
	});
});

describe('wantsSearchFocus (#402)', () => {
	const at = (path: string) => new URL(path, 'https://queuest.test');

	it.each([
		['the "+ Add" button', '/add'],
		['a personal list’s own "+ Add"', '/add?list=Weekend%20Picks'],
		['a shared list’s own "+ Add"', '/add?shared=abc123'],
		['a search box left empty', '/add?q='],
		['a search that is only spaces', '/add?q=%20%20']
	])('puts the cursor in the field when it opens from %s', (_from, path) => {
		expect(wantsSearchFocus(at(path))).toBe(true);
	});

	it('leaves the cursor alone when the page opens on a search', () => {
		expect(wantsSearchFocus(at('/add?q=batman'))).toBe(false);
		expect(wantsSearchFocus(at('/add?q=batman&list=Weekend%20Picks'))).toBe(false);
	});

	it('leaves the cursor alone in onboarding, where the setup screen comes first', () => {
		expect(wantsSearchFocus(at('/add?onboarding=1'))).toBe(false);
		expect(wantsSearchFocus(at('/add?onboarding'))).toBe(false);
	});
});

describe('opensAddForSearch (#402): will this link land the cursor in the search field?', () => {
	const from = new URL('/app', 'https://queuest.test');
	const opens = (href: string, at = from) => opensAddForSearch(href, at);

	it.each([
		['the "+ Add" button', '/add'],
		['a full address on this site', 'https://queuest.test/add'],
		['a personal list’s own "+ Add"', '/add?list=Weekend%20Picks'],
		['a shared list’s own "+ Add"', '/add?shared=abc123'],
		['a search box left empty', '/add?q=']
	])('yes for %s', (_what, href) => {
		expect(opens(href)).toBe(true);
	});

	it.each([
		['a link that opens a search', '/add?q=batman'],
		['onboarding', '/add?onboarding=1'],
		['another page of this site', '/lists'],
		['a page whose address only starts like Add', '/address'],
		['Add on another site', 'https://example.com/add'],
		['an address that does not parse', 'https://']
	])('no for %s', (_what, href) => {
		expect(opens(href)).toBe(false);
	});

	it('no from the Add page itself: nothing opens, so there is no arrival to prepare', () => {
		const onAdd = new URL('/add', 'https://queuest.test');
		expect(opens('/add?list=Weekend%20Picks', onAdd)).toBe(false);
	});
});
