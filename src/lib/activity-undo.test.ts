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
