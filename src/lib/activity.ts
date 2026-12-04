// The activity log (#344): what happened to a queue or a shared list, and who
// did it. This file is the pure part: the entry shape, how an untrusted log is
// parsed, how two copies of a log merge, and how a log is trimmed. Where logs
// live (the personal snapshot, a shared list's blob) is in activity-log.ts and
// collection-sync.ts.
//
// A log is an append-only set of entries, each with an id of its own, so merging
// two copies is a union by id: nothing to resolve, nothing that can be
// double-counted. Trimming is a pure function of the union (the newest N within
// the last D days), so every client that holds the same entries keeps the same
// ones, and an entry one client trimmed can't be revived by another.
//
// The entry carries what an undo (#345) needs to reverse it: the state a title
// was in (`from`) and the state it was put in (`to`). An undo is a new entry of
// its own, with `undoes` naming the one it reversed, so the log reads "Undid …"
// and the original can show as undone. Anything added to the allowlist below is
// stripped by an older build that re-pushes a shared list, so a new field here
// is a COLLECTION_FORMAT bump (docs/ARCHITECTURE.md §6): `undoes` was 5.
import { validateIsoDate } from './validate';

/** How many entries a log keeps, per personal snapshot and per shared list. */
export const ACTIVITY_MAX_ENTRIES = 500;
/** How long an entry is kept. */
export const ACTIVITY_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

export type ActivityKind =
	// A title, in the queue or a shared list.
	| 'added'
	| 'removed'
	| 'watched'
	| 'seasons'
	// A title's membership of a personal list.
	| 'tagged'
	| 'untagged'
	// Many titles at once (an import, or accepting a link): one entry, not hundreds.
	| 'imported'
	// A list as a whole. These are about the person's own relationship to a list,
	// so they are kept in their own log and survive losing access to the list.
	| 'list-created'
	| 'list-renamed'
	| 'list-deleted'
	| 'list-shared'
	| 'joined'
	| 'left';

const KINDS: ReadonlySet<string> = new Set<ActivityKind>([
	'added',
	'removed',
	'watched',
	'seasons',
	'tagged',
	'untagged',
	'imported',
	'list-created',
	'list-renamed',
	'list-deleted',
	'list-shared',
	'joined',
	'left'
]);

/** The part of a title's (or list's) state an entry changed. */
export interface ActivityState {
	watched?: boolean;
	seasons?: number[];
	/** A list's name. */
	name?: string;
}

export interface ActivityEntry {
	/** Unique and stable: see `activityId`. */
	id: string;
	/** When it happened (ISO). */
	at: string;
	kind: ActivityKind;
	/** Who did it, as an account id. Absent in your own log, where it is you. */
	actor?: string;
	/** The title, as `media_type:tmdb_id`. */
	key?: string;
	/** The title's name at the time, so the entry reads after the title is gone. */
	title?: string;
	/** The personal list the entry is about, when it is about one. */
	list?: string;
	/** What the entry changed, before and after. */
	from?: ActivityState;
	to?: ActivityState;
	/** How many titles, for a bulk entry. */
	count?: number;
	/** For an undo (#345): the id of the entry it reversed. The undo is recorded
	 * as the opposite change (an undone removal is an `added`), so everything
	 * else about it reads as it would for a person doing that by hand. */
	undoes?: string;
}

const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const ACTOR_RE = /^[A-Za-z0-9_-]{1,64}$/;
const KEY_RE = /^(movie|tv):\d+$/;
const MAX_TITLE = 200;
const MAX_LIST = 100;
const MAX_SEASONS = 100;
const MAX_SEASON_NUMBER = 1000;
const MAX_COUNT = 100_000;

// ── Ids ──────────────────────────────────────────────────────────────────────

/** FNV-1a: a small, stable, non-cryptographic hash. An id only has to be unique
 * and the same every time the same action is recorded, not unguessable. */
function fnv1a(text: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193) >>> 0;
	}
	return h.toString(36);
}

/**
 * The id of an entry: its time and a hash of what it says. The same action
 * recorded twice gets the same id, which is what lets a push that is retried
 * after a version conflict (it rebuilds its entries each attempt) add nothing
 * the second time.
 */
export function activityId(at: string, seed: unknown[]): string {
	return `${Date.parse(at).toString(36)}-${fnv1a(JSON.stringify(seed))}`;
}

/** Builds an entry from what happened, giving it its time and id. */
export function makeEntry(input: Omit<ActivityEntry, 'id' | 'at'>, at: string): ActivityEntry {
	return {
		...input,
		id: activityId(at, [
			input.kind,
			input.actor,
			input.key,
			input.list,
			input.from,
			input.to,
			input.count,
			// Only when there is one, so an entry that isn't an undo keeps the id it
			// has always had.
			...(input.undoes ? [input.undoes] : [])
		]),
		at
	};
}

// ── Parsing (a log is written by other devices and other people) ─────────────

function parseState(raw: unknown): ActivityState | undefined {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
	const s = raw as Record<string, unknown>;
	const out: ActivityState = {};
	if (typeof s.watched === 'boolean') out.watched = s.watched;
	if (Array.isArray(s.seasons)) {
		out.seasons = s.seasons
			.filter(
				(n): n is number =>
					typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= MAX_SEASON_NUMBER
			)
			.slice(0, MAX_SEASONS);
	}
	if (typeof s.name === 'string') out.name = s.name.slice(0, MAX_LIST);
	return Object.keys(out).length > 0 ? out : undefined;
}

export function parseActivityEntry(raw: unknown): ActivityEntry | null {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
	const e = raw as Record<string, unknown>;
	if (typeof e.id !== 'string' || !ID_RE.test(e.id)) return null;
	const at = validateIsoDate(e.at);
	if (!at) return null;
	if (typeof e.kind !== 'string' || !KINDS.has(e.kind)) return null;

	const entry: ActivityEntry = {
		id: e.id,
		at: new Date(at).toISOString(),
		kind: e.kind as ActivityKind
	};
	if (typeof e.actor === 'string' && ACTOR_RE.test(e.actor)) entry.actor = e.actor;
	if (typeof e.key === 'string' && KEY_RE.test(e.key)) entry.key = e.key;
	if (typeof e.title === 'string') entry.title = e.title.slice(0, MAX_TITLE);
	if (typeof e.list === 'string') entry.list = e.list.slice(0, MAX_LIST);
	const from = parseState(e.from);
	if (from) entry.from = from;
	const to = parseState(e.to);
	if (to) entry.to = to;
	if (typeof e.count === 'number' && Number.isInteger(e.count) && e.count >= 0) {
		entry.count = Math.min(e.count, MAX_COUNT);
	}
	if (typeof e.undoes === 'string' && ID_RE.test(e.undoes)) entry.undoes = e.undoes;
	return entry;
}

/** Parses an untrusted log: every entry rebuilt from the allowlist, ones that
 * don't parse dropped, duplicates by id collapsed, and the whole thing kept to
 * the size a log is allowed to be. */
export function parseActivity(raw: unknown): ActivityEntry[] {
	if (!Array.isArray(raw)) return [];
	const seen = new Set<string>();
	const out: ActivityEntry[] = [];
	// A hostile or broken payload can't make this do unbounded work.
	for (const value of raw.slice(0, ACTIVITY_MAX_ENTRIES * 2)) {
		const entry = parseActivityEntry(value);
		if (!entry || seen.has(entry.id)) continue;
		seen.add(entry.id);
		out.push(entry);
	}
	return out;
}

// ── Merge and trim ───────────────────────────────────────────────────────────

/** Newest first; entries with the same time are ordered by id so every client
 * sorts them the same way. */
export function newestFirst(a: ActivityEntry, b: ActivityEntry): number {
	const byTime = Date.parse(b.at) - Date.parse(a.at);
	if (byTime !== 0) return byTime;
	return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/** Keeps what is within the retention window, newest first, up to the cap. */
export function trimActivity(entries: ActivityEntry[], now: number = Date.now()): ActivityEntry[] {
	const cutoff = now - ACTIVITY_MAX_AGE_MS;
	return entries
		.filter((e) => Date.parse(e.at) >= cutoff)
		.sort(newestFirst)
		.slice(0, ACTIVITY_MAX_ENTRIES);
}

/** The union of any number of logs, by id, trimmed. Order of the arguments
 * doesn't matter, and merging a log with itself changes nothing. */
export function mergeActivity(logs: ActivityEntry[][], now: number = Date.now()): ActivityEntry[] {
	const byId = new Map<string, ActivityEntry>();
	for (const log of logs) {
		for (const entry of log) if (!byId.has(entry.id)) byId.set(entry.id, entry);
	}
	return trimActivity([...byId.values()], now);
}
