import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { WatchlistItem } from './types';
import { expectJsonRequest } from './test-fixtures';

const addItem = vi.fn();
const addQueueTag = vi.fn();
const getItemByTmdbId = vi.fn();
const reviveItem = vi.fn();
const replaceAll = vi.fn();
const setServices = vi.fn();
const decrypt = vi.fn();
const deserializeAppState = vi.fn();
const setQueueName = vi.fn();
const setQueueColor = vi.fn();
const parseImportCSV = vi.fn();
const addItemsToSharedCollection = vi.fn();

vi.mock('./db', () => ({
	addItem: (...args: unknown[]) => addItem(...args),
	addQueueTag: (...args: unknown[]) => addQueueTag(...args),
	getItemByTmdbId: (...args: unknown[]) => getItemByTmdbId(...args),
	reviveItem: (...args: unknown[]) => reviveItem(...args),
	nowIso: () => '2024-01-01T00:00:00.000Z',
	replaceAll: (...args: unknown[]) => replaceAll(...args),
	setServices: (...args: unknown[]) => setServices(...args)
}));

vi.mock('./collection-actions', () => ({
	addItemsToSharedCollection: (...args: unknown[]) => addItemsToSharedCollection(...args)
}));

vi.mock('./crypto', () => ({
	decrypt: (...args: unknown[]) => decrypt(...args)
}));

vi.mock('./app-state', () => ({
	deserializeAppState: (...args: unknown[]) => deserializeAppState(...args)
}));

vi.mock('./queue-colors', () => ({
	setQueueName: (...args: unknown[]) => setQueueName(...args),
	setQueueColor: (...args: unknown[]) => setQueueColor(...args)
}));

vi.mock('./import', () => ({
	parseImportCSV: (...args: unknown[]) => parseImportCSV(...args)
}));

const { importRows, replaceAllItems, restoreBackup, fetchCsvFromUrl } =
	await import('./import-actions');

function makeItem(
	overrides: Partial<WatchlistItem> = {}
): Omit<WatchlistItem, 'id' | 'added_at' | 'watched_at'> {
	return {
		tmdb_id: 100,
		media_type: 'movie',
		title: 'Test Title',
		poster_path: null,
		overview: null,
		providers: [],
		runtime_minutes: 100,
		seasons: [],
		watched_seasons: [],
		...overrides
	};
}

function makeImportDeps() {
	const state = {
		importing: false,
		importTotal: 0,
		importDone: 0,
		importAdded: 0,
		importError: '',
		missedTitles: [] as string[],
		importDoneOnce: false
	};
	const deps = {
		setImporting: (v: boolean) => {
			state.importing = v;
		},
		setImportTotal: (v: number) => {
			state.importTotal = v;
		},
		setImportDone: (v: number) => {
			state.importDone = v;
		},
		setImportAdded: (v: number) => {
			state.importAdded = v;
		},
		setImportError: (v: string) => {
			state.importError = v;
		},
		setMissedTitles: (v: string[]) => {
			state.missedTitles = v;
		},
		setImportDoneOnce: (v: boolean) => {
			state.importDoneOnce = v;
		}
	};
	return { state, deps };
}

const fetchMock = vi.fn();

beforeEach(() => {
	addItem.mockReset();
	addQueueTag.mockReset();
	getItemByTmdbId.mockReset();
	reviveItem.mockReset();
	replaceAll.mockReset();
	setServices.mockReset();
	decrypt.mockReset();
	deserializeAppState.mockReset();
	setQueueName.mockReset();
	setQueueColor.mockReset();
	parseImportCSV.mockReset();
	addItemsToSharedCollection.mockReset();
	fetchMock.mockReset();
	vi.stubGlobal('fetch', fetchMock);
	vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
	// restoreBackup toggles document.documentElement's dark class directly;
	// stub a minimal DOM shape so the theme-restore branch is exercisable
	// under the Node test environment.
	vi.stubGlobal('document', {
		documentElement: { classList: { toggle: vi.fn() } }
	});
});

describe('importRows', () => {
	it('does nothing for an empty row list', async () => {
		const { deps } = makeImportDeps();
		await importRows([], deps);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('adds matched titles and reports missed ones', async () => {
		const { state, deps } = makeImportDeps();
		fetchMock.mockResolvedValue({
			ok: true,
			json: async () => [
				{ title: 'Arrival', result: makeItem({ title: 'Arrival' }) },
				{ title: 'Nonexistent Movie XYZ', result: null }
			]
		});
		addItem.mockResolvedValue(undefined);

		await importRows([{ title: 'Arrival', year: null, mediaTypeHint: 'auto' }], deps);

		// The batch goes to the matcher as the rows themselves, as one JSON request.
		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(url).toBe('/api/import-search');
		expect(expectJsonRequest(init, 'POST')).toEqual([
			{ title: 'Arrival', year: null, mediaTypeHint: 'auto' }
		]);
		expect(state.importTotal).toBe(1);
		expect(addItem).toHaveBeenCalledTimes(1);
		expect(state.importAdded).toBe(1);
		expect(state.missedTitles).toEqual(['Nonexistent Movie XYZ']);
		expect(state.importDoneOnce).toBe(true);
		expect(state.importing).toBe(false);
	});

	it('treats a duplicate (ConstraintError) as a successful add', async () => {
		const { state, deps } = makeImportDeps();
		fetchMock.mockResolvedValue({
			ok: true,
			json: async () => [{ title: 'Arrival', result: makeItem() }]
		});
		addItem.mockRejectedValue(new DOMException('dup', 'ConstraintError'));
		getItemByTmdbId.mockResolvedValue({ id: 1, tmdb_id: 100, deleted_at: null });

		await importRows([{ title: 'Arrival', year: null, mediaTypeHint: 'auto' }], deps);

		expect(state.importAdded).toBe(1);
		expect(state.importError).toBe('');
		expect(addQueueTag).not.toHaveBeenCalled(); // no target list on a plain import
		expect(reviveItem).not.toHaveBeenCalled(); // a live duplicate is already satisfied
	});

	it('revives a tombstoned (previously removed) row instead of counting a title that never landed', async () => {
		const { state, deps } = makeImportDeps();
		fetchMock.mockResolvedValue({
			ok: true,
			json: async () => [{ title: 'Arrival', result: makeItem({ tmdb_id: 5, title: 'Arrival' }) }]
		});
		addItem.mockRejectedValue(new DOMException('dup', 'ConstraintError'));
		getItemByTmdbId.mockResolvedValue({
			id: 7,
			tmdb_id: 5,
			deleted_at: '2026-01-01T00:00:00.000Z'
		});
		reviveItem.mockResolvedValue({ id: 7, tmdb_id: 5, deleted_at: null });

		await importRows([{ title: 'Arrival', year: null, mediaTypeHint: 'auto' }], deps, {
			tag: 'Date Night'
		});

		// The revive carries the target tag via the payload itself — a
		// wholesale write, so there's no separate addQueueTag call.
		expect(reviveItem).toHaveBeenCalledWith(
			7,
			expect.objectContaining({
				tmdb_id: 5,
				queue_tags: { 'Date Night': { at: expect.any(String) } }
			})
		);
		expect(addQueueTag).not.toHaveBeenCalled();
		expect(state.importAdded).toBe(1);
		expect(state.missedTitles).toEqual([]);
	});

	it('pushes a revived row to the shared collection like any newly added one', async () => {
		const { state, deps } = makeImportDeps();
		fetchMock.mockResolvedValue({
			ok: true,
			json: async () => [{ title: 'Arrival', result: makeItem({ tmdb_id: 5, title: 'Arrival' }) }]
		});
		addItem.mockRejectedValue(new DOMException('dup', 'ConstraintError'));
		getItemByTmdbId.mockResolvedValue({
			id: 7,
			tmdb_id: 5,
			deleted_at: '2026-01-01T00:00:00.000Z'
		});
		const revived = { id: 7, tmdb_id: 5, deleted_at: null };
		reviveItem.mockResolvedValue(revived);
		addItemsToSharedCollection.mockResolvedValue(true);
		const collection = { id: 'coll-1', name: 'Movie Night' };

		await importRows([{ title: 'Arrival', year: null, mediaTypeHint: 'auto' }], deps, {
			collection: collection as never
		});

		expect(addItemsToSharedCollection).toHaveBeenCalledWith(
			collection,
			[revived],
			expect.anything()
		);
		expect(state.importAdded).toBe(1);
	});

	it('surfaces a non-ConstraintError add failure and still clears importing', async () => {
		const { state, deps } = makeImportDeps();
		fetchMock.mockResolvedValue({
			ok: true,
			json: async () => [{ title: 'Arrival', result: makeItem() }]
		});
		addItem.mockRejectedValue(new Error('IDB write failed'));

		await importRows([{ title: 'Arrival', year: null, mediaTypeHint: 'auto' }], deps);

		expect(state.importError).toBe('IDB write failed');
		expect(state.importing).toBe(false);
	});

	it('surfaces a non-ok batch response as an error', async () => {
		const { state, deps } = makeImportDeps();
		fetchMock.mockResolvedValue({
			ok: false,
			statusText: 'Bad Gateway',
			json: async () => ({ error: 'boom' })
		});

		await importRows([{ title: 'Arrival', year: null, mediaTypeHint: 'auto' }], deps);

		expect(state.importError).toBe('boom');
		expect(state.importing).toBe(false);
	});

	it('pre-tags every matched row for a personal-list target, without touching shared collections', async () => {
		const { state, deps } = makeImportDeps();
		fetchMock.mockResolvedValue({
			ok: true,
			json: async () => [{ title: 'Arrival', result: makeItem({ title: 'Arrival' }) }]
		});
		addItem.mockResolvedValue({ id: 1 });

		await importRows([{ title: 'Arrival', year: null, mediaTypeHint: 'auto' }], deps, {
			tag: 'Date Night'
		});

		expect(addItem).toHaveBeenCalledWith(
			expect.objectContaining({ queue_tags: { 'Date Night': { at: expect.any(String) } } })
		);
		expect(addItemsToSharedCollection).not.toHaveBeenCalled();
		expect(state.importAdded).toBe(1);
	});

	it('additively tags an already-queued row instead of leaving the import target unfulfilled (#274)', async () => {
		const { state, deps } = makeImportDeps();
		fetchMock.mockResolvedValue({
			ok: true,
			json: async () => [{ title: 'Arrival', result: makeItem({ tmdb_id: 5, title: 'Arrival' }) }]
		});
		addItem.mockRejectedValue(new DOMException('dup', 'ConstraintError'));
		getItemByTmdbId.mockResolvedValue({ id: 7, tmdb_id: 5, deleted_at: null });

		await importRows([{ title: 'Arrival', year: null, mediaTypeHint: 'auto' }], deps, {
			tag: 'Date Night'
		});

		expect(addQueueTag).toHaveBeenCalledWith(7, 'Date Night');
		expect(state.importAdded).toBe(1);
	});

	it('collects every matched row and pushes them to a shared collection in one call', async () => {
		const { state, deps } = makeImportDeps();
		fetchMock.mockResolvedValue({
			ok: true,
			json: async () => [
				{ title: 'Arrival', result: makeItem({ tmdb_id: 1, title: 'Arrival' }) },
				{ title: 'Contact', result: makeItem({ tmdb_id: 2, title: 'Contact' }) }
			]
		});
		const created1 = { id: 1, title: 'Arrival' };
		const created2 = { id: 2, title: 'Contact' };
		addItem.mockResolvedValueOnce(created1).mockResolvedValueOnce(created2);
		addItemsToSharedCollection.mockResolvedValue(true);
		const collection = { id: 'coll-1', name: 'Movie Night' };

		await importRows(
			[
				{ title: 'Arrival', year: null, mediaTypeHint: 'auto' },
				{ title: 'Contact', year: null, mediaTypeHint: 'auto' }
			],
			deps,
			{ collection: collection as never }
		);

		expect(addItem).toHaveBeenCalledWith(expect.objectContaining({ queue_tags: undefined }));
		expect(addItemsToSharedCollection).toHaveBeenCalledTimes(1);
		expect(addItemsToSharedCollection).toHaveBeenCalledWith(
			collection,
			[created1, created2],
			expect.anything()
		);
		expect(state.importAdded).toBe(2);
	});

	it('does not push to the shared collection when nothing new was added (all duplicates)', async () => {
		const { deps } = makeImportDeps();
		fetchMock.mockResolvedValue({
			ok: true,
			json: async () => [{ title: 'Arrival', result: makeItem() }]
		});
		addItem.mockRejectedValue(new DOMException('dup', 'ConstraintError'));

		await importRows([{ title: 'Arrival', year: null, mediaTypeHint: 'auto' }], deps, {
			collection: { id: 'coll-1' } as never
		});

		expect(addItemsToSharedCollection).not.toHaveBeenCalled();
	});
});

describe('replaceAllItems', () => {
	it('drops ids (device-local, must not round-trip) and delegates to replaceAll', async () => {
		replaceAll.mockResolvedValue(undefined);
		const item = {
			...makeItem({ title: 'A' }),
			added_at: '2024-01-01T00:00:00.000Z',
			watched_at: null
		};
		await replaceAllItems([item, { ...item, title: 'B' }]);

		expect(replaceAll).toHaveBeenCalledTimes(1);
		const [written] = replaceAll.mock.calls[0];
		expect(written.every((i: WatchlistItem) => !('id' in i))).toBe(true);
	});

	it('passes added_at/watched_at through unchanged — deserializeAppState already resolved them', async () => {
		replaceAll.mockResolvedValue(undefined);
		const item = {
			...makeItem({ title: 'Arrival' }),
			id: 7,
			added_at: '2024-03-01T00:00:00.000Z',
			watched_at: '2024-04-01T00:00:00.000Z'
		};

		await replaceAllItems([item as unknown as Omit<WatchlistItem, 'id'>]);

		const [written] = replaceAll.mock.calls[0];
		expect(written[0].added_at).toBe('2024-03-01T00:00:00.000Z');
		expect(written[0].watched_at).toBe('2024-04-01T00:00:00.000Z');
	});
});

describe('restoreBackup', () => {
	it('does nothing without both a file and a passphrase', async () => {
		const { deps } = makeImportDeps();
		await restoreBackup(null as unknown as File, '', { ...deps, setThemeDark: () => {} });
		expect(decrypt).not.toHaveBeenCalled();
	});

	it('restores items, theme, and services on success', async () => {
		const { state, deps } = makeImportDeps();
		let themeSet: boolean | null = null;
		decrypt.mockResolvedValue(
			JSON.stringify({ items: [makeItem()], prefs: { theme: 'dark' }, services: [] })
		);
		deserializeAppState.mockReturnValue({
			items: [makeItem()],
			prefs: { theme: 'dark' },
			services: []
		});
		replaceAll.mockResolvedValue(undefined);
		setServices.mockResolvedValue(undefined);
		const file = { arrayBuffer: async () => new ArrayBuffer(8) } as unknown as File;

		await restoreBackup(file, 'hunter2', {
			...deps,
			setThemeDark: (dark) => {
				themeSet = dark;
			}
		});

		expect(replaceAll).toHaveBeenCalledTimes(1);
		expect(setServices).toHaveBeenCalledWith([]);
		expect(themeSet).toBe(true);
		expect(state.importDoneOnce).toBe(true);
		expect(state.importing).toBe(false);
	});

	it('surfaces a decrypt failure (e.g. wrong passphrase) as an error', async () => {
		const { state, deps } = makeImportDeps();
		decrypt.mockRejectedValue(new Error('Decryption failed — wrong passphrase or corrupted file.'));
		const file = { arrayBuffer: async () => new ArrayBuffer(8) } as unknown as File;

		await restoreBackup(file, 'wrong', { ...deps, setThemeDark: () => {} });

		expect(state.importError).toBe('Decryption failed — wrong passphrase or corrupted file.');
		expect(state.importing).toBe(false);
	});
});

describe('fetchCsvFromUrl', () => {
	it('returns empty for a blank url', async () => {
		const result = await fetchCsvFromUrl('   ');
		expect(result).toEqual({ rows: [], format: 'unknown' });
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('parses the body from a direct fetch when it succeeds', async () => {
		fetchMock.mockResolvedValue({ ok: true, text: async () => 'name,year\nArrival,2016' });
		parseImportCSV.mockReturnValue({
			rows: [{ title: 'Arrival', year: '2016', mediaTypeHint: 'movie' }],
			format: 'letterboxd'
		});

		const result = await fetchCsvFromUrl('https://letterboxd.com/x/watchlist.csv');

		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(result.format).toBe('letterboxd');
		expect(result.rows).toHaveLength(1);
	});

	it('falls back to the server proxy when the direct fetch fails', async () => {
		fetchMock
			.mockRejectedValueOnce(new Error('CORS blocked'))
			.mockResolvedValueOnce({ ok: true, text: async () => 'name,year\nArrival,2016' });
		parseImportCSV.mockReturnValue({
			rows: [{ title: 'Arrival', year: '2016', mediaTypeHint: 'movie' }],
			format: 'letterboxd'
		});

		const result = await fetchCsvFromUrl('https://letterboxd.com/x/watchlist.csv');

		expect(fetchMock).toHaveBeenCalledTimes(2);
		// The proxy is asked for the address, trimmed, as a JSON request.
		const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
		expect(url).toBe('/api/import-fetch');
		expect(expectJsonRequest(init, 'POST')).toEqual({
			url: 'https://letterboxd.com/x/watchlist.csv'
		});
		expect(result.format).toBe('letterboxd');
	});

	it('throws when both the direct fetch and the proxy fail', async () => {
		fetchMock.mockRejectedValueOnce(new Error('CORS blocked')).mockResolvedValueOnce({
			ok: false,
			statusText: 'Not Found',
			json: async () => ({ error: 'no' })
		});

		await expect(fetchCsvFromUrl('https://example.com/x.csv')).rejects.toThrow('no');
	});
});
