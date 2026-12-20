import { describe, it, expect } from 'vitest';
import type { ActivityEntry } from './activity';
import {
	parseTitleKey,
	resolveRename,
	undoStatus,
	type QueueTitleNow,
	type SharedTitleNow,
	type UndoContext
} from './activity-undo';

const at = (n: number) => new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString();

function entry(over: Partial<ActivityEntry> & Pick<ActivityEntry, 'id' | 'kind'>): ActivityEntry {
	return { at: at(1), key: 'tv:1', title: 'Severance', ...over };
}

function personal(
	titles: Record<string, Partial<QueueTitleNow>> = {},
	over: { lists?: string[]; owned?: { id: string; name: string }[] } = {}
): UndoContext {
	return {
		scope: 'personal',
		titles: new Map(
			Object.entries(titles).map(([key, t]) => [
				key,
				{ removed: false, watched: false, seasons: [], lists: [], ...t }
			])
		),
		lists: new Set(over.lists ?? []),
		ownedShared: over.owned ?? []
	};
}

function shared(titles: Record<string, Partial<SharedTitleNow>> = {}, isOwner = true): UndoContext {
	return {
		scope: 'shared',
		titles: new Map(
			Object.entries(titles).map(([key, t]) => [key, { watched: false, seasons: [], ...t }])
		),
		isOwner
	};
}

const status = (e: ActivityEntry, log: ActivityEntry[], ctx: UndoContext) =>
	undoStatus(e, log, ctx);
const ready = { state: 'ready' };
const blocked = (reason: string) => ({ state: 'blocked', reason });

describe('parseTitleKey', () => {
	it('reads media type and id, and nothing else', () => {
		expect(parseTitleKey('tv:42')).toEqual({ media_type: 'tv', tmdb_id: 42 });
		expect(parseTitleKey('movie:7')).toEqual({ media_type: 'movie', tmdb_id: 7 });
		expect(parseTitleKey('person:7')).toBeNull();
		expect(parseTitleKey('tv:x')).toBeNull();
		expect(parseTitleKey(undefined)).toBeNull();
	});
});

describe('what undo covers', () => {
	it.each(['imported', 'list-created', 'list-deleted', 'list-shared', 'joined', 'left'] as const)(
		'does not offer undo for %s',
		(kind) => {
			const e = entry({ id: 'a', kind, list: 'x', count: 3 });
			expect(status(e, [e], personal())).toEqual({ state: 'none' });
		}
	);

	it('a shared list’s log has no list renames to undo', () => {
		const e = entry({ id: 'a', kind: 'list-renamed', from: { name: 'a' }, to: { name: 'b' } });
		expect(status(e, [e], shared())).toEqual({ state: 'none' });
	});
});

describe('a mark of watched, in your queue', () => {
	const e = entry({
		id: 'w1',
		kind: 'watched',
		from: { watched: false },
		to: { watched: true }
	});

	it('can be undone while the title is still marked as the entry left it', () => {
		expect(status(e, [e], personal({ 'tv:1': { watched: true } }))).toEqual(ready);
	});

	it('is blocked once the title is not in that state, or was removed', () => {
		expect(status(e, [e], personal({ 'tv:1': { watched: false } }))).toEqual(
			blocked('Changed since')
		);
		expect(status(e, [e], personal({ 'tv:1': { watched: true, removed: true } }))).toEqual(
			blocked('Removed since')
		);
		expect(status(e, [e], personal())).toEqual(blocked('Removed since'));
	});

	it('is blocked by a later mark even when the state matches again', () => {
		const flipped = entry({
			id: 'w2',
			at: at(2),
			kind: 'watched',
			from: { watched: false },
			to: { watched: true }
		});
		expect(status(e, [flipped, e], personal({ 'tv:1': { watched: true } }))).toEqual(
			blocked('Changed since')
		);
		// ...and the later one is the one that can be undone.
		expect(status(flipped, [flipped, e], personal({ 'tv:1': { watched: true } }))).toEqual(ready);
	});

	it('is not blocked by a later change to something else on the title', () => {
		const later = entry({
			id: 's1',
			at: at(2),
			kind: 'seasons',
			from: { seasons: [] },
			to: { seasons: [1] }
		});
		expect(status(e, [later, e], personal({ 'tv:1': { watched: true, seasons: [1] } }))).toEqual(
			ready
		);
	});

	it('is undone once an entry says it undid it', () => {
		const undid = entry({
			id: 'u1',
			at: at(2),
			kind: 'watched',
			from: { watched: true },
			to: { watched: false },
			undoes: 'w1'
		});
		expect(status(e, [undid, e], personal({ 'tv:1': { watched: false } }))).toEqual({
			state: 'undone'
		});
		// Undoing the undo is the redo: it is offered while the state is what the undo left.
		expect(status(undid, [undid, e], personal({ 'tv:1': { watched: false } }))).toEqual(ready);
	});

	it('an entry without its before and after cannot be undone', () => {
		const bare = entry({ id: 'w3', kind: 'watched' });
		expect(status(bare, [bare], personal({ 'tv:1': {} }))).toEqual(blocked('Can’t be undone'));
	});
});

describe('season progress, in your queue', () => {
	const e = entry({
		id: 's1',
		kind: 'seasons',
		from: { seasons: [1] },
		to: { seasons: [1, 2] }
	});

	it('can be undone while the seasons are what the entry set, in any order', () => {
		expect(status(e, [e], personal({ 'tv:1': { seasons: [2, 1] } }))).toEqual(ready);
	});

	it('is blocked when the seasons have changed since', () => {
		expect(status(e, [e], personal({ 'tv:1': { seasons: [1, 2, 3] } }))).toEqual(
			blocked('Changed since')
		);
	});
});

describe('an add, in your queue', () => {
	const e = entry({ id: 'a1', kind: 'added' });

	it('can be undone while the title is there and nothing has happened to it', () => {
		expect(status(e, [e], personal({ 'tv:1': {} }))).toEqual(ready);
	});

	it('is blocked once the title is gone', () => {
		expect(status(e, [e], personal({ 'tv:1': { removed: true } }))).toEqual(
			blocked('Removed since')
		);
	});

	it('is blocked by anything done to the title since: undoing an add takes it all away', () => {
		const watched = entry({
			id: 'w1',
			at: at(2),
			kind: 'watched',
			from: { watched: false },
			to: { watched: true }
		});
		expect(status(e, [watched, e], personal({ 'tv:1': { watched: true } }))).toEqual(
			blocked('Changed since')
		);
	});

	it('is not blocked by a change that was taken back', () => {
		const watched = entry({
			id: 'w1',
			at: at(2),
			kind: 'watched',
			from: { watched: false },
			to: { watched: true }
		});
		const undid = entry({
			id: 'u1',
			at: at(3),
			kind: 'watched',
			from: { watched: true },
			to: { watched: false },
			undoes: 'w1'
		});
		expect(status(e, [undid, watched, e], personal({ 'tv:1': {} }))).toEqual(ready);
	});

	it('is still blocked by an undo of something older than the add', () => {
		const old = entry({
			id: 'w0',
			at: at(0),
			kind: 'watched',
			from: { watched: false },
			to: { watched: true }
		});
		const undid = entry({
			id: 'u1',
			at: at(2),
			kind: 'watched',
			from: { watched: true },
			to: { watched: false },
			undoes: 'w0'
		});
		expect(status(e, [undid, e, old], personal({ 'tv:1': {} }))).toEqual(blocked('Changed since'));
	});

	it('never looks at other titles', () => {
		const other = entry({ id: 'x', at: at(2), key: 'tv:2', kind: 'removed' });
		expect(status(e, [other, e], personal({ 'tv:1': {}, 'tv:2': { removed: true } }))).toEqual(
			ready
		);
	});
});

describe('a removal, in your queue', () => {
	const e = entry({ id: 'r1', kind: 'removed', from: { watched: true, seasons: [1] } });

	it('can be undone while the title is still removed', () => {
		expect(status(e, [e], personal({ 'tv:1': { removed: true } }))).toEqual(ready);
	});

	it('is blocked when the title is back, or can no longer be found', () => {
		expect(status(e, [e], personal({ 'tv:1': {} }))).toEqual(blocked('Added again since'));
		expect(status(e, [e], personal())).toEqual(blocked('Can’t be restored any more'));
	});

	it('is blocked when it was added again and removed again since', () => {
		const added = entry({ id: 'a2', at: at(2), kind: 'added' });
		const removed = entry({ id: 'r2', at: at(3), kind: 'removed' });
		expect(status(e, [removed, added, e], personal({ 'tv:1': { removed: true } }))).toEqual(
			blocked('Changed since')
		);
	});
});

describe('list membership, in your queue', () => {
	const tagged = entry({ id: 't1', kind: 'tagged', list: 'Crime' });
	const untagged = entry({ id: 't2', kind: 'untagged', list: 'Crime' });

	it('an add to a list can be undone while the title is in it', () => {
		expect(status(tagged, [tagged], personal({ 'tv:1': { lists: ['Crime'] } }))).toEqual(ready);
		expect(status(tagged, [tagged], personal({ 'tv:1': { lists: [] } }))).toEqual(
			blocked('Changed since')
		);
	});

	it('a removal from a list can be undone while the title is out of it', () => {
		expect(status(untagged, [untagged], personal({ 'tv:1': { lists: [] } }))).toEqual(ready);
		expect(status(untagged, [untagged], personal({ 'tv:1': { lists: ['Crime'] } }))).toEqual(
			blocked('Changed since')
		);
	});

	it('is not blocked by what happened in another list', () => {
		const other = entry({ id: 't3', at: at(2), kind: 'untagged', list: 'Comedy' });
		expect(status(tagged, [other, tagged], personal({ 'tv:1': { lists: ['Crime'] } }))).toEqual(
			ready
		);
	});

	it('is blocked when the title has been removed', () => {
		expect(
			status(tagged, [tagged], personal({ 'tv:1': { lists: ['Crime'], removed: true } }))
		).toEqual(blocked('Removed since'));
	});
});

describe('renaming a list', () => {
	const rename = entry({
		id: 'n1',
		kind: 'list-renamed',
		key: undefined,
		list: 'Movie night',
		from: { name: 'Weekend' },
		to: { name: 'Movie night' }
	});

	it('a personal list can be renamed back while it has the new name and the old one is free', () => {
		const ctx = personal({}, { lists: ['Movie night'] });
		expect(status(rename, [rename], ctx)).toEqual(ready);
		expect(resolveRename(rename, ctx as Extract<UndoContext, { scope: 'personal' }>)).toEqual({
			kind: 'personal'
		});
	});

	it('a shared list you own can be renamed back', () => {
		const ctx = personal({}, { owned: [{ id: 'c1', name: 'Movie night' }] });
		expect(status(rename, [rename], ctx)).toEqual(ready);
		expect(resolveRename(rename, ctx as Extract<UndoContext, { scope: 'personal' }>)).toEqual({
			kind: 'shared',
			id: 'c1'
		});
	});

	it('is blocked when the list is not there under that name any more', () => {
		expect(status(rename, [rename], personal({}, { lists: ['Something else'] }))).toEqual(
			blocked('Changed since')
		);
	});

	it('is blocked when it can’t be told which list it was', () => {
		const ctx = personal(
			{},
			{ lists: ['Movie night'], owned: [{ id: 'c1', name: 'Movie night' }] }
		);
		expect(status(rename, [rename], ctx)).toEqual(blocked('Two lists have this name'));
	});

	it('is blocked when another list has taken the old name', () => {
		const ctx = personal({}, { lists: ['Movie night', 'Weekend'] });
		expect(status(rename, [rename], ctx)).toEqual(blocked('A list has that name now'));
	});
});

describe('a shared list', () => {
	it('a mark of watched can be undone by a member, whoever made it', () => {
		const e = entry({
			id: 'w1',
			kind: 'watched',
			actor: 'someone-else',
			from: { watched: false },
			to: { watched: true }
		});
		expect(status(e, [e], shared({ 'tv:1': { watched: true } }, false))).toEqual(ready);
		expect(status(e, [e], shared({ 'tv:1': { watched: false } }, false))).toEqual(
			blocked('Changed since')
		);
	});

	it('season progress is checked against the list’s seasons', () => {
		const e = entry({
			id: 's1',
			kind: 'seasons',
			from: { seasons: [] },
			to: { seasons: [1] }
		});
		expect(status(e, [e], shared({ 'tv:1': { seasons: [1] } }))).toEqual(ready);
		expect(status(e, [e], shared({ 'tv:1': { seasons: [1, 2] } }))).toEqual(
			blocked('Changed since')
		);
	});

	it('an add can only be undone by the owner, since removing titles is the owner’s', () => {
		const e = entry({ id: 'a1', kind: 'added' });
		expect(status(e, [e], shared({ 'tv:1': {} }, true))).toEqual(ready);
		expect(status(e, [e], shared({ 'tv:1': {} }, false))).toEqual(
			blocked('Only the owner removes titles')
		);
		expect(status(e, [e], shared({}, true))).toEqual(blocked('Removed since'));
	});

	it('a removal can be undone by any member while the title is not on the list', () => {
		const e = entry({ id: 'r1', kind: 'removed', from: { watched: true, seasons: [1] } });
		expect(status(e, [e], shared({}, false))).toEqual(ready);
		expect(status(e, [e], shared({ 'tv:1': {} }, false))).toEqual(blocked('Added again since'));
	});

	it('is undone once the list’s log says so, and a later change blocks it', () => {
		const e = entry({ id: 'r1', kind: 'removed' });
		const undid = entry({ id: 'u1', at: at(2), kind: 'added', undoes: 'r1' });
		expect(status(e, [undid, e], shared({ 'tv:1': {} }))).toEqual({ state: 'undone' });
		const readded = entry({ id: 'a2', at: at(2), kind: 'added' });
		expect(status(e, [readded, e], shared({}))).toEqual(blocked('Changed since'));
	});
});

// ── Both scopes, one table (#388) ───────────────────────────────────────────
// `undoStatus` answers for your own queue and for a shared list with two copies of
// the same rules, and the only real difference is how a title is "gone": a flag on
// its row in your queue (a removed row stays), no row at all in a shared list. So
// the same situation is run through both, and where the answers differ it is
// written down here, not left to whichever copy someone read.

type Kind = 'watched' | 'seasons' | 'added' | 'removed';

interface Row {
	what: string;
	kind: Kind;
	/** The title now. `present: false` is a removed row in your queue, no row in a shared list. */
	now: { present: boolean; watched?: boolean; seasons?: number[] };
	/** A later entry of the kind that concerns this one, on the same title. */
	later?: boolean;
	/** The entry has lost its before and after. */
	incomplete?: boolean;
	/** The viewer of a shared list is a member, not the owner. */
	notOwner?: boolean;
	personal: unknown;
	shared: unknown;
}

const CHANGED = blocked('Changed since');
const GONE = blocked('Removed since');
const NO = blocked('Can’t be undone');

const rows: Row[] = [
	// A mark of watched: the entry set it to true.
	{
		what: 'the title is as the entry left it',
		kind: 'watched',
		now: { present: true, watched: true },
		personal: ready,
		shared: ready
	},
	{
		what: 'the title is no longer in that state',
		kind: 'watched',
		now: { present: true, watched: false },
		personal: CHANGED,
		shared: CHANGED
	},
	{
		what: 'there is a later mark',
		kind: 'watched',
		now: { present: true, watched: true },
		later: true,
		personal: CHANGED,
		shared: CHANGED
	},
	{
		what: 'the title is gone',
		kind: 'watched',
		now: { present: false, watched: true },
		personal: GONE,
		shared: GONE
	},
	{
		what: 'the title is gone and there is a later mark: gone is said first',
		kind: 'watched',
		now: { present: false, watched: true },
		later: true,
		personal: GONE,
		shared: GONE
	},
	{
		what: 'the entry has no before and after',
		kind: 'watched',
		now: { present: true, watched: true },
		incomplete: true,
		personal: NO,
		shared: NO
	},
	{
		what: 'the entry has no before and after and the title is gone: the entry is judged first',
		kind: 'watched',
		now: { present: false },
		incomplete: true,
		personal: NO,
		shared: NO
	},

	// Season progress: the entry set [1, 2].
	{
		what: 'the seasons are what the entry set',
		kind: 'seasons',
		now: { present: true, seasons: [2, 1] },
		personal: ready,
		shared: ready
	},
	{
		what: 'the seasons have changed',
		kind: 'seasons',
		now: { present: true, seasons: [1] },
		personal: CHANGED,
		shared: CHANGED
	},
	{
		what: 'there is a later change to seasons',
		kind: 'seasons',
		now: { present: true, seasons: [1, 2] },
		later: true,
		personal: CHANGED,
		shared: CHANGED
	},
	{
		what: 'the title is gone',
		kind: 'seasons',
		now: { present: false, seasons: [1, 2] },
		personal: GONE,
		shared: GONE
	},
	{
		what: 'the title is gone and there is a later change: gone is said first',
		kind: 'seasons',
		now: { present: false, seasons: [1, 2] },
		later: true,
		personal: GONE,
		shared: GONE
	},
	{
		what: 'the entry has no before and after',
		kind: 'seasons',
		now: { present: true, seasons: [1, 2] },
		incomplete: true,
		personal: NO,
		shared: NO
	},
	{
		what: 'the entry has no before and after and the title is gone: the entry is judged first',
		kind: 'seasons',
		now: { present: false },
		incomplete: true,
		personal: NO,
		shared: NO
	},

	// An add is undone by taking the title away, so anything since matters, and in a
	// shared list only the owner takes titles away.
	{
		what: 'the title is there and nothing has happened to it',
		kind: 'added',
		now: { present: true },
		personal: ready,
		shared: ready
	},
	{
		what: 'the title is gone',
		kind: 'added',
		now: { present: false },
		personal: GONE,
		shared: GONE
	},
	{
		what: 'something has happened to it since',
		kind: 'added',
		now: { present: true },
		later: true,
		personal: CHANGED,
		shared: CHANGED
	},
	{
		what: 'it is gone and something happened since: gone is said first',
		kind: 'added',
		now: { present: false },
		later: true,
		personal: GONE,
		shared: GONE
	},
	{
		what: 'a member, not the owner, is looking',
		kind: 'added',
		now: { present: true },
		notOwner: true,
		personal: ready,
		shared: blocked('Only the owner removes titles')
	},
	{
		what: 'a member is looking and something has happened since: the change is said first',
		kind: 'added',
		now: { present: true },
		later: true,
		notOwner: true,
		personal: CHANGED,
		shared: CHANGED
	},

	// A removal is undone by putting the title back, which any member may do.
	{
		what: 'the title is still gone and nothing has happened since',
		kind: 'removed',
		now: { present: false },
		personal: ready,
		shared: ready
	},
	{
		what: 'the title is back',
		kind: 'removed',
		now: { present: true },
		personal: blocked('Added again since'),
		shared: blocked('Added again since')
	},
	{
		what: 'the title is still gone but it was removed again since',
		kind: 'removed',
		now: { present: false },
		later: true,
		personal: CHANGED,
		shared: CHANGED
	},
	{
		what: 'the title is back and there is a later change: back is said first',
		kind: 'removed',
		now: { present: true },
		later: true,
		personal: blocked('Added again since'),
		shared: blocked('Added again since')
	},
	{
		what: 'a member, not the owner, is looking',
		kind: 'removed',
		now: { present: false },
		notOwner: true,
		personal: ready,
		shared: ready
	}
];

function entryFor(row: Row): ActivityEntry {
	const base = { id: 'e', kind: row.kind, key: 'tv:1' } as const;
	if (row.incomplete) return entry(base);
	if (row.kind === 'watched')
		return entry({ ...base, from: { watched: false }, to: { watched: true } });
	if (row.kind === 'seasons')
		return entry({ ...base, from: { seasons: [] }, to: { seasons: [1, 2] } });
	return entry(base);
}

/** A later entry that `concerns` the first: the same kind (or any, for an add). */
function laterFor(row: Row): ActivityEntry {
	return entry({
		id: 'later',
		kind: row.kind === 'added' ? 'watched' : row.kind === 'removed' ? 'removed' : row.kind,
		at: at(5),
		key: 'tv:1',
		from: row.kind === 'seasons' ? { seasons: [1, 2] } : { watched: true },
		to: row.kind === 'seasons' ? { seasons: [] } : { watched: false }
	});
}

function contexts(row: Row): { personal: UndoContext; shared: UndoContext } {
	const { present, watched = false, seasons = [] } = row.now;
	const state = { watched, seasons };
	return {
		personal: personal({ 'tv:1': { ...state, removed: !present } }),
		shared: shared(present ? { 'tv:1': state } : {}, !row.notOwner)
	};
}

describe('both scopes answer the same situation, and differ only where written down (#388)', () => {
	for (const row of rows) {
		it(`${row.kind}, ${row.what}`, () => {
			const e = entryFor(row);
			const log = row.later ? [e, laterFor(row)] : [e];
			const ctx = contexts(row);
			expect(status(e, log, ctx.personal), 'in your queue').toEqual(row.personal);
			expect(status(e, log, ctx.shared), 'in a shared list').toEqual(row.shared);
		});
	}

	it.each(['watched', 'seasons', 'added', 'removed'] as const)(
		'%s: an entry that something undid is undone, whatever state the title is in',
		(kind) => {
			const row = rows.find((r) => r.kind === kind)!;
			const e = entryFor(row);
			const undo = entry({ id: 'u', kind, at: at(3), undoes: 'e', key: 'tv:1' });
			for (const present of [true, false]) {
				const ctx = contexts({ ...row, now: { ...row.now, present } });
				expect(status(e, [e, undo], ctx.personal)).toEqual({ state: 'undone' });
				expect(status(e, [e, undo], ctx.shared)).toEqual({ state: 'undone' });
			}
		}
	);

	it.each(['watched', 'seasons', 'added', 'removed'] as const)(
		'%s: an entry whose title can’t be read from its key can’t be undone',
		(kind) => {
			const row = rows.find((r) => r.kind === kind)!;
			const e = { ...entryFor(row), key: 'not-a-title' };
			const ctx = contexts(row);
			expect(status(e, [e], ctx.personal)).toEqual(NO);
			expect(status(e, [e], ctx.shared)).toEqual(NO);
		}
	);

	it('only your own queue has list membership to undo; a shared list’s log has none', () => {
		for (const kind of ['tagged', 'untagged'] as const) {
			const e = entry({ id: 'e', kind, list: 'Date night' });
			expect(status(e, [e], shared({ 'tv:1': {} }))).toEqual({ state: 'none' });
		}
	});

	it('in your queue a title with no row at all can’t be restored, where in a shared list that is just “removed”', () => {
		const removed = entry({ id: 'e', kind: 'removed' });
		expect(status(removed, [removed], personal({}))).toEqual(blocked('Can’t be restored any more'));
		expect(status(removed, [removed], shared({}))).toEqual(ready);
	});
});
