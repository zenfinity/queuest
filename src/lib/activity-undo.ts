// Undo from the activity log (#345): which entries can be undone right now, and
// why one can't. This is the pure half. It reads an entry, the log it is in and a
// snapshot of what the queue or the list looks like now, and says "ready",
// "undone", or "blocked, because …". Doing the undo is in undo-actions.ts (your
// own queue) and collection-actions.ts (a shared list), and both check again at
// the moment of the write: this snapshot is only what the screen was drawn from.
//
// The rules (from the issue):
//   - Undo is a new action. It writes the old state as a fresh change, through
//     the normal sync and merge paths, and logs it as an entry that `undoes` the
//     first. Nothing is rewound and nothing is deleted from the log.
//   - A newer change to the same title is never overwritten. If the title is no
//     longer in the state the entry left it in, Undo is not offered and the entry
//     says why.
//   - An undo is itself an entry, so undoing it is the redo.
import { newestFirst, type ActivityEntry, type ActivityKind } from './activity';

/** The kinds undo covers. Imports, creating, deleting and sharing a list, and
 * joining or leaving one are larger, or involve other people's access. */
const UNDOABLE: ReadonlySet<ActivityKind> = new Set<ActivityKind>([
	'added',
	'removed',
	'watched',
	'seasons',
	'tagged',
	'untagged',
	'list-renamed'
]);

export type UndoStatus =
	/** Not something undo covers. */
	| { state: 'none' }
	/** An entry in the log reverses it. */
	| { state: 'undone' }
	/** Could be undone but isn't, and why: short enough to show beside the entry. */
	| { state: 'blocked'; reason: string }
	| { state: 'ready' };

/** A title in your own queue as it is now, removed or not. */
export interface QueueTitleNow {
	removed: boolean;
	watched: boolean;
	seasons: number[];
	/** The personal lists it is in. */
	lists: string[];
}

/** A title in a shared list as it is now (only titles that are in it). */
export interface SharedTitleNow {
	watched: boolean;
	seasons: number[];
}

export type UndoContext =
	| {
			scope: 'personal';
			/** Every row in the queue, including removed ones, by `media_type:tmdb_id`. */
			titles: ReadonlyMap<string, QueueTitleNow>;
			/** The personal lists that exist. */
			lists: ReadonlySet<string>;
			/** The shared lists this account owns (only an owner can rename one). */
			ownedShared: ReadonlyArray<{ id: string; name: string }>;
	  }
	| {
			scope: 'shared';
			titles: ReadonlyMap<string, SharedTitleNow>;
			/** Removing a title is the owner's, in the UI (see removeItemsFromSharedCollection). */
			isOwner: boolean;
	  };

const KEY_RE = /^(movie|tv):(\d+)$/;

/** `movie:42` as the parts a lookup needs. */
export function parseTitleKey(
	key: string | undefined
): { media_type: 'movie' | 'tv'; tmdb_id: number } | null {
	const m = key ? KEY_RE.exec(key) : null;
	return m ? { media_type: m[1] as 'movie' | 'tv', tmdb_id: Number(m[2]) } : null;
}

const sameSeasons = (a: readonly number[], b: readonly number[]) =>
	a.length === b.length && a.every((n) => b.includes(n));

/**
 * What has happened to the same title since the entry that still stands: later
 * entries on it, leaving out the ones that were taken back (an entry with an
 * undo, and an undo of something later still), since those cancel out and the
 * title is where it was.
 */
function laterChanges(entry: ActivityEntry, log: ActivityEntry[]): ActivityEntry[] {
	const newer = log.filter(
		(e) => e.id !== entry.id && e.key === entry.key && newestFirst(e, entry) < 0
	);
	const newerIds = new Set(newer.map((e) => e.id));
	const undone = new Set(log.map((e) => e.undoes).filter((id): id is string => !!id));
	return newer.filter((e) => !undone.has(e.id) && !(e.undoes && newerIds.has(e.undoes)));
}

/** Which later entries count as a change to what this entry did. Undoing an add
 * takes the whole title away, so anything since matters; the rest only care
 * about their own kind of change. */
function concerns(entry: ActivityEntry, later: ActivityEntry): boolean {
	switch (entry.kind) {
		case 'watched':
		case 'seasons':
			return later.kind === entry.kind;
		case 'added':
			return true;
		case 'removed':
			return later.kind === 'added' || later.kind === 'removed';
		case 'tagged':
		case 'untagged':
			return (
				later.kind === 'added' ||
				later.kind === 'removed' ||
				((later.kind === 'tagged' || later.kind === 'untagged') && later.list === entry.list)
			);
		default:
			return false;
	}
}

const CHANGED = 'Changed since';
const blocked = (reason: string): UndoStatus => ({ state: 'blocked', reason });

/** Which list a rename was about, when it can be told: a personal list, or a
 * shared list you own. The entry only has names, and they can be shared by a
 * personal list and a shared one (promoting a list gives it the same name), so
 * a rename is only undone when exactly one list has the name it was given. */
export type RenameTarget =
	{ kind: 'personal' } | { kind: 'shared'; id: string } | { kind: 'blocked'; reason: string };

export function resolveRename(
	entry: ActivityEntry,
	ctx: Extract<UndoContext, { scope: 'personal' }>
): RenameTarget {
	const from = entry.from?.name;
	const to = entry.to?.name;
	if (!from || !to) return { kind: 'blocked', reason: 'Can’t be undone' };
	const personal = ctx.lists.has(to);
	const shared = ctx.ownedShared.filter((c) => c.name === to);
	if (personal && shared.length > 0) return { kind: 'blocked', reason: 'Two lists have this name' };
	if (shared.length > 1) return { kind: 'blocked', reason: 'Two lists have this name' };
	if (!personal && shared.length === 0) return { kind: 'blocked', reason: CHANGED };
	// Putting the old name back must not land on a list that has it now.
	if (ctx.lists.has(from) || ctx.ownedShared.some((c) => c.name === from)) {
		return { kind: 'blocked', reason: 'A list has that name now' };
	}
	return personal ? { kind: 'personal' } : { kind: 'shared', id: shared[0].id };
}

/**
 * Whether an entry can be undone now. `log` is the log the entry is in (your own,
 * or that shared list's), since an undo and what came after it live beside it.
 */
export function undoStatus(
	entry: ActivityEntry,
	log: ActivityEntry[],
	ctx: UndoContext
): UndoStatus {
	if (!UNDOABLE.has(entry.kind)) return { state: 'none' };
	if (log.some((e) => e.undoes === entry.id)) return { state: 'undone' };

	if (entry.kind === 'list-renamed') {
		if (ctx.scope !== 'personal') return { state: 'none' };
		const target = resolveRename(entry, ctx);
		return target.kind === 'blocked' ? blocked(target.reason) : { state: 'ready' };
	}

	if (!parseTitleKey(entry.key)) return blocked('Can’t be undone');
	const key = entry.key as string;
	const later = laterChanges(entry, log).filter((e) => concerns(entry, e));

	if (ctx.scope === 'personal') {
		const title = ctx.titles.get(key);
		switch (entry.kind) {
			case 'removed':
				if (!title) return blocked('Can’t be restored any more');
				if (!title.removed) return blocked('Added again since');
				return later.length > 0 ? blocked(CHANGED) : { state: 'ready' };
			case 'watched': {
				const { from, to } = entry;
				if (typeof from?.watched !== 'boolean' || typeof to?.watched !== 'boolean') {
					return blocked('Can’t be undone');
				}
				if (!title || title.removed) return blocked('Removed since');
				if (title.watched !== to.watched || later.length > 0) return blocked(CHANGED);
				return { state: 'ready' };
			}
			case 'seasons': {
				const { from, to } = entry;
				if (!from?.seasons || !to?.seasons) return blocked('Can’t be undone');
				if (!title || title.removed) return blocked('Removed since');
				if (!sameSeasons(title.seasons, to.seasons) || later.length > 0) return blocked(CHANGED);
				return { state: 'ready' };
			}
			case 'added':
				if (!title || title.removed) return blocked('Removed since');
				return later.length > 0 ? blocked(CHANGED) : { state: 'ready' };
			case 'tagged':
			case 'untagged': {
				if (!entry.list) return blocked('Can’t be undone');
				if (!title || title.removed) return blocked('Removed since');
				const inList = title.lists.includes(entry.list);
				if (inList !== (entry.kind === 'tagged') || later.length > 0) return blocked(CHANGED);
				return { state: 'ready' };
			}
		}
		return { state: 'none' };
	}

	// A shared list.
	const title = ctx.titles.get(key);
	switch (entry.kind) {
		case 'removed':
			if (title) return blocked('Added again since');
			return later.length > 0 ? blocked(CHANGED) : { state: 'ready' };
		case 'watched': {
			const { from, to } = entry;
			if (typeof from?.watched !== 'boolean' || typeof to?.watched !== 'boolean') {
				return blocked('Can’t be undone');
			}
			if (!title) return blocked('Removed since');
			if (title.watched !== to.watched || later.length > 0) return blocked(CHANGED);
			return { state: 'ready' };
		}
		case 'seasons': {
			const { from, to } = entry;
			if (!from?.seasons || !to?.seasons) return blocked('Can’t be undone');
			if (!title) return blocked('Removed since');
			if (!sameSeasons(title.seasons, to.seasons) || later.length > 0) return blocked(CHANGED);
			return { state: 'ready' };
		}
		case 'added':
			if (!title) return blocked('Removed since');
			if (later.length > 0) return blocked(CHANGED);
			if (!ctx.isOwner) return blocked('Only the owner removes titles');
			return { state: 'ready' };
	}
	return { state: 'none' };
}
