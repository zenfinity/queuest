// Collection blob merge and sync (#188). Parallels sync.ts's personal-queue
// engine but for a shared, multi-writer collection: same field-group LWW
// shape (mergeOne's pattern, not reused directly — see the note on #188 for
// why it wasn't a drop-in call), same version-precondition PUT/409/retry
// cycle, same untrusted-payload parsing via app-state.ts's parseBackupItem.
//
// Deliberately holds no persistent local IndexedDB store for collection
// items — every mutation pulls the latest blob, merges, applies the caller's
// change, and pushes. That trades offline editing of a shared collection
// (not yet supported) for a materially smaller v1: no schema migration, no
// second tombstone-and-replace machinery to keep in sync with sync.ts's, and
// merge correctness that's easy to state because there is no local cache to
// go stale. Worth revisiting if offline collection editing is ever wanted.
import {
	itemKey,
	type WatchlistItem,
	type SeasonWatchEntry,
	type SharedWatchEntry,
	type SharedSeasonsEntry,
	type SharedEpisodeEntry,
	type RemovalRequestEntry,
	type RemovalRequestState
} from './types';
import { apiFetch } from './api-fetch';
import { parseBackupItemPublic, type BackupItem } from './app-state';
import { decryptBytesWithDek, encryptBytesWithDek } from './crypto';
import { gzip, gunzip } from './gzip';
import { validateIsoDate } from './validate';
import { reportFailure } from './report-failure';
import { makeEntry, mergeActivity, parseActivity, type ActivityEntry } from './activity';

const MAX_RETRIES = 5;
const BASE_BACKOFF_MS = 200;

function collectionBlobUrl(collectionId: string): string {
	return `/api/collections/${encodeURIComponent(collectionId)}/blob`;
}

// ── Merge (the reviewable core) ─────────────────────────────────────────

/**
 * Per-account watch marks, merged as a union over account ids with
 * last-write-wins *within* each account's own entry. This is the fix for the
 * bug whole-item LWW would ship with: two members marking watched between
 * syncs would otherwise have the loser's entire map replace the winner's,
 * silently erasing whichever mark synced second.
 */
export function mergeCollectionWatch(
	local: Record<string, string> | undefined,
	remote: Record<string, string> | undefined
): Record<string, string> | undefined {
	if (!local) return remote;
	if (!remote) return local;
	const merged: Record<string, string> = Object.create(null);
	for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
		const l = local[key];
		const r = remote[key];
		merged[key] = !l ? r : !r ? l : r > l ? r : l;
	}
	return merged;
}

/**
 * Per-account season progress (#329), merged the way mergeCollectionBallots
 * merges ballots: per account, whichever side's entry is newer wins whole. A
 * member's seasons are one set of facts about them, and only they (on their
 * own devices) ever write their entry, so "newer replaces older" is right —
 * and unlike a union, clearing a season sticks. Equal stamps keep the local
 * side. Other accounts' entries pass through untouched.
 */
export function mergeCollectionSeasonWatch(
	local: Record<string, SeasonWatchEntry> | undefined,
	remote: Record<string, SeasonWatchEntry> | undefined
): Record<string, SeasonWatchEntry> | undefined {
	if (!local) return remote;
	if (!remote) return local;
	const merged: Record<string, SeasonWatchEntry> = Object.create(null);
	for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
		const l = local[key];
		const r = remote[key];
		merged[key] = !l ? r : !r ? l : r.at > l.at ? r : l;
	}
	return merged;
}

// ── List-wide watched state (#342) ───────────────────────────────────────
// A shared list has ONE watched state per title, the same for every member,
// and one list-wide season list. Both carry their own timestamp, newest wins
// whole. Unlike the per-account maps above there's nothing to union: two
// members disagreeing is a conflict with a single answer, so it's resolved the
// way a ballot is, by the later write, with ties settled the same way on every
// client (unwatched wins, so an unwatch sticks) rather than "keep mine", which
// would leave two clients disagreeing until the next write.

/** True when `a` beats `b`: the later stamp, or on a tie, unwatched over watched. */
export function sharedWatchWins(a: SharedWatchEntry, b: SharedWatchEntry): boolean {
	return a.at > b.at || (a.at === b.at && !a.watched && b.watched);
}

/** On a tie between two season lists, the shorter wins (clearing sticks), then
 * the lower one, so every client picks the same. */
function fewerSeasons(a: number[], b: number[]): boolean {
	if (a.length !== b.length) return a.length < b.length;
	return a.join(',') < b.join(',');
}

export function sharedSeasonsWin(a: SharedSeasonsEntry, b: SharedSeasonsEntry): boolean {
	return a.at > b.at || (a.at === b.at && fewerSeasons(a.seasons, b.seasons));
}

/**
 * True when `a` beats `b`: the later stamp, or on a tie, no position over a
 * position (stepping back or finishing a season sticks), then the earlier
 * place, so every client picks the same.
 */
export function sharedEpisodeWins(a: SharedEpisodeEntry, b: SharedEpisodeEntry): boolean {
	if (a.at !== b.at) return a.at > b.at;
	const aHas = a.season !== undefined && a.episode !== undefined;
	const bHas = b.season !== undefined && b.episode !== undefined;
	if (aHas !== bHas) return !aHas;
	if (!aHas) return false;
	return a.season !== b.season ? a.season! < b.season! : a.episode! < b.episode!;
}

export function mergeSharedEpisode(
	local: SharedEpisodeEntry | undefined,
	remote: SharedEpisodeEntry | undefined
): SharedEpisodeEntry | undefined {
	if (!local) return remote;
	if (!remote) return local;
	return sharedEpisodeWins(remote, local) ? remote : local;
}

export function mergeSharedWatch(
	local: SharedWatchEntry | undefined,
	remote: SharedWatchEntry | undefined
): SharedWatchEntry | undefined {
	if (!local) return remote;
	if (!remote) return local;
	return sharedWatchWins(remote, local) ? remote : local;
}

export function mergeSharedSeasons(
	local: SharedSeasonsEntry | undefined,
	remote: SharedSeasonsEntry | undefined
): SharedSeasonsEntry | undefined {
	if (!local) return remote;
	if (!remote) return local;
	return sharedSeasonsWin(remote, local) ? remote : local;
}

/**
 * Stamps an explicit action so it is later than anything it was made on top of.
 * A plain `now` can lose to a state written by a device whose clock runs ahead
 * (or tie with it), and then the person's own tap would silently do nothing
 * until that time passed. An action always wins over what it saw.
 */
export function stampAfter(
	previous: string | undefined,
	now: string = new Date().toISOString()
): string {
	if (!previous || now > previous) return now;
	return new Date(new Date(previous).getTime() + 1).toISOString();
}

// ── Removal requests (#376) ──────────────────────────────────────────────
// Only the owner may remove a title from a shared list, so a member asks. Each
// member's request is their own entry on the title, `{ state, at }`, merged per
// account like a ballot: the newer `at` wins whole. The owner's "Keep it" writes
// to the same entry (stamped after the request it answers), so the member's own
// hide survives it. A tie settles on every client the same way, in favour of the
// state that hides least (`withdrawn`, then `asked`, then `kept`), so nothing is
// hidden for someone by a clock accident.
const REMOVAL_RANK: Record<RemovalRequestState, number> = { withdrawn: 0, asked: 1, kept: 2 };

export function removalRequestWins(a: RemovalRequestEntry, b: RemovalRequestEntry): boolean {
	return a.at > b.at || (a.at === b.at && REMOVAL_RANK[a.state] < REMOVAL_RANK[b.state]);
}

export function mergeRemovalRequests(
	local: Record<string, RemovalRequestEntry> | undefined,
	remote: Record<string, RemovalRequestEntry> | undefined
): Record<string, RemovalRequestEntry> | undefined {
	if (!local) return remote;
	if (!remote) return local;
	const merged: Record<string, RemovalRequestEntry> = Object.create(null);
	for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
		const l = local[key];
		const r = remote[key];
		merged[key] = !l ? r : !r ? l : removalRequestWins(r, l) ? r : l;
	}
	return merged;
}

type SharedFields = Pick<
	WatchlistItem,
	'shared_watch' | 'watch' | 'shared_seasons' | 'season_watch'
>;

/**
 * An item's list-wide watched state. Once `shared_watch` exists it is the
 * answer and the old per-account `watch` map is ignored; before that it's
 * derived, deterministically, so every client agrees without anyone having to
 * write a conversion: watched if any member has a mark, stamped with the newest
 * mark. Nothing is rewritten until someone acts, and no data is lost.
 */
export function effectiveSharedWatch(item: SharedFields): SharedWatchEntry | undefined {
	if (item.shared_watch) return item.shared_watch;
	const marks = Object.values(item.watch ?? {});
	if (marks.length === 0) return undefined;
	return { watched: true, at: marks.reduce((a, b) => (a > b ? a : b)) };
}

export function isSharedWatched(item: SharedFields): boolean {
	return effectiveSharedWatch(item)?.watched ?? false;
}

/** The list-wide season state, plus whether it was derived from the old
 * per-member entries (`legacy`): every member's seasons together, stamped with
 * the newest entry. */
export function effectiveSharedSeasons(
	item: SharedFields
): (SharedSeasonsEntry & { legacy: boolean }) | undefined {
	if (item.shared_seasons) return { ...item.shared_seasons, legacy: false };
	const entries = Object.values(item.season_watch ?? {});
	if (entries.length === 0) return undefined;
	const seasons = Array.from(new Set(entries.flatMap((e) => e.seasons))).sort((a, b) => a - b);
	return { seasons, at: entries.reduce((a, e) => (e.at > a ? e.at : a), ''), legacy: true };
}

export function sharedSeasonList(item: SharedFields): number[] {
	return effectiveSharedSeasons(item)?.seasons ?? [];
}

/** An item's list-wide place inside a season (#134), or null for none. Unlike
 * watched and seasons there is nothing older to derive it from: a list from
 * before it existed simply has no position. Read it only through here, and judge
 * whether it is *usable* with `episodeProgress` (progress.ts), which ignores a
 * place inside a season that has since been ticked. */
export function sharedEpisodePosition(
	item: Pick<WatchlistItem, 'shared_episode'>
): { season: number; episode: number } | null {
	const e = item.shared_episode;
	return e && e.season !== undefined && e.episode !== undefined
		? { season: e.season, episode: e.episode }
		: null;
}

/**
 * What an item reads as to the code that shows a queue row's position
 * (`episodeProgress`, `remainingRuntime`, the card chip): its list-wide place in
 * place of whatever `current_season` / `current_episode` it may carry from a
 * queue row it was copied from.
 */
export function sharedEpisodeView(item: Pick<WatchlistItem, 'shared_episode'>): {
	current_season: number | null;
	current_episode: number | null;
} {
	const p = sharedEpisodePosition(item);
	return { current_season: p?.season ?? null, current_episode: p?.episode ?? null };
}

/** The fields a new queue row takes from a shared item's place inside a season
 * (#134), with the list's stamp, so the row agrees with the list from the moment
 * it exists. Empty when the list has no place. */
export function queueEpisodeFromShared(
	item: Pick<WatchlistItem, 'shared_episode'>
): Pick<WatchlistItem, 'current_season' | 'current_episode' | 'current_episode_at'> {
	const p = sharedEpisodePosition(item);
	return p && item.shared_episode
		? {
				current_season: p.season,
				current_episode: p.episode,
				current_episode_at: item.shared_episode.at
			}
		: {};
}

/**
 * The write that goes with ticking seasons: a place inside a season that has
 * just been ticked has nothing left to keep (#134), so it is cleared in the same
 * write, the way `updateShowProgress` does for the queue's.
 * Empty when there is no such place, so nothing is written for the ordinary case.
 */
export function clearTickedEpisode(
	item: Pick<WatchlistItem, 'shared_episode'>,
	seasons: number[],
	at: string
): { shared_episode?: SharedEpisodeEntry } {
	const p = sharedEpisodePosition(item);
	// After the place it clears, so it can't lose to it on a stamp that is older.
	return p && seasons.includes(p.season)
		? { shared_episode: { at: stampAfter(item.shared_episode?.at, at) } }
		: {};
}

type MergeCandidate = BackupItem;

/**
 * Same field-group shape as sync.ts's mergeOne: whichever side has the newer
 * `updated_at` wins every field except the two that need their own merge
 * rule. `watched_seasons` already unions (shared with personal sync).
 * `watch` unions per-account (above). `added_by_account_id` is attribution,
 * not an edit — it is set once at creation and should never move just
 * because a later edit happened to originate from someone else's device, so
 * it is kept from whichever side already has it rather than following the
 * LWW winner.
 */
export function mergeCollectionItem(
	local: MergeCandidate | undefined,
	remote: MergeCandidate | undefined
): MergeCandidate {
	if (!local) return { ...(remote as MergeCandidate) };
	if (!remote) return { ...local };

	const localTime = local.updated_at ?? local.added_at;
	const remoteTime = remote.updated_at ?? remote.added_at;
	const winner = remoteTime > localTime ? remote : local;

	const watched_seasons = Array.from(
		new Set([...(local.watched_seasons ?? []), ...(remote.watched_seasons ?? [])])
	).sort((a, b) => a - b);

	const added_at = local.added_at < remote.added_at ? local.added_at : remote.added_at;

	const watch = mergeCollectionWatch(local.watch, remote.watch);
	const in_library = mergeCollectionWatch(local.in_library, remote.in_library);
	const season_watch = mergeCollectionSeasonWatch(local.season_watch, remote.season_watch);
	const shared_watch = mergeSharedWatch(local.shared_watch, remote.shared_watch);
	const shared_seasons = mergeSharedSeasons(local.shared_seasons, remote.shared_seasons);
	const shared_episode = mergeSharedEpisode(local.shared_episode, remote.shared_episode);
	const removal_requests = mergeRemovalRequests(local.removal_requests, remote.removal_requests);
	const added_by_account_id = local.added_by_account_id ?? remote.added_by_account_id ?? null;

	return {
		...winner,
		added_at,
		watched_seasons,
		...(watch ? { watch } : {}),
		...(in_library ? { in_library } : {}),
		...(season_watch ? { season_watch } : {}),
		...(shared_watch ? { shared_watch } : {}),
		...(shared_seasons ? { shared_seasons } : {}),
		...(shared_episode ? { shared_episode } : {}),
		...(removal_requests ? { removal_requests } : {}),
		added_by_account_id
	};
}

/** Key-union merge, same shape as sync.ts's mergeItems but with no local id
 * to preserve — a collection item's identity is entirely tmdb_id+media_type. */
export function mergeCollectionItems(
	local: MergeCandidate[],
	remote: MergeCandidate[]
): MergeCandidate[] {
	const localByKey = new Map<string, MergeCandidate>();
	for (const item of local) localByKey.set(itemKey(item), item);

	const remoteByKey = new Map<string, MergeCandidate>();
	for (const item of remote) remoteByKey.set(itemKey(item), item);

	const keys = new Set([...localByKey.keys(), ...remoteByKey.keys()]);
	const merged: MergeCandidate[] = [];
	for (const key of keys) {
		merged.push(mergeCollectionItem(localByKey.get(key), remoteByKey.get(key)));
	}
	return merged;
}

// ── Ballots (#210 — ranked-choice voting) ─────────────────────────────────
// A member's ballot is one ordered list of up to 5 item keys (1st choice
// first), not a per-item field — unlike `watch`, ranking one title isn't
// independent of ranking another; it's a member's whole ordered list. Lives
// as a sibling of `items` on the collection blob, keyed by account id, same
// per-account map shape as `watch` — but each entry carries its own
// `updatedAt` (unlike `watch`, whose *value* already is a timestamp) since
// an array has no ordering signal to compare across two devices' copies.

export const MAX_BALLOT_SIZE = 5;

export interface BallotEntry {
	/** Ordered item keys (`media_type:tmdb_id`), index 0 = 1st choice. */
	items: string[];
	updatedAt: string;
}

/**
 * Per-account ballots, merged the same way mergeCollectionWatch merges watch
 * marks: whichever side's entry for that account is newer wins *whole* —
 * replacing the other side's ballot outright, not merging item-by-item,
 * since "swap my 2nd and 3rd choice" isn't expressible as a per-item diff.
 */
export function mergeCollectionBallots(
	local: Record<string, BallotEntry>,
	remote: Record<string, BallotEntry>
): Record<string, BallotEntry> {
	const merged: Record<string, BallotEntry> = Object.create(null);
	for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
		const l = local[key];
		const r = remote[key];
		merged[key] = !l ? r : !r ? l : r.updatedAt > l.updatedAt ? r : l;
	}
	return merged;
}

const ITEM_KEY_RE = /^(movie|tv):\d+$/;
const ACCOUNT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_BALLOT_ENTRIES = 50;

/** Same untrusted-payload posture as app-state.ts's parseWatch — a
 * collection blob is written by other members' devices. */
function parseBallotEntry(raw: unknown): BallotEntry | null {
	if (!raw || typeof raw !== 'object') return null;
	const e = raw as Record<string, unknown>;
	const updatedAt = validateIsoDate(e.updatedAt);
	if (!updatedAt || !Array.isArray(e.items)) return null;

	const seen = new Set<string>();
	const items: string[] = [];
	for (const v of e.items) {
		if (items.length >= MAX_BALLOT_SIZE) break;
		if (typeof v !== 'string' || !ITEM_KEY_RE.test(v) || seen.has(v)) continue;
		seen.add(v);
		items.push(v);
	}
	return { items, updatedAt };
}

function parseBallots(raw: unknown): Record<string, BallotEntry> {
	const out: Record<string, BallotEntry> = Object.create(null);
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
	let count = 0;
	for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
		if (count >= MAX_BALLOT_ENTRIES) break;
		if (DANGEROUS_KEYS.has(key) || !ACCOUNT_ID_RE.test(key)) continue;
		const entry = parseBallotEntry(value);
		if (!entry) continue;
		out[key] = entry;
		count++;
	}
	return out;
}

// ── Pull / push ────────────────────────────────────────────────────────────

interface PulledCollectionBlob {
	version: number;
	dekVersion: number;
	items: MergeCandidate[];
	ballots: Record<string, BallotEntry>;
	/** The list's activity log (#344), newest first. */
	activity: ActivityEntry[];
}

/**
 * The blob format this build writes (#336). Sent on every blob PUT; the server
 * refuses a write below the list's minimum, and the first write at a higher
 * number raises that minimum. Bump it only for a change an older build would
 * *strip* when it re-parses and pushes the list (a new field on shared items,
 * say) — not for every release, since every bump makes members on older builds
 * reload before they can edit again. The refused build loses nothing: it can
 * still view the list, and its write is rejected before anything is stored.
 *
 * 3: `shared_watch` / `shared_seasons` on items (#342).
 * 4: `activity`, the list's activity log, beside `items` and `ballots` (#344).
 * 5: `undoes` on an activity entry, naming the entry an undo reversed (#345).
 * 6: `shared_episode` on items, the list's place inside a season (#134).
 * 7: `removal_requests` on items, members' requests to remove a title (#376).
 */
export const COLLECTION_FORMAT = 7;

/**
 * The server refused a write because the list has moved to a newer blob format
 * than this build writes (426). No retry will help; reloading to pick up the
 * newer build will.
 */
export class CollectionUpdateRequiredError extends Error {
	constructor() {
		super('This list was updated by a newer version of Queuest. Reload to keep editing it.');
		this.name = 'CollectionUpdateRequiredError';
	}
}

/**
 * A stale-key 409 ("Key rotated") is distinct from a version conflict: no
 * amount of retrying the same push will fix it, because the ciphertext is
 * encrypted under a DEK generation the server has moved past. The caller
 * needs to re-fetch its wrapped key (see collection-actions.ts) before
 * anything here can succeed again.
 */
export class CollectionKeyRotatedError extends Error {
	constructor() {
		super('This collection’s key changed — refresh your membership and try again.');
		this.name = 'CollectionKeyRotatedError';
	}
}

/**
 * `expectedDekVersion` — the caller's own memberDekVersion, i.e. the
 * generation its `dek` was actually unwrapped under — lets this function
 * tell "encrypted under a generation I don't hold" from "corrupt" (#254)
 * *before* attempting to decrypt, the same distinction the PUT side already
 * makes server-side (blob/+server.ts's memberDekVersion/collectionDekVersion
 * check). Without it, a partial key rotation surfaces as a generic decrypt
 * failure indistinguishable from real corruption — the exact ambiguity
 * X-Collection-Dek-Version exists to resolve. Optional and skipped when
 * omitted: a caller with no independent notion of its own generation (there
 * isn't one currently) simply attempts decrypt and reports whatever
 * happens as collection_decrypt_failed.
 */
async function pullCollectionBlob(
	collectionId: string,
	dek: CryptoKey,
	expectedDekVersion?: number
): Promise<PulledCollectionBlob> {
	const res = await apiFetch(collectionBlobUrl(collectionId), { credentials: 'same-origin' });
	if (!res.ok) throw new Error(`Collection sync GET failed: ${res.status}`);

	const version = Number(res.headers.get('X-Sync-Version') ?? '0');
	const dekVersion = Number(res.headers.get('X-Collection-Dek-Version') ?? '1');
	if (expectedDekVersion !== undefined && dekVersion !== expectedDekVersion) {
		reportFailure('collection_dek_mismatch');
		throw new CollectionKeyRotatedError();
	}

	const bytes = await res.arrayBuffer();
	if (bytes.byteLength === 0) return { version, dekVersion, items: [], ballots: {}, activity: [] };

	let json: string;
	try {
		const plainGz = await decryptBytesWithDek(bytes, dek);
		json = new TextDecoder().decode(await gunzip(plainGz));
	} catch (e) {
		reportFailure('collection_decrypt_failed');
		throw e;
	}
	const parsed = JSON.parse(json) as { items?: unknown[]; ballots?: unknown; activity?: unknown };

	// Every item is re-validated through the same untrusted-payload allowlist
	// as a personal backup, not merely JSON.parse'd and trusted — a collection
	// blob is written by other people's devices, which makes it at least as
	// untrusted as a backup file someone hands you.
	const rawItems = parsed.items ?? [];
	const items = rawItems.map(parseBackupItemPublic).filter((i): i is BackupItem => i !== null);
	// Unlike a personal sync pull (see sync.ts), every caller of this
	// function is sync, never local-file import — a shared collection has no
	// import/export path — so this is unconditionally worth reporting (#254).
	if (items.length < rawItems.length) reportFailure('backup_item_parse_rejected');
	const ballots = parseBallots(parsed.ballots);
	// Written by other people's devices like everything else here, so parsed from
	// the allowlist, not trusted. Trimmed on read too: a log that has grown past
	// its limits (another client's bug, a hand-built blob) never reaches the screen.
	const activity = mergeActivity([parseActivity(parsed.activity)]);

	return { version, dekVersion, items, ballots, activity };
}

// dekVersion is not sent — the server derives it from the caller's own
// membership row (see the PUT handler), which is also what makes a stale-key
// push fail with the rotated-key 409 rather than silently succeeding under a
// generation nobody else can open.
async function pushCollectionBlob(
	collectionId: string,
	dek: CryptoKey,
	items: MergeCandidate[],
	ballots: Record<string, BallotEntry>,
	activity: ActivityEntry[],
	expectedVersion: number
): Promise<{ ok: true; version: number } | { ok: false; conflict: true }> {
	const payload = JSON.stringify({
		items,
		ballots,
		...(activity.length > 0 ? { activity } : {})
	});
	const compressed = await gzip(new TextEncoder().encode(payload));
	const ciphertext = await encryptBytesWithDek(compressed, dek);

	const res = await apiFetch(`${collectionBlobUrl(collectionId)}?version=${expectedVersion}`, {
		method: 'PUT',
		credentials: 'same-origin',
		headers: {
			'Content-Type': 'application/octet-stream',
			'X-Collection-Format': String(COLLECTION_FORMAT)
		},
		body: ciphertext
	});
	if (res.status === 426) {
		reportFailure('collection_format_refused');
		throw new CollectionUpdateRequiredError();
	}
	if (res.status === 409) {
		const body = (await res.json().catch(() => ({}))) as { error?: string };
		if (/rotated/i.test(body.error ?? '')) {
			reportFailure('collection_key_rotated');
			throw new CollectionKeyRotatedError();
		}
		return { ok: false, conflict: true };
	}
	if (!res.ok) throw new Error(`Collection sync PUT failed: ${res.status}`);
	const json = (await res.json()) as { version: number };
	return { ok: true, version: json.version };
}

function jitteredBackoff(attempt: number): Promise<void> {
	// Doubling backoff plus randomised jitter — two members' clients hitting a
	// 409 at the same instant and retrying on the exact same timer would just
	// collide again. Full jitter (not merely "add noise to the interval")
	// keeps a burst of simultaneous writers from staying in lockstep at all,
	// which a fixed or lightly-jittered backoff can still fall into.
	const capped = Math.min(BASE_BACKOFF_MS * 2 ** attempt, 4000);
	const delay = Math.random() * capped;
	return new Promise((resolve) => setTimeout(resolve, delay));
}

/**
 * Reads the latest state of a collection without pushing anything — used to
 * populate a view when it opens. Returns items and ballots together (one
 * blob pull covers both) since every surface that renders shared items also
 * needs ballots to show ranks and the group tally. The activity log (#344) comes
 * in the same pull, for the one place that shows it.
 */
export async function fetchCollectionState(
	collectionId: string,
	dek: CryptoKey,
	expectedDekVersion?: number
): Promise<{
	items: MergeCandidate[];
	ballots: Record<string, BallotEntry>;
	activity: ActivityEntry[];
}> {
	const { items, ballots, activity } = await pullCollectionBlob(
		collectionId,
		dek,
		expectedDekVersion
	);
	return { items, ballots, activity };
}

/** Past this many additions in one write, they are logged as one bulk entry. */
const BULK_ADD_THRESHOLD = 10;

/**
 * What an item mutation did, as activity entries (#344): the difference between
 * the list before the mutation and after it. A title that wasn't there and is
 * now, one that was and isn't, and a change to the list-wide watched state or
 * seasons of one that stayed. Notes, "on my server" marks and the like are not
 * activity. Deriving the entries from the difference, rather than asking every
 * caller to describe what it did, means a new way of changing a list is logged
 * from the day it exists, and the log can't disagree with what was written.
 */
export function diffItemsToActivity(
	before: MergeCandidate[],
	after: MergeCandidate[],
	actor: string | undefined,
	at: string,
	/** When the write is an undo (#345), the entry it reverses: every entry the
	 * write produces says so. */
	undoes?: string
): ActivityEntry[] {
	const undo = undoes ? { undoes } : {};
	const live = (items: MergeCandidate[]) =>
		new Map(items.filter((i) => !i.deleted_at).map((i) => [itemKey(i), i]));
	const was = live(before);
	const now = live(after);
	const out: ActivityEntry[] = [];

	const added: ActivityEntry[] = [];
	for (const [key, item] of now) {
		const prev = was.get(key);
		if (!prev) {
			added.push(makeEntry({ kind: 'added', actor, key, title: item.title, ...undo }, at));
			continue;
		}
		const watchedBefore = isSharedWatched(prev);
		const watchedAfter = isSharedWatched(item);
		if (watchedBefore !== watchedAfter) {
			out.push(
				makeEntry(
					{
						kind: 'watched',
						actor,
						key,
						title: item.title,
						from: { watched: watchedBefore },
						to: { watched: watchedAfter },
						...undo
					},
					at
				)
			);
		}
		const seasonsBefore = sharedSeasonList(prev);
		const seasonsAfter = sharedSeasonList(item);
		if (
			seasonsBefore.length !== seasonsAfter.length ||
			seasonsBefore.some((n) => !seasonsAfter.includes(n))
		) {
			out.push(
				makeEntry(
					{
						kind: 'seasons',
						actor,
						key,
						title: item.title,
						from: { seasons: seasonsBefore },
						to: { seasons: seasonsAfter },
						...undo
					},
					at
				)
			);
		}
	}
	// An import or a bulk add would otherwise fill the log (and push everything
	// else out of it) with one line per title: past a handful, it is one entry.
	if (added.length > BULK_ADD_THRESHOLD) {
		out.unshift(makeEntry({ kind: 'imported', actor, count: added.length }, at));
	} else {
		out.unshift(...added);
	}
	for (const [key, item] of was) {
		if (now.has(key)) continue;
		// What a removed title was like is kept, since the title itself is gone from
		// the list: it is what undoing the removal would put back (#345).
		out.push(
			makeEntry(
				{
					kind: 'removed',
					actor,
					key,
					title: item.title,
					from: { watched: isSharedWatched(item), seasons: sharedSeasonList(item) },
					...undo
				},
				at
			)
		);
	}
	return out;
}

/**
 * Who is making a change, for the activity log. Passing it turns recording on
 * for that write; leaving it out records nothing (seeding a list from a queue,
 * or a person's own "on my server" mark, are not something to log).
 */
export interface ActivityRecording {
	/** The acting account, when it is known. */
	actor: string | undefined;
	/** When it happened; defaults to now. */
	at?: string;
	/** The entry this write undoes (#345), if it is an undo. */
	undoes?: string;
}

/**
 * Runs one full pull -> merge -> mutate -> push cycle for a shared
 * collection, retrying on version conflict with jittered backoff.
 *
 * `localItems` is the caller's last-known snapshot (typically what
 * `fetchCollectionItems` returned, still held in the view's own state — see
 * the module note on why there is no persistent local cache to read this
 * from instead). `applyMutation` receives the freshly merged base — local
 * merged against whatever landed on the server since — and returns the next
 * state, e.g. with one title added, one watch mark toggled, or one title
 * soft-deleted. Applying the mutation *after* merging, on every attempt, is
 * what makes retry safe: a losing attempt's mutation is never dropped, it is
 * simply re-applied on top of a fresher base.
 *
 * With `record`, the write is also added to the list's activity log (#344). The
 * entries are worked out from what the mutation changed, once per attempt and
 * kept across attempts: after a conflict the carried-forward base already holds
 * the change, so only the attempt that first made it can describe it. Their ids
 * are the same however often they are rebuilt, so none is ever added twice.
 */
export async function syncCollectionItems(
	collectionId: string,
	dek: CryptoKey,
	localItems: MergeCandidate[],
	applyMutation: (merged: MergeCandidate[]) => MergeCandidate[],
	expectedDekVersion?: number,
	record?: ActivityRecording
): Promise<MergeCandidate[]> {
	let current = localItems;
	const at = record?.at ?? new Date().toISOString();
	const recorded = new Map<string, ActivityEntry>();
	for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
		const pulled = await pullCollectionBlob(collectionId, dek, expectedDekVersion);
		const merged = mergeCollectionItems(current, pulled.items);
		const next = applyMutation(merged);

		if (record) {
			for (const entry of diffItemsToActivity(merged, next, record.actor, at, record.undoes)) {
				recorded.set(entry.id, entry);
			}
		}

		// Ballots aren't touched by an item mutation — relay forward whatever
		// was just pulled rather than merging against a stale local copy this
		// caller was never tracking in the first place.
		const result = await pushCollectionBlob(
			collectionId,
			dek,
			next,
			pulled.ballots,
			mergeActivity([pulled.activity, [...recorded.values()]]),
			pulled.version
		);
		if (result.ok) return next;

		// 409: someone else's write landed first. Carry `next` forward as the
		// new merge base so this attempt's mutation survives the retry instead
		// of being silently lost.
		current = next;
		await jitteredBackoff(attempt);
	}
	reportFailure('collection_sync_409_exhausted');
	throw new Error('Could not sync this collection after repeated conflicts.');
}

/**
 * Mirrors syncCollectionItems for the other half of the blob: pulls, merges
 * ballots against `localBallots`, applies the caller's mutation, and pushes
 * — relaying `items` straight through unchanged, same reasoning as above but
 * flipped. One low-level pull/push pair backs both functions; which field
 * gets merged-and-mutated versus relayed-through is the only difference.
 */
export async function syncCollectionBallots(
	collectionId: string,
	dek: CryptoKey,
	localBallots: Record<string, BallotEntry>,
	applyMutation: (merged: Record<string, BallotEntry>) => Record<string, BallotEntry>,
	expectedDekVersion?: number
): Promise<Record<string, BallotEntry>> {
	let current = localBallots;
	for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
		const pulled = await pullCollectionBlob(collectionId, dek, expectedDekVersion);
		const merged = mergeCollectionBallots(current, pulled.ballots);
		const next = applyMutation(merged);

		const result = await pushCollectionBlob(
			collectionId,
			dek,
			pulled.items,
			next,
			mergeActivity([pulled.activity]),
			pulled.version
		);
		if (result.ok) return next;

		current = next;
		await jitteredBackoff(attempt);
	}
	reportFailure('collection_sync_409_exhausted');
	throw new Error('Could not sync this collection after repeated conflicts.');
}

/** Re-exported for callers that only need the WatchlistItem-shaped type
 * without pulling in app-state.ts's whole surface. */
export type { WatchlistItem };
export type { BackupItem as CollectionItem };
