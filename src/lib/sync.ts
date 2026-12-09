// Client sync engine (#101, part of the #79 sync epic). Wraps #100's
// encrypted-blob API in a merge-then-push loop that keeps this device's
// IndexedDB and the server's opaque blob converged, without ever letting the
// server see plaintext or this device's local (autoIncrement) ids.
import { itemKey, type WatchlistItem, type Provider } from './types';
import {
	getAllIncludingDeleted,
	replaceAll,
	setServices,
	getSyncDek,
	setSyncDek,
	clearSyncDek,
	clearUserPrivateKey,
	getMeta,
	setMeta,
	deleteMeta,
	setClockOffsetMs,
	onMutation
} from './db';
import {
	parseStoredMediaServer,
	mergeMediaServer,
	readStoredMediaServer,
	writeStoredMediaServer,
	type StoredMediaServer
} from './media-server-config';
import {
	serializeSyncSnapshot,
	deserializeAppState,
	applyPrefs,
	type AppStatePrefs,
	type BackupItem
} from './app-state';
import { ensureKeypair } from './keypair';
import { importDek, encryptBytesWithDek, decryptBytesWithDek } from './crypto';
import { gzip, gunzip } from './gzip';
import { reportFailure } from './report-failure';
import { parseActivity, type ActivityEntry } from './activity';
import { mergeRemoteActivity } from './activity-log';

const BLOB_URL = '/api/sync/blob';
const MAX_RETRIES = 5;
const DEBOUNCE_MS = 3000;
const LAST_PUSHED_AT_KEY = 'sync_last_pushed_at';
const SYNC_EMAIL_KEY = 'sync_email';

// ── Status broadcasting ──────────────────────────────────────────────────
// A plain listener list, not a Svelte $state store — this module has to stay
// importable from plain vitest (no Svelte plugin loaded there, same reason
// db.ts's mutation hook is a callback list rather than a rune; see #128).
// The Settings UI mirrors this into its own local $state via
// onSyncStatusChange() rather than importing reactive state directly.
export interface SyncStatus {
	status: 'idle' | 'syncing' | 'offline' | 'error';
	lastSyncedAt: string | null;
	error: string;
	email: string | null;
	/** The server stopped accepting this device's sign-in (a 401 on sync or a
	 * shared list). Everything that needs the account is paused until the person
	 * signs in again; local data is untouched (#320). */
	sessionExpired: boolean;
	/** This account's own user id, once something has had to look it up (#337).
	 * The client is only ever told its email at sign-in; the id shows up as
	 * `ownerUserId` on lists it owns and in each list's member roster, and is
	 * what shared items key per-member marks (`watch`, `in_library`) by. Held
	 * here so it's resolved once, not once per list per action. */
	accountId: string | null;
}

let status: SyncStatus = {
	status: 'idle',
	lastSyncedAt: null,
	error: '',
	email: null,
	sessionExpired: false,
	accountId: null
};
const statusListeners: ((s: SyncStatus) => void)[] = [];

function updateStatus(patch: Partial<SyncStatus>): void {
	status = { ...status, ...patch };
	for (const cb of statusListeners) cb(status);
}

export function getSyncStatus(): SyncStatus {
	return status;
}

/** Subscribes to status changes; immediately replays the current status so a
 * late subscriber isn't stuck showing stale defaults. Returns an unsubscribe. */
export function onSyncStatusChange(cb: (s: SyncStatus) => void): () => void {
	statusListeners.push(cb);
	cb(status);
	return () => {
		const i = statusListeners.indexOf(cb);
		if (i >= 0) statusListeners.splice(i, 1);
	};
}

// ── Enable / disable ─────────────────────────────────────────────────────
// Generating the DEK, wrapping it under the passphrase-derived key, and
// calling the signup/signin/recover endpoints is #103's (Sync settings UI)
// / sync-account-actions.ts's job — this module just needs somewhere to
// hand the already-generated DEK (and the email it belongs to, for display)
// once that flow has them.

export async function enableSyncWithDek(dekB64url: string, email: string): Promise<void> {
	const dek = await importDek(dekB64url, false);
	await setSyncDek(dek);
	await setMeta(SYNC_EMAIL_KEY, email);

	// Every path that unlocks the DEK — signup, signin, recovery — funnels
	// through here, which makes it the one place the collaboration keypair
	// (#189) can be established or restored for this device.
	//
	// Best-effort: a keypair failure must not fail sign-in. Personal sync does
	// not need it, and the collections UI calls ensureKeypair() again before it
	// needs one, so the cost of failing here is a retry later rather than an
	// account the user cannot get into.
	try {
		await ensureKeypair(dek);
	} catch {
		// Swallowed deliberately — see above.
	}

	// A different account signing in on this device must not inherit the last
	// one's id.
	updateStatus({
		email,
		status: 'idle',
		error: '',
		sessionExpired: false,
		...(status.email !== email ? { accountId: null } : {})
	});
}

const ACCOUNT_ID_KEY = 'sync_account_id';

/** Remembers this account's user id once it's been worked out (#337), and keeps
 * it on the device (with the email it belongs to) so the next page load has it
 * without asking. */
export function setAccountId(accountId: string): void {
	updateStatus({ accountId });
	const email = status.email;
	if (email) void setMeta(ACCOUNT_ID_KEY, JSON.stringify({ email, id: accountId })).catch(() => {});
}

/**
 * Makes sure this device knows its own account id (#338: the queue's drag
 * handles are colored by it, and there may be no shared list to work it out
 * from). Uses the stored one if it's for the signed-in email; otherwise asks
 * the server once. Silent on failure: handles just stay neutral until a later
 * load succeeds.
 */
export async function ensureAccountId(): Promise<void> {
	if (status.accountId || !(await isSyncEnabled())) return;
	if (!status.email) await restoreSyncState();
	if (status.accountId || !status.email) return;
	try {
		const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
		if (res.status === 401) {
			await markSessionExpired();
			return;
		}
		if (!res.ok) return;
		const body = (await res.json()) as { id?: unknown; email?: unknown };
		if (typeof body.id === 'string' && body.email === status.email) setAccountId(body.id);
	} catch {
		// offline, or the server is down: try again next load
	}
}

export const SESSION_EXPIRED_MESSAGE = 'Your sign-in expired. Sign in again to resume syncing.';

/**
 * Called when the server answers 401 to a request this device's account
 * should be able to make (#320). The shared-list calls used to swallow it —
 * the Lists page just rendered as if there were none — so one place now flips
 * the app-wide status that the banner and Settings read. No-op on a device
 * with sync off: a signed-out visitor getting a 401 isn't an expired session.
 */
export async function markSessionExpired(): Promise<void> {
	if (status.sessionExpired) return;
	if (!(await isSyncEnabled())) return;
	updateStatus({ sessionExpired: true, status: 'error', error: SESSION_EXPIRED_MESSAGE });
}

export async function isSyncEnabled(): Promise<boolean> {
	return (await getSyncDek()) !== undefined;
}

export async function disableSync(): Promise<void> {
	await clearSyncDek();
	// The private key is account material, not queue data — leaving it behind
	// on a signed-out device would outlive the session that justified it.
	await clearUserPrivateKey();
	await deleteMeta(ACCOUNT_ID_KEY).catch(() => {});
	updateStatus({
		email: null,
		status: 'idle',
		error: '',
		lastSyncedAt: null,
		sessionExpired: false,
		accountId: null
	});
}

/** Restores the status (email, last-synced time) from IndexedDB on app
 * startup, so the UI shows the right thing before the first sync cycle of
 * this page load has run. No-op if sync was never enabled on this device. */
export async function restoreSyncState(): Promise<void> {
	const dek = await getSyncDek();
	if (!dek) return;
	const [email, lastSyncedAt, storedAccount] = await Promise.all([
		getMeta(SYNC_EMAIL_KEY),
		getMeta(LAST_PUSHED_AT_KEY),
		getMeta(ACCOUNT_ID_KEY)
	]);
	let accountId: string | null = null;
	try {
		const parsed = storedAccount
			? (JSON.parse(storedAccount) as { email?: string; id?: string })
			: {};
		// Only trust it for the account it was stored for.
		if (email && parsed.email === email && typeof parsed.id === 'string') accountId = parsed.id;
	} catch {
		// unreadable: ask the server again
	}
	updateStatus({
		email: email ?? null,
		lastSyncedAt: lastSyncedAt ?? null,
		...(accountId ? { accountId } : {})
	});
}

// ── Merge (the reviewable core) ──────────────────────────────────────────
// Identity: [tmdb_id, media_type] — one row per title (#274; #221 briefly
// made the store's uniqueness per-list instead, which required a
// significantly more involved merge here to avoid misreading an ordinary
// list move as a new duplicate — #274 reverts that and closes the gap by
// making list membership its own per-key merged field, below, instead of
// part of row identity).
//
// Field-group merge, not whole-item LWW: blind LWW would lose real work
// (device A marks something watched while device B updates its own copy of
// the same title — one edit silently wins and the other vanishes). Instead,
// whichever side has the newer updated_at wins every field *except*
// watched_seasons (unions — monotonic and conflict-free — until both sides
// carry a stamp, see mergeSeasons), the watched state (its own stamp, see
// mergeWatchedState), the episode position (#134, its own stamp, see
// mergeEpisode) and queue_tags (its own per-key LWW-element-set, since
// unlike watched_seasons a list membership has to be removable — see
// mergeQueueTags).
//
// (The originating issue's merge table lists per-field LWW groups —
// watched_at/current_season/current_episode, queue_tag/title,
// TMDB-derived — down to individual fields. Folding every other field into one
// "newer wins" bundle is equivalent for the fields that need no more, and simpler.)

type LocalItem = WatchlistItem;
type MergeCandidate = Omit<WatchlistItem, 'id'> & { id?: number };
type QueueTags = NonNullable<WatchlistItem['queue_tags']>;

/**
 * Per-key LWW-element-set merge for list membership — same shape as
 * collection-sync.ts's mergeCollectionWatch (per-key, newer `at` wins), but
 * with a `deleted` flag riding along in the value rather than the map only
 * ever growing. A plain union (like watched_seasons' merge) can't express
 * *removal*: untagging on one device would get silently resurrected by a
 * stale copy on another that hasn't synced yet. This always runs — it's not
 * part of the whole-field-bundle winner above — so a tag change survives
 * regardless of which side wins the rest of the fields.
 */
function mergeQueueTags(
	local: QueueTags | undefined,
	remote: QueueTags | undefined
): QueueTags | undefined {
	if (!local) return remote;
	if (!remote) return local;
	const merged: QueueTags = {};
	for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
		const l = local[key];
		const r = remote[key];
		merged[key] = !l ? r : !r ? l : r.at > l.at ? r : l;
	}
	return Object.keys(merged).length > 0 ? merged : undefined;
}

type WatchedFields = Pick<
	WatchlistItem,
	'watched_at' | 'watched_state_at' | 'watched_seasons' | 'watched_seasons_at'
>;

/**
 * Watched state (#342): when both copies carry a `watched_state_at` and they
 * differ, the newer stamp's state wins — so an unwatch on one device isn't
 * undone by an unrelated edit (a tag, a note) that happened to be saved later
 * on another. Otherwise, including whenever either side has no stamp (a row
 * from before stamps, or one an older build re-saved), the row's overall
 * winner decides, exactly as before. The stamp travels with its value.
 */
function mergeWatchedState(
	local: WatchedFields,
	remote: WatchedFields,
	winner: WatchedFields
): Pick<WatchedFields, 'watched_at' | 'watched_state_at'> {
	const l = local.watched_state_at;
	const r = remote.watched_state_at;
	const source = l && r && l !== r ? (r > l ? remote : local) : winner;
	return {
		watched_at: source.watched_at,
		...(source.watched_state_at ? { watched_state_at: source.watched_state_at } : {})
	};
}

/**
 * Season progress (#342). When both copies carry a `watched_seasons_at` and
 * they differ, the newer stamp's list wins whole, so clearing a season sticks
 * instead of being unioned back by a stale copy. Anything else unions, as it
 * always did: it's monotonic and loses nothing, which matters for an unstamped
 * side (an older build's copy) whose additions would otherwise vanish. A
 * stamp is kept only while it's still true of the result — a union that
 * gained a season the stamped side didn't have has no single time, so it goes
 * unstamped and a shared list's stamped state outranks it.
 */
function mergeSeasons(
	local: WatchedFields,
	remote: WatchedFields
): Pick<WatchedFields, 'watched_seasons' | 'watched_seasons_at'> {
	const sorted = (xs: number[]) => Array.from(new Set(xs)).sort((a, b) => a - b);
	const l = local.watched_seasons_at;
	const r = remote.watched_seasons_at;
	if (l && r && l !== r) {
		const newer = r > l ? remote : local;
		return {
			watched_seasons: sorted(newer.watched_seasons ?? []),
			watched_seasons_at: newer.watched_seasons_at
		};
	}
	const union = sorted([...(local.watched_seasons ?? []), ...(remote.watched_seasons ?? [])]);
	const same = (xs: number[] | undefined) => {
		const s = sorted(xs ?? []);
		return s.length === union.length && s.every((n, i) => n === union[i]);
	};
	const stamps = [local, remote]
		.filter((x) => x.watched_seasons_at && same(x.watched_seasons))
		.map((x) => x.watched_seasons_at as string)
		.sort();
	const at = stamps.at(-1);
	return { watched_seasons: union, ...(at ? { watched_seasons_at: at } : {}) };
}

type EpisodeFields = Pick<
	WatchlistItem,
	'current_season' | 'current_episode' | 'current_episode_at'
>;

/**
 * The episode position (#134). When both copies carry a `current_episode_at` and
 * they differ, the newer stamp's position wins, so a step on one device isn't
 * lost to an unrelated edit (a tag, a note) that happened to be saved later on
 * another. Otherwise, including whenever either side has no stamp, the row's
 * overall winner decides, as it did before the stamp existed. The stamp travels
 * with its value, and a cleared position keeps its stamp: that is what lets
 * "stepped back to none" win. A position left stale by the other side's season
 * ticks needs no handling here, since it is ignored when read, see
 * `episodeProgress`.
 */
function mergeEpisode(
	local: EpisodeFields,
	remote: EpisodeFields,
	winner: EpisodeFields
): EpisodeFields {
	const l = local.current_episode_at;
	const r = remote.current_episode_at;
	const source = l && r && l !== r ? (r > l ? remote : local) : winner;
	return {
		...(source.current_season != null && source.current_episode != null
			? { current_season: source.current_season, current_episode: source.current_episode }
			: {}),
		...(source.current_episode_at ? { current_episode_at: source.current_episode_at } : {})
	};
}

function mergeOne(local: LocalItem | undefined, remote: BackupItem | undefined): MergeCandidate {
	if (!local) return { ...(remote as BackupItem) };
	if (!remote) return { ...local };

	const localTime = local.updated_at ?? local.added_at;
	const remoteTime = remote.updated_at ?? remote.added_at;
	const winner = remoteTime > localTime ? remote : local;

	// added_at: keep whichever is earlier — it's "when this title first
	// entered the queue," which shouldn't move just because a later sync's
	// winner happened to have a different (e.g. defaulted) value.
	const added_at = local.added_at < remote.added_at ? local.added_at : remote.added_at;

	// The winner's own stamps are stripped first: they're re-derived below, and a
	// stale one must not survive next to a value from the other side.
	const {
		watched_state_at: _stateAt,
		watched_seasons_at: _seasonsAt,
		current_season: _season,
		current_episode: _episode,
		current_episode_at: _episodeAt,
		...rest
	} = winner as MergeCandidate;
	return {
		...rest,
		id: local.id,
		added_at,
		...mergeWatchedState(local, remote, winner),
		...mergeSeasons(local, remote),
		...mergeEpisode(local, remote, winner),
		// Always the per-key merge below, never winner's raw value — a tag
		// change must survive independently of which side wins everything else.
		queue_tags: mergeQueueTags(local.queue_tags, remote.queue_tags)
	};
}

/**
 * Merges this device's full local state (including tombstones) against a
 * remote snapshot just pulled from the server, producing the list to hand
 * to replaceAll(). Every local id is preserved; remote-only items get no id
 * so IndexedDB's key generator assigns one. Flat key-union — same shape as
 * collection-sync.ts's mergeCollectionItems — since identity is one row per
 * title again (#274); list membership merges as its own field, not as part
 * of what identifies a row.
 */
export function mergeItems(local: LocalItem[], remote: BackupItem[]): MergeCandidate[] {
	const localByKey = new Map(local.map((item) => [itemKey(item), item]));
	const remoteByKey = new Map(remote.map((item) => [itemKey(item), item]));

	const merged: MergeCandidate[] = [];
	for (const key of new Set([...localByKey.keys(), ...remoteByKey.keys()])) {
		merged.push(mergeOne(localByKey.get(key), remoteByKey.get(key)));
	}
	return merged;
}

/**
 * Services: a single LWW register (db.ts stamps `services_updated_at` in
 * meta on every services write), not per-row tombstones — it's a small set
 * of ids, so one timestamp for "the set changed" is enough.
 */
function mergeServices(
	local: Provider[],
	localUpdatedAt: string | undefined,
	remote: Provider[] | undefined,
	remoteUpdatedAt: string | undefined
): Provider[] {
	if (!remote) return local;
	if (!localUpdatedAt) return remote;
	if (!remoteUpdatedAt) return local;
	return remoteUpdatedAt > localUpdatedAt ? remote : local;
}

/**
 * Prefs: no per-field timestamps are tracked, so this uses the coarser
 * signal already on hand — the sync blob's own server-side updated_at vs.
 * this device's own last successful push. If nothing has been pushed from
 * *this* device more recently than the blob's last write, the pulled prefs
 * are at least as fresh as what's local, so take them; otherwise keep local
 * (this device's own unpushed edits are newer than what it's about to pull).
 */
function mergePrefs(
	local: AppStatePrefs,
	remote: AppStatePrefs | undefined,
	remoteBlobUpdatedAt: string | undefined,
	lastPushedAt: string | undefined
): AppStatePrefs {
	if (!remote) return local;
	if (!remoteBlobUpdatedAt) return local;
	if (!lastPushedAt || remoteBlobUpdatedAt >= lastPushedAt) return { ...local, ...remote };
	return local;
}

// ── Push/pull cycle ───────────────────────────────────────────────────────

interface PulledBlob {
	version: number;
	bytes: ArrayBuffer | null;
	updatedAt: string | null;
}

async function getBlob(): Promise<PulledBlob> {
	const res = await fetch(BLOB_URL, { credentials: 'same-origin' });
	if (res.status === 401) {
		await markSessionExpired();
		throw new Error(SESSION_EXPIRED_MESSAGE);
	}
	if (!res.ok) throw new Error(`Sync GET failed: ${res.status}`);
	const version = Number(res.headers.get('X-Sync-Version') ?? '0');
	const updatedAt = res.headers.get('X-Sync-Updated-At');
	const bytes = await res.arrayBuffer();
	return { version, bytes: bytes.byteLength > 0 ? bytes : null, updatedAt };
}

async function putBlob(
	body: ArrayBuffer,
	expectedVersion: number
): Promise<{ ok: true; version: number } | { ok: false; conflict: true }> {
	const res = await fetch(`${BLOB_URL}?version=${expectedVersion}`, {
		method: 'PUT',
		credentials: 'same-origin',
		headers: { 'Content-Type': 'application/octet-stream' },
		body
	});
	const serverDate = res.headers.get('Date');
	if (serverDate) {
		const offset = new Date(serverDate).getTime() - Date.now();
		if (Number.isFinite(offset)) setClockOffsetMs(offset);
	}
	if (res.status === 409) return { ok: false, conflict: true };
	if (res.status === 401) {
		await markSessionExpired();
		throw new Error(SESSION_EXPIRED_MESSAGE);
	}
	if (!res.ok) throw new Error(`Sync PUT failed: ${res.status}`);
	const json = (await res.json()) as { version: number };
	return { ok: true, version: json.version };
}

let syncing: Promise<void> | null = null;

/**
 * Runs one full pull -> merge -> push cycle, bounded-retrying on 409
 * (another device's write landed first: re-GET, re-merge, re-PUT). Calls
 * collapse into whichever cycle is already in flight rather than queuing —
 * a mutation that lands mid-sync will be picked up by the *next* trigger
 * (debounced-after-mutation fires again), not lost.
 */
export async function syncNow(): Promise<void> {
	if (syncing) return syncing;
	syncing = runSync().finally(() => {
		syncing = null;
	});
	return syncing;
}

async function runSync(): Promise<void> {
	const dek = await getSyncDek();
	if (!dek) return; // sync not enabled on this device

	if (typeof navigator !== 'undefined' && navigator.onLine === false) {
		updateStatus({ status: 'offline' });
		return;
	}

	updateStatus({ status: 'syncing' });
	try {
		await runSyncCycle(dek);
		updateStatus({ status: 'idle', error: '', sessionExpired: false });
	} catch (e) {
		updateStatus({ status: 'error', error: e instanceof Error ? e.message : 'Sync failed' });
		throw e;
	}
}

async function runSyncCycle(dek: CryptoKey): Promise<void> {
	for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
		const pulled = await getBlob();

		let remoteItems: BackupItem[] = [];
		let remotePrefs: AppStatePrefs | undefined;
		let remoteServices: Provider[] | undefined;
		let remoteMediaServer: StoredMediaServer | null = null;
		let remoteActivity: ActivityEntry[] = [];
		if (pulled.bytes) {
			const plainGz = await decryptBytesWithDek(pulled.bytes, dek);
			const json = new TextDecoder().decode(await gunzip(plainGz));
			const raw = JSON.parse(json);
			const parsed = deserializeAppState(raw);
			// Sync-only (never in an export), so it's read here rather than in
			// deserializeAppState. Validated: it decides where the browser sends
			// a token.
			remoteMediaServer = parseStoredMediaServer(raw?.mediaServer);
			// Also sync-only: the activity log (#344), validated like everything else
			// another device wrote.
			remoteActivity = parseActivity(raw?.activity);
			remoteItems = parsed.items;
			remotePrefs = parsed.prefs;
			remoteServices = parsed.services;
			// A well-formed-looking item from another of this account's own
			// devices failing validation is otherwise unknowable (#254) — this
			// isn't a hand-edited backup file, it's this same sync engine's own
			// output on a different device.
			if (parsed.rejectedItemCount > 0) reportFailure('backup_item_parse_rejected');
		}

		const [localSnapshot, localServicesUpdatedAt, lastPushedAt, localMediaServer] =
			await Promise.all([
				serializeSyncSnapshot(),
				getMeta('services_updated_at'),
				getMeta(LAST_PUSHED_AT_KEY),
				readStoredMediaServer()
			]);
		const mergedMediaServer = mergeMediaServer(localMediaServer, remoteMediaServer);

		const mergedItems = mergeItems(localSnapshot.items, remoteItems);
		const mergedServices = mergeServices(
			localSnapshot.services,
			localServicesUpdatedAt,
			remoteServices,
			pulled.updatedAt ?? undefined
		);
		const mergedPrefs = mergePrefs(
			localSnapshot.prefs,
			remotePrefs,
			pulled.updatedAt ?? undefined,
			lastPushedAt
		);

		// Apply locally first (silent — this is the engine's own write, not a
		// user mutation that should schedule another push), then re-read via
		// getAllIncludingDeleted so the push payload has real local ids
		// stripped (never leak a device-local autoIncrement id to the server).
		await Promise.all([
			replaceAll(mergedItems, { silent: true }),
			setServices(mergedServices, { silent: true })
		]);
		applyPrefs(mergedPrefs);
		if (mergedMediaServer && mergedMediaServer !== localMediaServer) {
			await writeStoredMediaServer(mergedMediaServer);
		}

		// The log is a union by id, so merging it is the same every attempt and
		// needs no version of its own.
		const mergedActivity = await mergeRemoteActivity(remoteActivity);

		const finalItems = (await getAllIncludingDeleted()).map(
			({ id: _id, ...rest }) => rest as BackupItem
		);
		const payload = JSON.stringify({
			version: localSnapshot.version,
			prefs: mergedPrefs,
			items: finalItems,
			services: mergedServices,
			...(mergedMediaServer ? { mediaServer: mergedMediaServer } : {}),
			...(mergedActivity.length > 0 ? { activity: mergedActivity } : {})
		});
		const compressed = await gzip(new TextEncoder().encode(payload));
		const ciphertext = await encryptBytesWithDek(compressed, dek);

		const result = await putBlob(ciphertext, pulled.version);
		if (result.ok) {
			const now = new Date().toISOString();
			await setMeta(LAST_PUSHED_AT_KEY, now);
			updateStatus({ lastSyncedAt: now });
			return;
		}
		// 409: another write landed between our GET and PUT. Loop — re-GET,
		// re-merge (idempotent; merging the same local state again against a
		// newer remote is safe), re-PUT.
	}
	reportFailure('sync_409_exhausted');
	throw new Error('Sync failed after repeated version conflicts');
}

// ── Triggers ───────────────────────────────────────────────────────────────
// App load, visibilitychange, debounced-after-mutation, and a manual
// "Sync now" button (the button itself is #103's UI; syncNow() above is what
// it calls). No websockets, no Durable Objects, no delta sync — the blob is
// under a megabyte, whole-blob sync on these triggers is correct and boring.

let debounceTimer: ReturnType<typeof setTimeout> | undefined;
let triggersInitialized = false;

function scheduleDebouncedSync(): void {
	if (debounceTimer) clearTimeout(debounceTimer);
	debounceTimer = setTimeout(() => void syncNow(), DEBOUNCE_MS);
}

/** Call once at app startup (e.g. +layout.svelte's onMount). Idempotent. */
export function initSyncTriggers(): void {
	if (triggersInitialized) return;
	triggersInitialized = true;

	void restoreSyncState().then(() => {
		void ensureAccountId();
		return syncNow();
	}); // app load

	document.addEventListener('visibilitychange', () => {
		if (document.visibilityState === 'visible') void syncNow();
	});

	// Edits made offline are queued by the mutation trigger below but can't
	// push; the moment a connection returns, push them rather than waiting for
	// the next tab switch or edit.
	window.addEventListener('online', () => void syncNow());

	onMutation(scheduleDebouncedSync);
}
