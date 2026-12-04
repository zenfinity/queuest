import { describe, it, expect } from 'vitest';
import type { ActivityEntry } from './activity';
import {
	ALL,
	buildRows,
	describeActivity,
	filterOptions,
	formatSeasons,
	matchesFilter,
	scopeLabel,
	timeAgo
} from './activity-view';

const e = (over: Partial<ActivityEntry> & Pick<ActivityEntry, 'id' | 'kind'>): ActivityEntry => ({
	at: '2026-12-01T00:00:00.000Z',
	...over
});

describe('describeActivity for an undo (#345)', () => {
	const undo = (over: Partial<ActivityEntry> & Pick<ActivityEntry, 'kind'>) =>
		e({ id: 'u1', undoes: 'e1', title: 'Dune', ...over });
	const cases: [ActivityEntry, string][] = [
		[undo({ kind: 'added' }), 'undid removing Dune'],
		[undo({ kind: 'removed' }), 'undid adding Dune'],
		// The undo writes the opposite state, so it reads as taking back the other one.
		[undo({ kind: 'watched', to: { watched: false } }), 'undid marking Dune watched'],
		[undo({ kind: 'watched', to: { watched: true } }), 'undid marking Dune unwatched'],
		[undo({ kind: 'seasons' }), 'undid a change to the seasons watched on Dune'],
		[undo({ kind: 'tagged', list: 'Crime' }), 'undid removing Dune from Crime'],
		[undo({ kind: 'untagged', list: 'Crime' }), 'undid adding Dune to Crime'],
		[
			undo({
				kind: 'list-renamed',
				list: 'Weekend',
				from: { name: 'Movie night' },
				to: { name: 'Weekend' }
			}),
			'undid renaming the list Weekend to Movie night'
		]
	];
	it.each(cases)('%j reads as "%s"', (entry, text) => {
		expect(describeActivity(entry)).toBe(text);
	});
});

describe('describeActivity', () => {
	const cases: [ActivityEntry, string][] = [
		[e({ id: '1', kind: 'added', title: 'Severance' }), 'added Severance'],
		[
			e({ id: '1', kind: 'added', title: 'Severance', list: 'Weekend' }),
			'added Severance to Weekend'
		],
		[e({ id: '1', kind: 'removed', title: 'Ted Lasso' }), 'removed Ted Lasso'],
		[e({ id: '1', kind: 'watched', title: 'Dune', to: { watched: true } }), 'marked Dune watched'],
		[
			e({ id: '1', kind: 'watched', title: 'Dune', to: { watched: false } }),
			'marked Dune unwatched'
		],
		[
			e({ id: '1', kind: 'seasons', title: 'Andor', to: { seasons: [1, 2, 3] } }),
			'set Andor to seasons 1–3 watched'
		],
		[
			e({ id: '1', kind: 'seasons', title: 'Andor', to: { seasons: [] } }),
			'cleared the seasons watched on Andor'
		],
		[e({ id: '1', kind: 'tagged', title: 'Heat', list: 'Crime' }), 'added Heat to Crime'],
		[e({ id: '1', kind: 'untagged', title: 'Heat', list: 'Crime' }), 'removed Heat from Crime'],
		[e({ id: '1', kind: 'imported', count: 12 }), 'added 12 titles'],
		[e({ id: '1', kind: 'imported', count: 1, list: 'Horror' }), 'imported 1 title into Horror'],
		[e({ id: '1', kind: 'list-created', list: 'Weekend' }), 'created the list Weekend'],
		[
			e({ id: '1', kind: 'list-renamed', list: 'B', from: { name: 'A' }, to: { name: 'B' } }),
			'renamed the list A to B'
		],
		[e({ id: '1', kind: 'list-deleted', list: 'Old' }), 'deleted the list Old'],
		[e({ id: '1', kind: 'list-shared', list: 'Date night' }), 'shared the list Date night'],
		[e({ id: '1', kind: 'joined', list: 'Date night' }), 'joined Date night'],
		[e({ id: '1', kind: 'left', list: 'Date night' }), 'left Date night']
	];
	it.each(cases)('%j reads as "%s"', (entry, text) => {
		expect(describeActivity(entry)).toBe(text);
	});

	it('still reads when the title was not recorded', () => {
		expect(describeActivity(e({ id: '1', kind: 'removed' }))).toBe('removed a title');
	});
});

describe('formatSeasons', () => {
	it('writes runs as ranges and gaps as lists', () => {
		expect(formatSeasons([1])).toBe('season 1');
		expect(formatSeasons([1, 2])).toBe('seasons 1, 2');
		expect(formatSeasons([3, 1, 2, 5])).toBe('seasons 1–3, 5');
		expect(formatSeasons([1, 3])).toBe('seasons 1, 3');
		expect(formatSeasons([])).toBe('no seasons');
	});
});

describe('the one list, and filtering it', () => {
	const personal = [
		e({ id: 'p1', kind: 'added', title: 'A', at: '2026-12-01T10:00:00.000Z' }),
		e({ id: 'p2', kind: 'tagged', title: 'B', list: 'Weekend', at: '2026-12-01T12:00:00.000Z' })
	];
	const shared = [
		{
			id: 's1',
			name: 'Date night',
			entries: [e({ id: 'x1', kind: 'removed', title: 'C', at: '2026-12-01T11:00:00.000Z' })]
		},
		{ id: 's2', name: 'Quiet one', entries: [] }
	];
	const rows = buildRows(personal, shared);

	it('merges your log and the shared lists’ logs, newest first', () => {
		expect(rows.map((r) => r.entry.id)).toEqual(['p2', 'x1', 'p1']);
	});

	it('offers everything, your queue, the personal lists in your log, and every shared list', () => {
		expect(filterOptions(personal, shared)).toEqual([
			{ value: ALL, label: 'Everything' },
			{ value: 'queue', label: 'My queue and lists' },
			{ value: 'list:Weekend', label: 'Weekend' },
			{ value: 'shared:s1', label: 'Date night (shared)' },
			{ value: 'shared:s2', label: 'Quiet one (shared)' }
		]);
	});

	it('filters by each', () => {
		const ids = (f: string) => rows.filter((r) => matchesFilter(r, f)).map((r) => r.entry.id);
		expect(ids(ALL)).toEqual(['p2', 'x1', 'p1']);
		expect(ids('queue')).toEqual(['p2', 'p1']);
		expect(ids('list:Weekend')).toEqual(['p2']);
		expect(ids('shared:s1')).toEqual(['x1']);
		expect(ids('shared:s2')).toEqual([]);
	});

	it('labels where a row happened', () => {
		expect(rows.map(scopeLabel)).toEqual(['Weekend', 'Date night (shared)', 'My queue']);
	});
});

describe('timeAgo', () => {
	const now = Date.parse('2026-12-10T12:00:00.000Z');
	it('is short and plain', () => {
		expect(timeAgo('2026-12-10T11:59:40.000Z', now)).toBe('just now');
		expect(timeAgo('2026-12-10T11:55:00.000Z', now)).toBe('5 min ago');
		expect(timeAgo('2026-12-10T09:00:00.000Z', now)).toBe('3 h ago');
		expect(timeAgo('2026-12-09T11:00:00.000Z', now)).toBe('yesterday');
		expect(timeAgo('2026-12-06T12:00:00.000Z', now)).toBe('4 days ago');
	});
});
