// Keeps one person's progress — watched marks (#337) and season progress (#329)
// — in step between their queue and every shared list that has the title.
//
// #274's rule is "watched anywhere means watched everywhere", across one
// person's memberships of a title, and a shared list is one of those
// memberships. Marks stay per person on shared lists (`watch[accountId]`) —
// nothing here touches anyone else's entry. What this adds is the link between
// YOUR OWN two records: your queue's `watched_at` and your `watch` entry on
// each shared list. Before, they met only at the boundaries (sharing a list,
// leaving one), so marking a title watched in your queue never showed your
// initial on the other members' cards, and the reverse.
//
// When the title is in your queue, the queue is the source of truth and your
// shared entries mirror it. Existing divergence gets one watched-wins backfill
// per device, so nobody loses a mark they only made in one place; after that
// the queue wins, or Unwatch would never stick. Season progress follows the same
// rule without a backfill: its shared entry (`season_watch`) is new, so there is
// no older divergence to protect.

import { itemKey, type WatchlistItem } from './types';
import {
	getAll,
	getItemByTmdbId,
	setWatched,
	updateShowProgress,
	getMeta,
	setMeta,
	deleteMeta
} from './db';
import { isSyncEnabled } from './sync';
import { importDek } from './crypto';
import {
	listCollections,
	getMyAccountId,
	openCollectionKey,
	type SharedCollection
} from './collection-actions';
import { fetchCollectionState, syncCollectionItems, type CollectionItem } from './collection-sync';

/** Fired on `window` after a mirror changed something another mounted view may
 * be showing (the queue's items, or a shared list it has open). */
export const WATCHED_MIRRORED_EVENT = 'queuest:watched-mirrored';

const BACKFILL_META_KEY = 'watched_mirror_backfilled';
// Titles the person has acted on themselves while the backfill was still
// pending. The backfill is "watched wins", which is right for a mark made in
// only one place long ago, and wrong for an Unwatch done a moment ago: seeing
// "shared still watched, queue not", it would put the mark back. An explicit
// action beats the backfill, so those titles are planned as ordinary mirrors
// (the queue wins). Cleared once the backfill completes.
const SETTLED_META_KEY = 'watched_mirror_settled';

async function readSettled(): Promise<Set<string>> {
	try {
		const raw = await getMeta(SETTLED_META_KEY);
		const parsed: unknown = raw ? JSON.parse(raw) : [];
		return new Set(
			Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === 'string') : []
		);
	} catch {
		return new Set();
	}
}

/** Records that the person just acted on these titles, if the backfill that
 * their action must beat hasn't finished yet. A no-op afterwards. */
async function noteUserAction(keys: string[]): Promise<void> {
	try {
		if ((await getMeta(BACKFILL_META_KEY)) === '1') return;
		const settled = await readSettled();
		const before = settled.size;
		for (const key of keys) settled.add(key);
		if (settled.size > before) await setMeta(SETTLED_META_KEY, JSON.stringify([...settled]));
	} catch {
		// Best-effort: without it the backfill behaves as it did.
	}
}

/** One title's personal watched state, as the planner sees it. `id` is the
 * local queue row, absent for a title that's only on shared lists. */
export interface PersonalMark {
	key: string;
	id?: number;
	/** Undefined means "not a fact I'm mirroring": leave the shared mark alone. */
	watched_at?: string | null;
	/** The seasons watched, when season progress is being mirrored. */
	seasons?: number[];
}

export type WatchedSyncMode =
	/** Existing divergence: watched wins, in both directions. One-time. */
	| 'backfill'
	/** Ongoing: the personal record wins, so Unwatch sticks. */
	| 'mirror';

export interface WatchedPlan {
	/** Shared-list entries to set, with the timestamp to carry. */
	setShared: { key: string; at: string }[];
	clearShared: string[];
	/** Queue rows to mark watched (backfill only: shared was watched, queue wasn't). */
	setPersonal: { id: number; key: string; at: string }[];
	/** Shared-list season entries to write: my seasons, stamped. */
	setSeasons: { key: string; seasons: number[]; at: string }[];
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

/**
 * What has to change for `myId`'s mark on one shared list's items to agree with
 * the personal marks. Pure: no I/O, so the rule is one place and testable.
 * Only this account's own entry is ever planned; anyone else's is not looked at.
 */
export function planWatchedSync(
	shared: CollectionItem[],
	personal: PersonalMark[],
	myId: string,
	mode: WatchedSyncMode,
	now: string = new Date().toISOString(),
	/** Titles to plan as a plain mirror (queue wins) even in backfill mode. */
	settled?: ReadonlySet<string>
): WatchedPlan {
	const byKey = new Map(personal.map((p) => [p.key, p]));
	const plan: WatchedPlan = { setShared: [], clearShared: [], setPersonal: [], setSeasons: [] };
	for (const item of shared) {
		if (item.deleted_at) continue;
		const key = itemKey(item);
		const mine = byKey.get(key);
		if (!mine) continue;

		if (mine.watched_at !== undefined) {
			const sharedAt = item.watch?.[myId] ?? null;
			const personalWatched = Boolean(mine.watched_at);
			const itemMode = settled?.has(key) ? 'mirror' : mode;
			if (personalWatched !== Boolean(sharedAt)) {
				if (personalWatched) {
					plan.setShared.push({ key, at: mine.watched_at as string });
				} else if (itemMode === 'backfill' && mine.id !== undefined) {
					plan.setPersonal.push({ id: mine.id, key, at: sharedAt as string });
				} else if (itemMode === 'mirror') {
					plan.clearShared.push(key);
				}
			}
		}

		if (mine.seasons && !sameSeasons(mine.seasons, item.season_watch?.[myId]?.seasons ?? [])) {
			plan.setSeasons.push({ key, seasons: normalizeSeasons(mine.seasons), at: now });
		}
	}
	return plan;
}

function hasSharedWrites(plan: WatchedPlan): boolean {
	return plan.setShared.length > 0 || plan.clearShared.length > 0 || plan.setSeasons.length > 0;
}

/** Pushes the shared-side part of a plan: one write per list, and only this
 * account's `watch` entry on the planned titles. */
async function applyToList(
	collection: SharedCollection,
	current: CollectionItem[],
	plan: WatchedPlan,
	myId: string
): Promise<void> {
	if (!hasSharedWrites(plan)) return;
	const set = new Map(plan.setShared.map((s) => [s.key, s.at]));
	const clear = new Set(plan.clearShared);
	const seasons = new Map(plan.setSeasons.map((s) => [s.key, s]));
	const dek = await importDek(await openCollectionKey(collection.wrappedKey), false);
	await syncCollectionItems(
		collection.id,
		dek,
		current,
		(merged) =>
			merged.map((i) => {
				const key = itemKey(i);
				let next = i;
				if (set.has(key) || clear.has(key)) {
					const watch = { ...(i.watch ?? {}) };
					if (set.has(key)) watch[myId] = set.get(key) as string;
					else delete watch[myId];
					next = { ...next, watch };
				}
				const mine = seasons.get(key);
				if (mine) {
					// An empty list with a newer stamp is kept on purpose: it's how
					// "I cleared my seasons" wins a merge against a stale copy.
					next = {
						...next,
						season_watch: {
							...(i.season_watch ?? {}),
							[myId]: { seasons: mine.seasons, at: mine.at }
						}
					};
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
}

/**
 * Brings the queue row for a title (if there is one) to the target state,
 * locally and at once. A change made on a shared list calls this *before* the
 * network write: the queue is the source of truth, so if the page is closed
 * between the two writes, the next reconcile pushes the queue's state to the
 * list instead of undoing what the person just did. Returns true if it changed
 * the row.
 */
export async function setQueueProgress(target: WatchedTarget): Promise<boolean> {
	await noteUserAction([`${target.media_type}:${target.tmdb_id}`]);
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
		if (changed) announce();
		return changed;
	} catch {
		return false;
	}
}

/**
 * Makes "this title is (un)watched, at these seasons" true everywhere this
 * account holds it:
 * brings its queue row into line if it has one, then sets or clears this
 * account's `watch` entry on every shared list that has it. Called after a
 * change in the queue (the row is already updated, so step one is a no-op) or
 * in a shared list (pass that list as `exceptCollectionId`, since it was just
 * written). Best-effort and silent: the change the person made has already
 * landed locally, and the next load's reconcile catches anything that fails.
 */
export async function mirrorWatchedEverywhere(
	targets: WatchedTarget[],
	opts: { exceptCollectionId?: string } = {}
): Promise<void> {
	try {
		if (targets.length === 0) return;
		await noteUserAction(targets.map((t) => `${t.media_type}:${t.tmdb_id}`));
		if (!(await isSyncEnabled())) return;

		let personalChanged = false;
		const marks: PersonalMark[] = [];
		const now = new Date().toISOString();
		for (const t of targets) {
			const key = `${t.media_type}:${t.tmdb_id}`;
			const row = await getItemByTmdbId(t.tmdb_id, t.media_type);
			if (row && !row.deleted_at) {
				if (await setQueueProgress(t)) personalChanged = true;
				const fresh = (await getItemByTmdbId(t.tmdb_id, t.media_type)) ?? row;
				marks.push({
					key,
					id: fresh.id,
					watched_at: fresh.watched_at,
					seasons: fresh.watched_seasons ?? []
				});
			} else {
				// Not in the queue: the shared lists are all there is to keep in step.
				marks.push({
					key,
					...(t.watched !== undefined ? { watched_at: t.watched ? now : null } : {}),
					...(t.seasons ? { seasons: normalizeSeasons(t.seasons) } : {})
				});
			}
		}

		const quiet = { setBusy: () => {}, setError: () => {} };
		const collections = await listCollections(quiet);
		const myId = await getMyAccountId(collections);
		let sharedChanged = false;
		if (myId) {
			for (const collection of collections) {
				if (collection.id === opts.exceptCollectionId) continue;
				try {
					const dek = await importDek(await openCollectionKey(collection.wrappedKey), false);
					const { items } = await fetchCollectionState(
						collection.id,
						dek,
						collection.memberDekVersion
					);
					const plan = planWatchedSync(items, marks, myId, 'mirror');
					if (!hasSharedWrites(plan)) continue;
					await applyToList(collection, items, plan, myId);
					sharedChanged = true;
				} catch {
					// One unreadable or conflicting list doesn't stop the rest.
				}
			}
		}
		if (personalChanged || sharedChanged) announce();
	} catch {
		// Never let mirroring break the action that triggered it.
	}
}

/**
 * Called whenever the shared lists have just been loaded, with each list's
 * items already in hand: pushes this account's `watch` entry wherever it
 * disagrees with the queue (mirror writes are network calls, so they can fail
 * or happen offline). The first run on a device is the watched-wins backfill;
 * after that the queue wins. `complete` is false when any list failed to load —
 * the backfill is then left for next time rather than recorded as done.
 * Returns true when it changed the queue, so the caller can reload it.
 */
export async function reconcileWatched(
	loaded: { collection: SharedCollection; items: CollectionItem[] }[],
	opts: { complete: boolean }
): Promise<boolean> {
	try {
		if (loaded.length === 0 || !(await isSyncEnabled())) return false;
		const myId = await getMyAccountId(loaded.map((l) => l.collection));
		if (!myId) return false;

		const backfilled = (await getMeta(BACKFILL_META_KEY)) === '1';
		const mode: WatchedSyncMode = backfilled ? 'mirror' : 'backfill';
		const settled = backfilled ? undefined : await readSettled();
		const marks: PersonalMark[] = (await getAll())
			.filter((i: WatchlistItem) => !i.deleted_at)
			.map((i) => ({
				key: itemKey(i),
				id: i.id,
				watched_at: i.watched_at,
				seasons: i.watched_seasons ?? []
			}));

		let personalChanged = false;
		let allApplied = opts.complete;
		for (const { collection, items } of loaded) {
			const plan = planWatchedSync(items, marks, myId, mode, undefined, settled);
			// Queue first, and into `marks`, so a later list sees the title as
			// watched too instead of planning to clear it again.
			for (const p of plan.setPersonal) {
				await setWatched(p.id, true, p.at);
				const mark = marks.find((m) => m.key === p.key);
				if (mark) mark.watched_at = p.at;
				personalChanged = true;
			}
			try {
				// Recompute after the queue changes: titles just marked watched there
				// now also need setting on this list.
				const replanned = personalChanged
					? planWatchedSync(items, marks, myId, mode, undefined, settled)
					: plan;
				await applyToList(collection, items, replanned, myId);
			} catch {
				allApplied = false;
			}
		}
		if (!backfilled && allApplied) {
			await setMeta(BACKFILL_META_KEY, '1');
			try {
				await deleteMeta(SETTLED_META_KEY);
			} catch {
				// harmless: the list is only consulted while the backfill is pending
			}
		}
		if (personalChanged) announce();
		return personalChanged;
	} catch {
		return false;
	}
}
