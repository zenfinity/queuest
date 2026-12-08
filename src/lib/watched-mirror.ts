// Keeps a title's watched state and season progress in step between the queue
// and every shared list that has it (#337, #329, #342).
//
// A shared list has ONE watched state per title and one list-wide season list,
// the same for every member (#342), each stamped with when it was set. A
// person's queue row is one more place that holds the same facts, with its own
// stamps (`watched_state_at`, `watched_seasons_at`, #342 part 1). "Watched
// anywhere means watched everywhere" (#274) then has a simple rule: of all the
// places that hold a title, the one whose state was set most recently wins, and
// the others are brought into line with it.
//
// So a change anyone makes on a shared list reaches every member's queue the
// next time their client loads that list, and a change you make in your queue
// reaches the lists. Two things keep that from misbehaving:
//   - A stamp travels with its value: a place that adopts a state takes the
//     winner's stamp rather than minting its own, so nobody re-wins by copying.
//   - Only a DIFFERENT value is ever written. Equal values with different stamps
//     are left alone, so a settled title costs no writes and raises no
//     "new activity" dots.
//
// Ties go to unwatched (and the shorter season list), the same way the merge
// engine breaks them, so an unwatch sticks and every client picks the same side.
//
// The place inside a season (#134, "S3 E4") is a third fact kept the same way:
// the queue's `current_season` / `current_episode` with `current_episode_at`, and
// a list's `shared_episode`. "No place" is a stamped value too, so stepping back
// or finishing a season reaches everywhere.
//
// Lists from before #342 have only the old per-member marks. Those are read as a
// derived state (see effectiveSharedWatch / effectiveSharedSeasons), so nothing
// is lost: watched if any member watched it, and the seasons of everyone. The
// first time seasons are compared and nothing on either side is stamped yet, they
// are unioned once, which is the closest thing to the old "queue wins" that can't
// erase anyone's progress.

import {
	itemKey,
	type SharedWatchEntry,
	type SharedSeasonsEntry,
	type SharedEpisodeEntry
} from './types';
import {
	getAll,
	getItemByTmdbId,
	setWatched,
	updateShowProgress,
	setEpisodeProgress,
	getMeta,
	deleteMeta
} from './db';
import { isSyncEnabled } from './sync';
import { importDek } from './crypto';
import { listCollections, openCollectionKey, type SharedCollection } from './collection-actions';
import {
	clearTickedEpisode,
	effectiveSharedSeasons,
	effectiveSharedWatch,
	fetchCollectionState,
	sharedEpisodePosition,
	sharedEpisodeWins,
	sharedSeasonsWin,
	sharedWatchWins,
	stampAfter,
	syncCollectionItems,
	type CollectionItem
} from './collection-sync';

/** Fired on `window` after a mirror changed something another mounted view may
 * be showing (the queue's items, or a shared list it has open). */
export const WATCHED_MIRRORED_EVENT = 'queuest:watched-mirrored';

// The one-time backfill this replaced kept two bookmarks in the meta store.
// They mean nothing now; clear them out once.
const LEGACY_META_KEYS = ['watched_mirror_backfilled', 'watched_mirror_settled'];

async function dropLegacyMeta(): Promise<void> {
	try {
		const present = await Promise.all(LEGACY_META_KEYS.map((k) => getMeta(k)));
		if (present.every((v) => v === undefined || v === null)) return;
		for (const key of LEGACY_META_KEYS) await deleteMeta(key);
	} catch {
		// harmless: they're only ever read here
	}
}

/** Season lists compared as sets: order and duplicates don't matter. */
function normalizeSeasons(seasons: number[]): number[] {
	return Array.from(new Set(seasons)).sort((a, b) => a - b);
}
function sameSeasons(a: number[], b: number[]): boolean {
	const x = normalizeSeasons(a);
	const y = normalizeSeasons(b);
	return x.length === y.length && x.every((n, i) => n === y[i]);
}

/** A queue row's progress on one title, as the planner sees it. A stamp of ''
 * means "unknown": a row from before stamps existed, or one an older build
 * re-saved. Unknown always loses to a known stamp. */
export interface QueueState {
	key: string;
	id: number;
	watched: boolean;
	watchedAt: string;
	seasons: number[];
	seasonsAt: string;
	/** The place inside a season, or null for none (#134). */
	episode: EpisodePosition | null;
	episodeAt: string;
}

/** A place inside a season: how many episodes of `season` are watched. */
export interface EpisodePosition {
	season: number;
	episode: number;
}

function sameEpisode(a: EpisodePosition | null, b: EpisodePosition | null): boolean {
	return a === null || b === null ? a === b : a.season === b.season && a.episode === b.episode;
}

/** The entry for a place, or for none: no `season` / `episode` at all. */
function episodeEntry(position: EpisodePosition | null, at: string): SharedEpisodeEntry {
	return position ? { season: position.season, episode: position.episode, at } : { at };
}

/** A queue row's place inside a season, or null for none. */
function queuePosition(row: {
	current_season?: number | null;
	current_episode?: number | null;
}): EpisodePosition | null {
	return row.current_season != null && row.current_episode != null
		? { season: row.current_season, episode: row.current_episode }
		: null;
}

/** What to write onto one shared list's item. `action` marks the person's own
 * explicit change: it is stamped after whatever the list holds when it lands,
 * and written unless the list already says the same, so it can't lose to a
 * clock that runs ahead. `materialize` marks the one-time union of pre-#342
 * season entries: written only while the item still has no list-wide seasons,
 * so it can never overwrite a real change made since it was planned. */
export interface ListWrite {
	key: string;
	watched?: { value: boolean; at: string; action?: boolean };
	seasons?: { value: number[]; at: string; action?: boolean; materialize?: boolean };
	/** `value` null means no place. `action` as for watched. */
	episode?: { value: EpisodePosition | null; at: string; action?: boolean };
}

export interface QueueWrite {
	id: number;
	key: string;
	watched?: { value: boolean; at: string };
	seasons?: { value: number[]; at: string };
	episode?: { value: EpisodePosition | null; at: string };
}

export interface WatchedPlan {
	queue: QueueWrite[];
	/** By collection id. */
	lists: Map<string, ListWrite[]>;
}

/**
 * What has to change for every holder of a title to agree, given the queue and
 * the shared lists that were just loaded. Pure: no I/O, so the rule is in one
 * place and testable. A title needs two or more holders to plan anything.
 */
export function planWatchedSync(
	lists: { collectionId: string; items: CollectionItem[] }[],
	queue: QueueState[],
	now: string = new Date().toISOString()
): WatchedPlan {
	const plan: WatchedPlan = { queue: [], lists: new Map() };
	const queueByKey = new Map(queue.map((q) => [q.key, q]));
	const listItems = lists.map((l) => ({
		id: l.collectionId,
		byKey: new Map(l.items.filter((i) => !i.deleted_at).map((i) => [itemKey(i), i]))
	}));

	const keys = new Set<string>(queueByKey.keys());
	for (const l of listItems) for (const k of l.byKey.keys()) keys.add(k);

	const listWrite = (collectionId: string, key: string): ListWrite => {
		const writes = plan.lists.get(collectionId) ?? [];
		plan.lists.set(collectionId, writes);
		let w = writes.find((x) => x.key === key);
		if (!w) {
			w = { key };
			writes.push(w);
		}
		return w;
	};
	const queueWrite = (q: QueueState): QueueWrite => {
		let w = plan.queue.find((x) => x.id === q.id);
		if (!w) {
			w = { id: q.id, key: q.key };
			plan.queue.push(w);
		}
		return w;
	};

	for (const key of keys) {
		const q = queueByKey.get(key);
		const holders = listItems.flatMap((l) => {
			const item = l.byKey.get(key);
			return item ? [{ id: l.id, item }] : [];
		});
		if (holders.length + (q ? 1 : 0) < 2) continue;

		// ── Watched ────────────────────────────────────────────────────────
		const watchedParts: { who: 'queue' | string; entry: SharedWatchEntry }[] = [];
		if (q) watchedParts.push({ who: 'queue', entry: { watched: q.watched, at: q.watchedAt } });
		for (const h of holders) {
			const eff = effectiveSharedWatch(h.item);
			watchedParts.push({
				who: h.id,
				entry: { watched: eff?.watched ?? false, at: eff?.at ?? '' }
			});
		}
		let winner: SharedWatchEntry | null = null;
		for (const p of watchedParts) {
			if (!p.entry.at) continue;
			if (!winner || sharedWatchWins(p.entry, winner)) winner = p.entry;
		}
		if (winner) {
			for (const p of watchedParts) {
				if (p.entry.watched === winner.watched) continue;
				const value = { value: winner.watched, at: winner.at };
				if (p.who === 'queue') queueWrite(q as QueueState).watched = value;
				else listWrite(p.who, key).watched = value;
			}
		}

		// ── Seasons ────────────────────────────────────────────────────────
		const seasonParts: { who: 'queue' | string; seasons: number[]; at: string }[] = [];
		if (q) seasonParts.push({ who: 'queue', seasons: q.seasons, at: q.seasonsAt });
		for (const h of holders) {
			const eff = effectiveSharedSeasons(h.item);
			seasonParts.push({
				who: h.id,
				seasons: eff?.seasons ?? [],
				// A derived state has no stamp of its own to compare.
				at: eff && !eff.legacy ? eff.at : ''
			});
		}
		const stamped = seasonParts.filter((p) => p.at);
		if (stamped.length > 0) {
			let best = stamped[0];
			for (const p of stamped) {
				if (
					sharedSeasonsWin({ seasons: p.seasons, at: p.at }, { seasons: best.seasons, at: best.at })
				) {
					best = p;
				}
			}
			for (const p of seasonParts) {
				if (sameSeasons(p.seasons, best.seasons)) continue;
				const value = { value: normalizeSeasons(best.seasons), at: best.at };
				if (p.who === 'queue') queueWrite(q as QueueState).seasons = value;
				else listWrite(p.who, key).seasons = value;
			}
		} else {
			// Nothing is stamped: every season list here is from before #342, or
			// empty. Union them once, so no one's progress is dropped.
			const union = normalizeSeasons(seasonParts.flatMap((p) => p.seasons));
			if (union.length > 0) {
				for (const p of seasonParts) {
					if (sameSeasons(p.seasons, union)) continue;
					if (p.who === 'queue') queueWrite(q as QueueState).seasons = { value: union, at: now };
					else listWrite(p.who, key).seasons = { value: union, at: now, materialize: true };
				}
			}
		}

		// ── Place inside a season (#134) ────────────────────────────────────
		// Newest stamp wins whole, "no place" included. A holder with no stamp
		// (a list that never had one, a row from before it) always loses, and
		// when nothing is stamped there is nothing to say.
		const episodeParts: { who: 'queue' | string; position: EpisodePosition | null; at: string }[] =
			[];
		if (q) episodeParts.push({ who: 'queue', position: q.episode, at: q.episodeAt });
		for (const h of holders) {
			episodeParts.push({
				who: h.id,
				position: sharedEpisodePosition(h.item),
				at: h.item.shared_episode?.at ?? ''
			});
		}
		let bestEpisode: (typeof episodeParts)[number] | null = null;
		for (const p of episodeParts) {
			if (!p.at) continue;
			if (
				!bestEpisode ||
				sharedEpisodeWins(
					episodeEntry(p.position, p.at),
					episodeEntry(bestEpisode.position, bestEpisode.at)
				)
			) {
				bestEpisode = p;
			}
		}
		if (bestEpisode) {
			for (const p of episodeParts) {
				if (sameEpisode(p.position, bestEpisode.position)) continue;
				const value = { value: bestEpisode.position, at: bestEpisode.at };
				if (p.who === 'queue') queueWrite(q as QueueState).episode = value;
				else listWrite(p.who, key).episode = value;
			}
		}
	}
	return plan;
}

function hasListWrites(writes: ListWrite[]): boolean {
	return writes.some((w) => w.watched || w.seasons || w.episode);
}

/** Pushes one list's share of a plan: a single write, touching only the planned
 * titles, and only where the list still disagrees by the time it's merged. */
async function applyToList(
	collection: SharedCollection,
	current: CollectionItem[],
	writes: ListWrite[]
): Promise<void> {
	if (!hasListWrites(writes)) return;
	const byKey = new Map(writes.map((w) => [w.key, w]));
	const dek = await importDek(await openCollectionKey(collection.wrappedKey), false);
	await syncCollectionItems(
		collection.id,
		dek,
		current,
		(merged) =>
			merged.map((i) => {
				const w = byKey.get(itemKey(i));
				if (!w) return i;
				let next = i;
				if (w.watched) {
					const cur = effectiveSharedWatch(i);
					const at = w.watched.action ? stampAfter(cur?.at, w.watched.at) : w.watched.at;
					const entry = { watched: w.watched.value, at };
					const apply = w.watched.action
						? (cur?.watched ?? false) !== entry.watched
						: !cur || sharedWatchWins(entry, cur);
					if (apply) next = { ...next, shared_watch: entry };
				}
				if (w.seasons) {
					const cur = effectiveSharedSeasons(i);
					const at = w.seasons.action ? stampAfter(cur?.at, w.seasons.at) : w.seasons.at;
					const entry = { seasons: normalizeSeasons(w.seasons.value), at };
					let apply: boolean;
					if (w.seasons.action) apply = !sameSeasons(cur?.seasons ?? [], entry.seasons);
					else if (w.seasons.materialize) apply = !i.shared_seasons;
					else apply = !cur || cur.legacy || sharedSeasonsWin(entry, cur);
					// An empty list with a newer stamp is kept on purpose: it's how
					// "someone cleared the seasons" wins a merge against a stale copy.
					// A place inside a season that is now ticked goes with it (#134).
					if (apply) {
						next = {
							...next,
							shared_seasons: entry as SharedSeasonsEntry,
							...clearTickedEpisode(next, entry.seasons, entry.at)
						};
					}
				}
				if (w.episode) {
					const cur = next.shared_episode;
					const at = w.episode.action ? stampAfter(cur?.at, w.episode.at) : w.episode.at;
					const entry = episodeEntry(w.episode.value, at);
					const differs = !sameEpisode(sharedEpisodePosition(next), w.episode.value);
					const apply = w.episode.action
						? differs
						: differs && (!cur || sharedEpisodeWins(entry, cur));
					if (apply) next = { ...next, shared_episode: entry };
				}
				return next;
			}),
		collection.memberDekVersion
	);
}

function announce(): void {
	if (typeof window !== 'undefined') window.dispatchEvent(new Event(WATCHED_MIRRORED_EVENT));
}

export interface WatchedTarget {
	tmdb_id: number;
	media_type: 'movie' | 'tv';
	/** Set to mirror a watched change. */
	watched?: boolean;
	/** Set to mirror a season-progress change: the complete list of watched seasons. */
	seasons?: number[];
	/** Set to mirror a change of the place inside a season (#134); null is "no place". */
	episode?: EpisodePosition | null;
}

/**
 * Brings the queue row for a title (if there is one) to the target state,
 * locally and at once, stamping the change now. A change made on a shared list
 * calls this *before* the network write, so the queue already holds what the
 * person just did even if the page is closed before the list write lands: the
 * stamp is newer than the list's, so the next reconcile pushes it to the list
 * rather than undoing it. Returns true if it changed the row.
 */
export async function setQueueProgress(target: WatchedTarget): Promise<boolean> {
	try {
		const row = await getItemByTmdbId(target.tmdb_id, target.media_type);
		if (!row || row.deleted_at) return false;
		let changed = false;
		if (target.watched !== undefined && Boolean(row.watched_at) !== target.watched) {
			await setWatched(row.id, target.watched);
			changed = true;
		}
		if (target.seasons && !sameSeasons(target.seasons, row.watched_seasons ?? [])) {
			await updateShowProgress(row.id, normalizeSeasons(target.seasons));
			changed = true;
		}
		if (target.episode !== undefined) {
			// After the seasons, which clear the place of any season they tick: read
			// the row again rather than trust the copy from before.
			const fresh = (await getItemByTmdbId(target.tmdb_id, target.media_type)) ?? row;
			if (!sameEpisode(target.episode, queuePosition(fresh))) {
				await setEpisodeProgress(
					row.id,
					target.episode?.season ?? null,
					target.episode?.episode ?? null
				);
				changed = true;
			}
		}
		if (changed) announce();
		return changed;
	} catch {
		return false;
	}
}

/**
 * Carries a change the person just made to everywhere else the title lives: the
 * queue row if it has one, then every shared list that has it (except
 * `exceptCollectionId`, the one the change was made on and has just been
 * written). The change is an explicit action, so it is stamped after whatever
 * each list holds and written unless the list already says the same. Best-effort
 * and silent: the change itself has already landed, and the next load's
 * reconcile catches anything that fails here.
 */
export async function mirrorWatchedEverywhere(
	targets: WatchedTarget[],
	opts: { exceptCollectionId?: string } = {}
): Promise<void> {
	try {
		if (targets.length === 0) return;
		if (!(await isSyncEnabled())) return;

		let personalChanged = false;
		for (const t of targets) if (await setQueueProgress(t)) personalChanged = true;

		const now = new Date().toISOString();
		const quiet = { setBusy: () => {}, setError: () => {} };
		const collections = await listCollections(quiet);
		let sharedChanged = false;
		for (const collection of collections) {
			if (collection.id === opts.exceptCollectionId) continue;
			try {
				const dek = await importDek(await openCollectionKey(collection.wrappedKey), false);
				const { items } = await fetchCollectionState(
					collection.id,
					dek,
					collection.memberDekVersion
				);
				const byKey = new Map(items.filter((i) => !i.deleted_at).map((i) => [itemKey(i), i]));
				const writes: ListWrite[] = [];
				for (const t of targets) {
					const key = `${t.media_type}:${t.tmdb_id}`;
					const item = byKey.get(key);
					if (!item) continue;
					const write: ListWrite = { key };
					if (
						t.watched !== undefined &&
						(effectiveSharedWatch(item)?.watched ?? false) !== t.watched
					) {
						write.watched = { value: t.watched, at: now, action: true };
					}
					if (t.seasons && !sameSeasons(t.seasons, effectiveSharedSeasons(item)?.seasons ?? [])) {
						write.seasons = { value: normalizeSeasons(t.seasons), at: now, action: true };
					}
					if (t.episode !== undefined && !sameEpisode(t.episode, sharedEpisodePosition(item))) {
						write.episode = { value: t.episode, at: now, action: true };
					}
					if (write.watched || write.seasons || write.episode) writes.push(write);
				}
				if (writes.length === 0) continue;
				await applyToList(collection, items, writes);
				sharedChanged = true;
			} catch {
				// One unreadable or conflicting list doesn't stop the rest.
			}
		}
		if (personalChanged || sharedChanged) announce();
	} catch {
		// Never let mirroring break the action that triggered it.
	}
}

/**
 * Called whenever the shared lists have just been loaded, with each list's
 * items already in hand: makes every holder of a title agree with the one whose
 * state is newest (see planWatchedSync). This is how another member's change
 * reaches your queue, and how a change you made offline or that failed to
 * mirror reaches the lists. Returns true when it changed the queue, so the
 * caller can reload it.
 */
export async function reconcileWatched(
	loaded: { collection: SharedCollection; items: CollectionItem[] }[]
): Promise<boolean> {
	try {
		if (loaded.length === 0 || !(await isSyncEnabled())) return false;
		await dropLegacyMeta();

		const queue: QueueState[] = (await getAll())
			.filter((i) => !i.deleted_at)
			.map((i) => ({
				key: itemKey(i),
				id: i.id,
				watched: Boolean(i.watched_at),
				watchedAt: i.watched_state_at ?? i.watched_at ?? '',
				seasons: normalizeSeasons(i.watched_seasons ?? []),
				seasonsAt: i.watched_seasons_at ?? '',
				episode: queuePosition(i),
				// A position saved before it had a stamp is dated by its row's last
				// edit, the closest thing there is; no position and no stamp is unknown.
				episodeAt: i.current_episode_at ?? (queuePosition(i) ? (i.updated_at ?? '') : '')
			}));
		const plan = planWatchedSync(
			loaded.map((l) => ({ collectionId: l.collection.id, items: l.items })),
			queue
		);

		// Queue first: local and instant, and it can't fail on the network.
		let personalChanged = false;
		for (const w of plan.queue) {
			if (w.watched) {
				await setWatched(
					w.id,
					w.watched.value,
					w.watched.value ? w.watched.at : undefined,
					w.watched.at
				);
				personalChanged = true;
			}
			if (w.seasons) {
				await updateShowProgress(w.id, w.seasons.value, w.seasons.at);
				personalChanged = true;
			}
			if (w.episode) {
				await setEpisodeProgress(
					w.id,
					w.episode.value?.season ?? null,
					w.episode.value?.episode ?? null,
					w.episode.at
				);
				personalChanged = true;
			}
		}
		for (const { collection, items } of loaded) {
			const writes = plan.lists.get(collection.id);
			if (!writes) continue;
			try {
				await applyToList(collection, items, writes);
			} catch {
				// Best-effort: the next load plans it again.
			}
		}
		if (personalChanged) announce();
		return personalChanged;
	} catch {
		return false;
	}
}
