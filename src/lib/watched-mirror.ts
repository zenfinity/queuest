// Keeps one person's watched mark in step between their queue and every shared
// list that has the title (#337).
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
// the queue wins, or Unwatch would never stick.

import { itemKey, type WatchlistItem } from './types';
import { getAll, getItemByTmdbId, setWatched, getMeta, setMeta } from './db';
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

/** One title's personal watched state, as the planner sees it. `id` is the
 * local queue row, absent for a title that's only on shared lists. */
export interface PersonalMark {
	key: string;
	id?: number;
	watched_at: string | null;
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
	mode: WatchedSyncMode
): WatchedPlan {
	const byKey = new Map(personal.map((p) => [p.key, p]));
	const plan: WatchedPlan = { setShared: [], clearShared: [], setPersonal: [] };
	for (const item of shared) {
		if (item.deleted_at) continue;
		const mine = byKey.get(itemKey(item));
		if (!mine) continue;
		const sharedAt = item.watch?.[myId] ?? null;
		const personalWatched = Boolean(mine.watched_at);
		if (personalWatched === Boolean(sharedAt)) continue;

		const key = itemKey(item);
		if (personalWatched) {
			plan.setShared.push({ key, at: mine.watched_at as string });
		} else if (mode === 'backfill' && mine.id !== undefined) {
			plan.setPersonal.push({ id: mine.id, key, at: sharedAt as string });
		} else if (mode === 'mirror') {
			plan.clearShared.push(key);
		}
	}
	return plan;
}

function hasSharedWrites(plan: WatchedPlan): boolean {
	return plan.setShared.length > 0 || plan.clearShared.length > 0;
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
	const dek = await importDek(await openCollectionKey(collection.wrappedKey), false);
	await syncCollectionItems(
		collection.id,
		dek,
		current,
		(merged) =>
			merged.map((i) => {
				const key = itemKey(i);
				if (!set.has(key) && !clear.has(key)) return i;
				const watch = { ...(i.watch ?? {}) };
				if (set.has(key)) watch[myId] = set.get(key) as string;
				else delete watch[myId];
				return { ...i, watch };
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
	watched: boolean;
}

/**
 * Brings the queue row for a title (if there is one) to `watched`, locally and
 * at once. A change made on a shared list calls this *before* the network
 * write: the queue is the source of truth, so if the page is closed between the
 * two writes, the next reconcile pushes the queue's state to the list instead
 * of undoing what the person just did. Returns true if it changed the row.
 */
export async function setQueueWatched(target: WatchedTarget): Promise<boolean> {
	try {
		const row = await getItemByTmdbId(target.tmdb_id, target.media_type);
		if (!row || row.deleted_at || Boolean(row.watched_at) === target.watched) return false;
		await setWatched(row.id, target.watched);
		announce();
		return true;
	} catch {
		return false;
	}
}

/**
 * Makes "this title is (un)watched" true everywhere this account holds it:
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
		if (targets.length === 0 || !(await isSyncEnabled())) return;

		let personalChanged = false;
		const marks: PersonalMark[] = [];
		for (const t of targets) {
			const key = `${t.media_type}:${t.tmdb_id}`;
			const row = await getItemByTmdbId(t.tmdb_id, t.media_type);
			if (row && !row.deleted_at) {
				if (Boolean(row.watched_at) !== t.watched) {
					await setWatched(row.id, t.watched);
					personalChanged = true;
				}
				const fresh = (await getItemByTmdbId(t.tmdb_id, t.media_type)) ?? row;
				marks.push({ key, id: fresh.id, watched_at: fresh.watched_at });
			} else {
				// Not in the queue: the shared lists are all there is to keep in step.
				marks.push({ key, watched_at: t.watched ? new Date().toISOString() : null });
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
		const marks: PersonalMark[] = (await getAll())
			.filter((i: WatchlistItem) => !i.deleted_at)
			.map((i) => ({ key: itemKey(i), id: i.id, watched_at: i.watched_at }));

		let personalChanged = false;
		let allApplied = opts.complete;
		for (const { collection, items } of loaded) {
			const plan = planWatchedSync(items, marks, myId, mode);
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
				const settled = personalChanged ? planWatchedSync(items, marks, myId, mode) : plan;
				await applyToList(collection, items, settled, myId);
			} catch {
				allApplied = false;
			}
		}
		if (!backfilled && allApplied) await setMeta(BACKFILL_META_KEY, '1');
		if (personalChanged) announce();
		return personalChanged;
	} catch {
		return false;
	}
}
