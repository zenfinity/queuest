// Keeping the release info of titles you're caught up on (#347) fresh. "Caught
// up" is derived from a title's seasons and release info, and neither updates
// by itself: a returning series only starts showing its new season once its
// data is re-fetched. Settings' Refresh does that for everything on demand;
// this does it quietly for just the caught-up titles when the queue opens, at
// most every few hours, so a new season brings the show back without anyone
// having to go and press a button.
import { patchProviders, setWatched } from './db';
import { isFinishedSeries, watchState } from './caught-up';
import { readNumber } from './storage';
import type { WatchlistItem } from './types';
import type { RefreshResult } from '../routes/api/refresh-providers/+server';

/** When this device last re-checked, as epoch milliseconds. Device-local: each
 *  device keeps its own copy of the refreshed data. */
export const RELEASE_CHECKED_KEY = 'sq:release-checked';

/** How long between checks. A season is announced and premieres on a scale of
 *  days, so a few times a day is plenty. */
export const RELEASE_RECHECK_MS = 12 * 60 * 60 * 1000;

/** The most one request can carry (see refresh-providers/+server.ts). */
const MAX_PER_REQUEST = 100;

/**
 * Stores one refreshed title. Refreshed data is regenerable, so it never
 * stamps the row (see patchProviders). If the title was caught up and the
 * refresh shows the series has ended with every season ticked, there is nothing
 * left to wait for, so it is marked watched for good. Returns whether it was.
 */
export async function applyRefreshResult(
	r: RefreshResult,
	before?: WatchlistItem
): Promise<boolean> {
	await patchProviders(
		r.id,
		r.providers,
		r.rentable ?? false,
		r.release,
		r.seasons,
		r.runtime_minutes,
		r.genres,
		r.cast,
		r.director,
		r.director_id,
		r.creator,
		r.imdb_id,
		r.backdrop_path
	);
	if (!before || watchState(before) !== 'caught-up') return false;
	const after = {
		...before,
		release: r.release,
		seasons: r.seasons?.length ? r.seasons : before.seasons
	};
	if (!isFinishedSeries(after)) return false;
	await setWatched(before.id, true);
	// Carried to shared lists with the title, like any other watched mark. Loaded
	// on demand: it's network work, and this module is otherwise only local.
	void import('./watched-mirror')
		.then((m) =>
			m.mirrorWatchedEverywhere([
				{ tmdb_id: before.tmdb_id, media_type: before.media_type, watched: true }
			])
		)
		.catch(() => {});
	return true;
}

/**
 * Re-checks the release info of the caught-up titles among `items`, if it has
 * been a while. Quiet: a failure just means the next check is a few hours away.
 * Returns whether anything was stored, so the caller knows to reload.
 */
export async function refreshCaughtUpReleases(
	items: WatchlistItem[],
	now: number = Date.now()
): Promise<boolean> {
	try {
		const caughtUp = items.filter((i) => watchState(i) === 'caught-up').slice(0, MAX_PER_REQUEST);
		if (caughtUp.length === 0) return false;
		if (now - readNumber(RELEASE_CHECKED_KEY, 0) < RELEASE_RECHECK_MS) return false;
		// Recorded before the request, so a network that is down isn't retried on
		// every page the person opens.
		localStorage.setItem(RELEASE_CHECKED_KEY, JSON.stringify(now));

		const res = await fetch('/api/refresh-providers', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(
				caughtUp.map(({ id, tmdb_id, media_type }) => ({ id, tmdb_id, media_type }))
			)
		});
		if (!res.ok) return false;
		const results = (await res.json()) as RefreshResult[];
		const byId = new Map(caughtUp.map((i) => [i.id, i]));
		for (const r of results) await applyRefreshResult(r, byId.get(r.id));
		return results.length > 0;
	} catch {
		return false;
	}
}
