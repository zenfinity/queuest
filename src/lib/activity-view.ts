// How the activity log reads on screen (#344): the sentence for an entry, the
// filter by list, and the one newest-first list that your own log and every
// shared list's log are merged into. Pure, so it is tested without a page.
import { newestFirst, type ActivityEntry } from './activity';

/** Where an entry was recorded: your own log, or one shared list's. */
export type LogScope = { kind: 'personal' } | { kind: 'shared'; id: string; name: string };

export interface LogRow {
	entry: ActivityEntry;
	scope: LogScope;
}

export interface SharedLog {
	id: string;
	name: string;
	entries: ActivityEntry[];
}

/** 'all', 'queue' (your own log), 'list:<name>' (a personal list in your own
 * log), or 'shared:<id>'. */
export type ActivityFilter = string;

export const ALL: ActivityFilter = 'all';

/** Your own log and each shared list's, as one list, newest first. */
export function buildRows(personal: ActivityEntry[], shared: SharedLog[]): LogRow[] {
	const rows: LogRow[] = personal.map((entry) => ({ entry, scope: { kind: 'personal' } }));
	for (const list of shared) {
		for (const entry of list.entries) {
			rows.push({ entry, scope: { kind: 'shared', id: list.id, name: list.name } });
		}
	}
	return rows.sort((a, b) => newestFirst(a.entry, b.entry));
}

/** The choices for the filter: everything, your queue, the personal lists that
 * appear in your log, and every shared list (even one with nothing in its log
 * yet, so it is clear it was looked at). */
export function filterOptions(
	personal: ActivityEntry[],
	shared: { id: string; name: string }[]
): { value: ActivityFilter; label: string }[] {
	const lists = [...new Set(personal.map((e) => e.list).filter((n): n is string => !!n))].sort(
		(a, b) => a.localeCompare(b)
	);
	return [
		{ value: ALL, label: 'Everything' },
		{ value: 'queue', label: 'My queue and lists' },
		...lists.map((name) => ({ value: `list:${name}`, label: name })),
		...shared.map((c) => ({ value: `shared:${c.id}`, label: `${c.name} (shared)` }))
	];
}

export function matchesFilter(row: LogRow, filter: ActivityFilter): boolean {
	if (filter === ALL) return true;
	if (filter === 'queue') return row.scope.kind === 'personal';
	if (filter.startsWith('list:')) {
		return row.scope.kind === 'personal' && row.entry.list === filter.slice('list:'.length);
	}
	if (filter.startsWith('shared:')) {
		return row.scope.kind === 'shared' && row.scope.id === filter.slice('shared:'.length);
	}
	return true;
}

/** Where a row happened, as a short label: the shared list, the personal list,
 * or the queue. */
export function scopeLabel(row: LogRow): string {
	if (row.scope.kind === 'shared') return `${row.scope.name} (shared)`;
	return row.entry.list ?? 'My queue';
}

/** "season 1", "seasons 1–3", "seasons 1, 3": a run is written as a range. */
export function formatSeasons(seasons: number[]): string {
	const sorted = [...new Set(seasons)].sort((a, b) => a - b);
	if (sorted.length === 0) return 'no seasons';
	const parts: string[] = [];
	for (let i = 0; i < sorted.length;) {
		let j = i;
		while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
		parts.push(j - i >= 2 ? `${sorted[i]}–${sorted[j]}` : sorted.slice(i, j + 1).join(', '));
		i = j + 1;
	}
	return `${sorted.length === 1 ? 'season' : 'seasons'} ${parts.join(', ')}`;
}

/** What the entry says happened, without who did it ("marked Severance
 * watched"): the caller puts the person in front. */
export function describeActivity(e: ActivityEntry): string {
	const title = e.title || 'a title';
	const list = e.list ?? '';
	if (e.undoes) return describeUndo(e, title, list);
	switch (e.kind) {
		case 'added':
			return list ? `added ${title} to ${list}` : `added ${title}`;
		case 'removed':
			return `removed ${title}`;
		case 'watched':
			return e.to?.watched ? `marked ${title} watched` : `marked ${title} unwatched`;
		case 'seasons':
			return e.to?.seasons && e.to.seasons.length > 0
				? `set ${title} to ${formatSeasons(e.to.seasons)} watched`
				: `cleared the seasons watched on ${title}`;
		case 'tagged':
			return `added ${title} to ${list || 'a list'}`;
		case 'untagged':
			return `removed ${title} from ${list || 'a list'}`;
		case 'imported': {
			const n = e.count ?? 0;
			const what = `${n} title${n === 1 ? '' : 's'}`;
			return list ? `imported ${what} into ${list}` : `added ${what}`;
		}
		case 'list-created':
			return `created the list ${list}`;
		case 'list-renamed':
			return e.from?.name && e.to?.name
				? `renamed the list ${e.from.name} to ${e.to.name}`
				: `renamed the list ${list}`;
		case 'list-deleted':
			return `deleted the list ${list}`;
		case 'list-shared':
			return `shared the list ${list}`;
		case 'joined':
			return `joined ${list}`;
		case 'left':
			return `left ${list}`;
	}
}

/** An undo (#345) is recorded as the opposite change, with `undoes` saying what
 * it reversed: an undone removal is an `added`, an undone mark is the mark the
 * other way. So the sentence is about what was taken back, not what was written. */
function describeUndo(e: ActivityEntry, title: string, list: string): string {
	switch (e.kind) {
		case 'added':
			return `undid removing ${title}`;
		case 'removed':
			return `undid adding ${title}`;
		case 'watched':
			return e.to?.watched ? `undid marking ${title} unwatched` : `undid marking ${title} watched`;
		case 'seasons':
			return `undid a change to the seasons watched on ${title}`;
		case 'tagged':
			return `undid removing ${title} from ${list || 'a list'}`;
		case 'untagged':
			return `undid adding ${title} to ${list || 'a list'}`;
		case 'list-renamed':
			return e.from?.name && e.to?.name
				? `undid renaming the list ${e.to.name} to ${e.from.name}`
				: `undid renaming the list ${list}`;
		default:
			return `undid a change to ${title}`;
	}
}

/** "just now", "5 min ago", "3 h ago", "2 days ago", then the date. */
export function timeAgo(iso: string, now: number = Date.now()): string {
	const ms = now - Date.parse(iso);
	const minutes = Math.floor(ms / 60_000);
	if (minutes < 1) return 'just now';
	if (minutes < 60) return `${minutes} min ago`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours} h ago`;
	const days = Math.floor(hours / 24);
	if (days < 14) return days === 1 ? 'yesterday' : `${days} days ago`;
	return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
