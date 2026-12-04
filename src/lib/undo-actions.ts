// Doing an undo from the activity log (#345). What can be undone, and why not,
// is activity-undo.ts; this is the part that writes.
//
// An undo is an ordinary change made now. It goes through the same functions and
// the same sync and merge paths a person's own action does, is stamped now, and is
// logged as an entry that `undoes` the one it reverses. It never edits or removes
// an entry. And it checks again at the moment of the write, against the queue or
// the list as it is then (on a shared list, inside the push, on the freshly
// merged list), because the screen it was offered on may be stale: if the title
// has changed since, nothing is written and the reason comes back.
import {
	getAllIncludingDeleted,
	getItemByTmdbId,
	nowIso,
	removeItem,
	removeQueueTag,
	addQueueTag,
	renameCollectionTag,
	restoreItem,
	setWatched,
	updateShowProgress
} from './db';
import { readPersonalActivity, recordActivity } from './activity-log';
import type { ActivityEntry } from './activity';
import {
	parseTitleKey,
	resolveRename,
	undoStatus,
	type QueueTitleNow,
	type SharedTitleNow,
	type UndoContext,
	type UndoStatus
} from './activity-undo';
import { activeQueueTags, itemKey, type SearchResult, type WatchlistItem } from './types';
import { getQueueColors, renameCollectionColor } from './queue-colors';
import { mirrorWatchedEverywhere, setQueueProgress } from './watched-mirror';
import {
	effectiveSharedSeasons,
	effectiveSharedWatch,
	fetchCollectionState,
	isSharedWatched,
	sharedSeasonList,
	stampAfter,
	syncCollectionItems,
	type CollectionItem
} from './collection-sync';
import {
	actorIn,
	openCollectionKey,
	renameSharedCollection,
	toCollectionItem,
	type SharedCollection
} from './collection-actions';
import { importDek } from './crypto';

export type UndoOutcome = { ok: true } | { ok: false; reason: string };

const OK: UndoOutcome = { ok: true };
const fail = (reason: string): UndoOutcome => ({ ok: false, reason });

function reasonOf(status: UndoStatus): string {
	if (status.state === 'blocked') return status.reason;
	if (status.state === 'undone') return 'Already undone';
	return 'Can’t be undone';
}

const refusal = (status: UndoStatus): UndoOutcome => fail(reasonOf(status));

const sortedSeasons = (seasons: readonly number[]) => [...seasons].sort((a, b) => a - b);

// ── Your own queue and lists ─────────────────────────────────────────────────

/** Your queue as undo reads it: every row, removed ones too, and the lists. */
export async function readQueueUndoContext(
	collections: SharedCollection[] = []
): Promise<Extract<UndoContext, { scope: 'personal' }>> {
	const rows = await getAllIncludingDeleted();
	const titles = new Map<string, QueueTitleNow>();
	const lists = new Set<string>(Object.keys(getQueueColors()));
	for (const row of rows) {
		const removed = Boolean(row.deleted_at);
		titles.set(itemKey(row), {
			removed,
			watched: Boolean(row.watched_at),
			seasons: sortedSeasons(row.watched_seasons ?? []),
			lists: activeQueueTags(row)
		});
		if (!removed) for (const tag of activeQueueTags(row)) lists.add(tag);
	}
	return {
		scope: 'personal',
		titles,
		lists,
		ownedShared: collections
			.filter((c) => c.role === 'owner')
			.map((c) => ({ id: c.id, name: c.name }))
	};
}

/**
 * Undoes an entry from your own log (#345): a change to your queue or your
 * personal lists, or the rename of a list (yours, or a shared list you own).
 * `collections` are the shared lists you are in, which a rename needs to find
 * the list it was about.
 */
export async function undoPersonalEntry(
	entry: ActivityEntry,
	collections: SharedCollection[] = []
): Promise<UndoOutcome> {
	try {
		const [log, ctx] = await Promise.all([
			readPersonalActivity(),
			readQueueUndoContext(collections)
		]);
		const status = undoStatus(entry, log, ctx);
		if (status.state !== 'ready') return refusal(status);

		if (entry.kind === 'list-renamed') return await undoRename(entry, ctx, collections);

		const parts = parseTitleKey(entry.key);
		const row = parts && (await getItemByTmdbId(parts.tmdb_id, parts.media_type));
		if (!parts || !row) return fail('Can’t be undone');
		const base = { key: itemKey(row), title: row.title, undoes: entry.id };
		const { from, to } = entry;

		switch (entry.kind) {
			case 'watched': {
				await setWatched(row.id, from!.watched!);
				await recordActivity([
					{
						kind: 'watched',
						...base,
						from: { watched: to!.watched },
						to: { watched: from!.watched }
					}
				]);
				// Your mark on any shared list with this title follows, as it does when
				// you make the change by hand (#337).
				void mirrorWatchedEverywhere([{ ...parts, watched: from!.watched }]);
				return OK;
			}
			case 'seasons': {
				await updateShowProgress(row.id, from!.seasons!);
				await recordActivity([
					{
						kind: 'seasons',
						...base,
						from: { seasons: sortedSeasons(to!.seasons!) },
						to: { seasons: sortedSeasons(from!.seasons!) }
					}
				]);
				void mirrorWatchedEverywhere([{ ...parts, seasons: from!.seasons! }]);
				return OK;
			}
			case 'added': {
				await removeItem(row.id);
				await recordActivity([
					{
						kind: 'removed',
						...base,
						from: {
							watched: Boolean(row.watched_at),
							seasons: sortedSeasons(row.watched_seasons ?? [])
						}
					}
				]);
				return OK;
			}
			case 'removed': {
				if (!(await restoreItem(row.id))) return fail('Can’t be restored any more');
				await recordActivity([{ kind: 'added', ...base }]);
				return OK;
			}
			case 'tagged': {
				await removeQueueTag(row.id, entry.list!);
				await recordActivity([{ kind: 'untagged', ...base, list: entry.list }]);
				return OK;
			}
			case 'untagged': {
				await addQueueTag(row.id, entry.list!);
				await recordActivity([{ kind: 'tagged', ...base, list: entry.list }]);
				return OK;
			}
		}
		return fail('Can’t be undone');
	} catch (e) {
		return fail(e instanceof Error ? e.message : 'Could not undo that.');
	}
}

/** Puts a list's old name back: a personal list across its titles and its color, or
 * a shared list you own on the server. */
async function undoRename(
	entry: ActivityEntry,
	ctx: Extract<UndoContext, { scope: 'personal' }>,
	collections: SharedCollection[]
): Promise<UndoOutcome> {
	const target = resolveRename(entry, ctx);
	if (target.kind === 'blocked') return fail(target.reason);
	const was = entry.from!.name!;
	const now = entry.to!.name!;

	if (target.kind === 'personal') {
		await renameCollectionTag(now, was);
		renameCollectionColor(now, was);
		await recordActivity([
			{ kind: 'list-renamed', list: was, from: { name: now }, to: { name: was }, undoes: entry.id }
		]);
		return OK;
	}

	const collection = collections.find((c) => c.id === target.id);
	if (!collection) return fail('Changed since');
	let error = '';
	const renamed = await renameSharedCollection(
		collection,
		was,
		{ setBusy: () => {}, setError: (e) => (error = e) },
		entry.id
	);
	return renamed ? OK : fail(error || 'Could not rename this list.');
}

// ── A shared list ────────────────────────────────────────────────────────────

/** A shared list as undo reads it: the titles that are in it, and what they say. */
export function sharedUndoContext(items: CollectionItem[], isOwner: boolean): UndoContext {
	const titles = new Map<string, SharedTitleNow>();
	for (const item of items) {
		if (item.deleted_at) continue;
		titles.set(itemKey(item), {
			watched: isSharedWatched(item),
			seasons: sharedSeasonList(item)
		});
	}
	return { scope: 'shared', titles, isOwner };
}

/** Thrown from inside a shared write when the list is no longer as the entry left
 * it. Nothing has been pushed when it is thrown. */
class UndoBlocked extends Error {}

/** One title by id, from TMDB through our own endpoint: all an entry that put a
 * removed title back has to go on is which title it was. */
async function lookupTitle(key: string): Promise<SearchResult | null> {
	const parts = parseTitleKey(key);
	if (!parts) return null;
	try {
		const res = await fetch(`/api/title?type=${parts.media_type}&id=${parts.tmdb_id}`);
		return res.ok ? ((await res.json()) as SearchResult) : null;
	} catch {
		return null;
	}
}

/** A title from the lookup, as the row a shared item is made from, carrying the
 * watched state the entry recorded. */
function rowFromLookup(
	result: SearchResult,
	state: { watched: boolean; seasons: number[] },
	now: string
): WatchlistItem {
	return {
		id: 0,
		tmdb_id: result.id,
		media_type: result.media_type,
		title: result.title,
		poster_path: result.poster_path,
		overview: result.overview,
		year: result.year,
		providers: result.providers,
		rentable: result.rentable,
		runtime_minutes: result.runtime_minutes,
		seasons: result.seasons,
		release: result.release,
		genres: result.genres,
		cast: result.cast,
		director: result.director,
		director_id: result.director_id,
		creator: result.creator,
		imdb_id: result.imdb_id,
		backdrop_path: result.backdrop_path,
		watched_seasons: sortedSeasons(state.seasons),
		watched_seasons_at: now,
		added_at: now,
		watched_at: state.watched ? now : null,
		watched_state_at: now,
		updated_at: now,
		queue_tags: {}
	};
}

/**
 * Undoes an entry from a shared list's log (#345). Any member may undo what
 * anyone did, within what the UI lets them do by hand: removing a title is the
 * owner's, so undoing an add is too. The list is read fresh, the entry checked
 * against it, and then checked again inside the write, on the list as merged with
 * whatever landed meanwhile, so a change made since is never overwritten.
 */
export async function undoSharedEntry(
	collection: SharedCollection,
	entry: ActivityEntry
): Promise<UndoOutcome> {
	try {
		const parts = parseTitleKey(entry.key);
		if (!parts || !entry.key) return fail('Can’t be undone');
		const key = entry.key;
		const isOwner = collection.role === 'owner';

		const dek = await importDek(await openCollectionKey(collection.wrappedKey), false);
		const state = await fetchCollectionState(collection.id, dek, collection.memberDekVersion);
		const status = undoStatus(entry, state.activity, sharedUndoContext(state.items, isOwner));
		if (status.state !== 'ready') return refusal(status);

		const now = nowIso();
		const actor = await actorIn(collection);
		const { from } = entry;

		let restored: CollectionItem | null = null;
		if (entry.kind === 'removed') {
			// Before the write, so a title that can't be looked up leaves the list alone.
			if (!actor) return fail('Could not confirm your membership in this list.');
			const found = await lookupTitle(key);
			if (!found) return fail('Couldn’t look that title up. Try again.');
			restored = toCollectionItem(
				rowFromLookup(
					found,
					{ watched: from?.watched ?? false, seasons: from?.seasons ?? [] },
					now
				),
				actor
			);
		}

		try {
			await syncCollectionItems(
				collection.id,
				dek,
				state.items,
				(merged) => {
					// The check that counts: on the list as it is at the moment of the push.
					// (The log isn't to hand here, and was read just above.)
					const again = undoStatus(entry, [], sharedUndoContext(merged, isOwner));
					if (again.state !== 'ready') throw new UndoBlocked(reasonOf(again));
					return applySharedUndo(merged, entry, key, now, restored);
				},
				collection.memberDekVersion,
				{ actor, at: now, undoes: entry.id }
			);
		} catch (e) {
			if (e instanceof UndoBlocked) return fail(e.message);
			throw e;
		}

		// A watched change belongs to the title everywhere (#337, #342): your queue
		// row follows the list, and so does any other shared list with it. Done after
		// the write, not before as a hand-made change is, so a change that was refused
		// can't leave your queue ahead of the list and be pushed onto it later.
		if (entry.kind === 'watched' || entry.kind === 'seasons') {
			const target = {
				...parts,
				...(entry.kind === 'watched' ? { watched: from!.watched } : { seasons: from!.seasons! })
			};
			await setQueueProgress(target);
			void mirrorWatchedEverywhere([target], { exceptCollectionId: collection.id });
		}
		return OK;
	} catch (e) {
		return fail(e instanceof Error ? e.message : 'Could not undo that. Try again.');
	}
}

/** The shared list with the entry's change taken back. */
function applySharedUndo(
	merged: CollectionItem[],
	entry: ActivityEntry,
	key: string,
	now: string,
	restored: CollectionItem | null
): CollectionItem[] {
	const { from } = entry;
	switch (entry.kind) {
		case 'watched':
			return merged.map((i) =>
				itemKey(i) !== key
					? i
					: {
							...i,
							shared_watch: {
								watched: from!.watched!,
								at: stampAfter(effectiveSharedWatch(i)?.at, now)
							}
						}
			);
		case 'seasons':
			return merged.map((i) =>
				itemKey(i) !== key
					? i
					: {
							...i,
							shared_seasons: {
								seasons: sortedSeasons(from!.seasons!),
								at: stampAfter(effectiveSharedSeasons(i)?.at, now)
							}
						}
			);
		case 'added':
			return merged.filter((i) => itemKey(i) !== key);
		case 'removed':
			return [...merged.filter((i) => itemKey(i) !== key), restored as CollectionItem];
		default:
			return merged;
	}
}
