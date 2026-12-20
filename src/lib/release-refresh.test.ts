import { describe, it, expect, vi, beforeEach } from 'vitest';
import { expectJsonRequest, makeItem } from './test-fixtures';
import type { SeasonSummary, WatchlistItem } from './types';

// Node 22+ defines a partial global `localStorage`; stand in a plain one.
const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
	getItem: (k: string) => store.get(k) ?? null,
	setItem: (k: string, v: string) => void store.set(k, String(v)),
	removeItem: (k: string) => void store.delete(k)
});

const patchProviders = vi.fn();
const setWatched = vi.fn();
vi.mock('./db', () => ({
	patchProviders: (...args: unknown[]) => patchProviders(...args),
	setWatched: (...args: unknown[]) => setWatched(...args)
}));

const mirrorWatchedEverywhere = vi.fn();
vi.mock('./watched-mirror', () => ({
	mirrorWatchedEverywhere: (...args: unknown[]) => mirrorWatchedEverywhere(...args)
}));

const { applyRefreshResult, refreshCaughtUpReleases, RELEASE_CHECKED_KEY, RELEASE_RECHECK_MS } =
	await import('./release-refresh');

function season(n: number, episodes = 8): SeasonSummary {
	return { season_number: n, episode_count: episodes, name: `Season ${n}`, runtime_minutes: 400 };
}

/** A returning series you're caught up on: every aired season ticked. */
function caughtUp(id: number, overrides: Partial<WatchlistItem> = {}): WatchlistItem {
	return makeItem({
		id,
		tmdb_id: 1000 + id,
		media_type: 'tv',
		seasons: [season(1), season(2)],
		watched_seasons: [1, 2],
		release: { status: 'Returning Series' },
		...overrides
	});
}

function refreshed(id: number, overrides: Record<string, unknown> = {}) {
	return {
		id,
		providers: [],
		rentable: false,
		release: { status: 'Returning Series' },
		seasons: [season(1), season(2)],
		runtime_minutes: 800,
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

function stubFetch(results: unknown[], ok = true) {
	const mock = vi.fn().mockResolvedValue({ ok, json: async () => results });
	vi.stubGlobal('fetch', mock);
	return mock;
}

const NOW = Date.parse('2026-12-03T12:00:00Z');

beforeEach(() => {
	vi.clearAllMocks();
	store.clear();
	patchProviders.mockResolvedValue(undefined);
	setWatched.mockResolvedValue(undefined);
});

describe('refreshCaughtUpReleases (#347)', () => {
	it('does nothing when no title is caught up', async () => {
		const fetchMock = stubFetch([]);
		const items = [makeItem({ id: 1 }), caughtUp(2, { watched_seasons: [1] })];

		expect(await refreshCaughtUpReleases(items, NOW)).toBe(false);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('asks only about the caught-up titles, and stores what comes back', async () => {
		const fetchMock = stubFetch([refreshed(2)]);
		const items = [makeItem({ id: 1 }), caughtUp(2)];

		expect(await refreshCaughtUpReleases(items, NOW)).toBe(true);

		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(url).toBe('/api/refresh-providers');
		const body = expectJsonRequest(init, 'POST');
		expect(body).toEqual([{ id: 2, tmdb_id: 1002, media_type: 'tv' }]);
		expect(patchProviders).toHaveBeenCalledTimes(1);
		expect(patchProviders.mock.calls[0][0]).toBe(2);
		expect(localStorage.getItem(RELEASE_CHECKED_KEY)).toBe(String(NOW));
	});

	it('waits out the interval between checks', async () => {
		const fetchMock = stubFetch([refreshed(2)]);
		localStorage.setItem(RELEASE_CHECKED_KEY, String(NOW - RELEASE_RECHECK_MS + 1000));

		expect(await refreshCaughtUpReleases([caughtUp(2)], NOW)).toBe(false);
		expect(fetchMock).not.toHaveBeenCalled();

		expect(await refreshCaughtUpReleases([caughtUp(2)], NOW + 2000)).toBe(true);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it('is quiet about a failed request, and does not retry until the next interval', async () => {
		stubFetch([], false);
		expect(await refreshCaughtUpReleases([caughtUp(2)], NOW)).toBe(false);
		expect(patchProviders).not.toHaveBeenCalled();
		expect(localStorage.getItem(RELEASE_CHECKED_KEY)).toBe(String(NOW));

		const retry = stubFetch([refreshed(2)]);
		expect(await refreshCaughtUpReleases([caughtUp(2)], NOW + 1000)).toBe(false);
		expect(retry).not.toHaveBeenCalled();
	});

	it('is quiet about a network error', async () => {
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
		expect(await refreshCaughtUpReleases([caughtUp(2)], NOW)).toBe(false);
	});
});

describe('applyRefreshResult (#347)', () => {
	it('marks a caught-up series watched once it has ended with every season ticked', async () => {
		const item = caughtUp(2);

		expect(await applyRefreshResult(refreshed(2, { release: null }) as never, item)).toBe(true);

		expect(setWatched).toHaveBeenCalledWith(2, true);
		await vi.waitFor(() =>
			expect(mirrorWatchedEverywhere).toHaveBeenCalledWith([
				{ tmdb_id: 1002, media_type: 'tv', watched: true }
			])
		);
	});

	it('leaves it caught up while the series is still returning', async () => {
		expect(await applyRefreshResult(refreshed(2) as never, caughtUp(2))).toBe(false);
		expect(setWatched).not.toHaveBeenCalled();
	});

	it('leaves a title that came back with a new season to show up in the queue', async () => {
		const item = caughtUp(2);
		const result = refreshed(2, { seasons: [season(1), season(2), season(3)] });

		expect(await applyRefreshResult(result as never, item)).toBe(false);
		expect(setWatched).not.toHaveBeenCalled();
		expect(patchProviders.mock.calls[0][4]).toHaveLength(3);
	});

	it('does not mark a series watched when a season is left, or when it was not caught up', async () => {
		expect(
			await applyRefreshResult(
				refreshed(2, { release: null, seasons: [season(1), season(2), season(3)] }) as never,
				caughtUp(2)
			)
		).toBe(false);
		expect(
			await applyRefreshResult(
				refreshed(3, { release: null }) as never,
				caughtUp(3, { watched_seasons: [1] })
			)
		).toBe(false);
		expect(await applyRefreshResult(refreshed(4, { release: null }) as never)).toBe(false);
		expect(setWatched).not.toHaveBeenCalled();
	});
});
