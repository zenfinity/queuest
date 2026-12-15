export interface CastMember {
	name: string;
	character: string;
	profile_path: string | null;
	id?: number; // TMDB person id, for resolving an IMDb link (#180); absent on pre-#180 rows
}

export interface Provider {
	provider_id: number;
	provider_name: string;
	logo_path: string;
}

export interface SeasonSummary {
	season_number: number;
	episode_count: number;
	name: string;
	runtime_minutes: number; // estimated: episode_count × avg_episode_runtime
}

export interface ReleaseInfo {
	/** For movies not yet on streaming: confirmed theatrical date */
	theatrical_date?: string | null;
	/** For movies: confirmed digital/streaming release date from TMDB */
	digital_date?: string | null;
	/** For movies: estimated streaming window (derived when no digital_date) */
	streaming_estimate?: string | null;
	/** For TV: upcoming season number */
	next_season?: number | null;
	/** For TV: upcoming season premiere date OR next episode air date (ISO string) */
	next_season_date?: string | null;
	/** True when next_season_date is a mid-season episode (not the season premiere) */
	currently_airing?: boolean;
	/** TMDB status string, e.g. "Post Production", "Returning Series", "Ended" */
	status?: string | null;
}

export interface WatchlistItem {
	id: number;
	tmdb_id: number;
	media_type: 'movie' | 'tv';
	title: string;
	poster_path: string | null;
	overview: string | null;
	year?: string | null; // release year, from SearchResult.year at add-time; absent on pre-#224 rows
	providers: Provider[];
	rentable?: boolean; // true if available to rent/buy but not on subscription
	runtime_minutes: number | null; // total runtime (all seasons)
	seasons: SeasonSummary[]; // TV only; empty array for movies / pre-feature items
	watched_seasons: number[]; // season numbers fully completed
	added_at: string;
	watched_at: string | null;
	// When the watched state last CHANGED, in either direction (#342). `watched_at`
	// can't say this: it goes null on unwatch, so an unwatch has no time of its
	// own, and `updated_at` moves on every edit (a tag, a note). The stamp is what
	// lets "newest wins" compare a queue row against a shared list's state. Absent
	// on rows from before it existed, and on any row an older build re-saved (it
	// drops fields it doesn't know) — absent always means "older than any stamp".
	watched_state_at?: string;
	// The same for `watched_seasons`: when the season list last changed, so a
	// cleared season can win a merge instead of being unioned back (#342).
	watched_seasons_at?: string;
	// Episode-level progress (#134): the one season you're partway through and how
	// many of its episodes you've watched, "S3 E4". Both set, or both absent. Only
	// meaningful while that season exists, isn't ticked, and 1 <= episode < its
	// episode_count; anything else is read as no progress (`episodeProgress` in
	// progress.ts), so a stale value left behind by a sync or a refreshed season list
	// is harmless.
	current_season?: number | null;
	current_episode?: number | null;
	// When that position last changed, including being cleared (a season ticked,
	// or stepped back to none), so "newest wins" can compare a queue row against a
	// shared list's position (`shared_episode`) and one device's copy against
	// another's. Absent on rows from before it existed and on any row an older
	// build re-saved — absent always means "older than any stamp".
	current_episode_at?: string;
	updated_at?: string; // last-write-wins sync timestamp; optional for pre-v3 rows until backfilled
	deleted_at?: string | null; // soft-delete tombstone; set by removeItem, never surfaced in getAll()
	sort_order?: number; // custom "Rank" sort position (#216); lower sorts first, need not be contiguous
	release?: ReleaseInfo | null;
	// Per-list membership (#274) — a title lives in one row now, not one row per
	// list, so membership is a map: list name -> when it was added/removed. `at`
	// backs a per-key LWW-element-set merge across devices (see sync.ts's
	// mergeOne) — a plain union can't express removal, so untagging writes a
	// `deleted: true` tombstone rather than deleting the key outright. `rank` is
	// this list's own ordering for the item (unused by PR1's UI; carried through
	// for PR2's per-list rank). Use activeQueueTags/hasActiveTag below rather
	// than reading this map directly — every "is this item in list X" check has
	// to skip deleted entries the same way, or a missed spot silently
	// resurrects a removed tag.
	queue_tags?: Record<string, { rank?: number; at: string; deleted?: true }>;
	genres?: string[];
	cast?: CastMember[];
	director?: string | null; // movie director
	director_id?: number | null; // TMDB person id for director, for an IMDb link (#180); movies only
	creator?: string | null; // TV show creator(s) — not linkable: a joined string of possibly several names, see #180
	imdb_id?: string | null; // e.g. "tt0111161" — from TMDB external_ids, for a "View on IMDb" link
	notes?: string; // free-text note (#155). No UI reads or writes it since v1.74.0 (#366); still carried through sync, backup and shared lists so a saved note isn't lost
	// When the user marked this title as available on their own media server
	// (Jellyfin/Plex/etc.) — a timestamp rather than a boolean so the detail
	// panel can say when. Manual for now; unset/null means "not marked".
	// Personal-queue only: shared-list items never set it.
	in_library_at?: string | null;
	backdrop_path?: string | null; // wide 16:9 image, distinct from poster_path; powers the detail panel's desktop-only hero (#133)

	// ── Collaborative Collections (#188) ────────────────────────────────────
	// Unused by a personal (non-collection) item — the personal merge engine
	// in sync.ts never reads either field. Present here rather than on a
	// separate CollectionItem type because collection blobs are serialized
	// through the same BackupItem shape as personal sync (see
	// app-state.ts's parseBackupItem), and duplicating the whole interface
	// for two extra optional fields would be the greater evil.

	// Per-account watch marks: account id -> the ISO timestamp they marked
	// this watched. A map, not a boolean, because a shared item can be
	// watched by some members and not others, and each mark needs to survive
	// a concurrent mark by someone else — see mergeCollectionWatch in
	// collection-sync.ts for why this can't be whole-item LWW.
	watch?: Record<string, string>;
	// Per-account "On my media server" marks for a shared item: account id ->
	// when they marked it. The shared-list counterpart of in_library_at, kept
	// per account for the same reason as `watch` (one member's server says
	// nothing about another's), and merged the same way.
	in_library?: Record<string, string>;
	// Per-member season progress on a shared item (#329): account id -> the
	// seasons that member has watched. Each person's progress is their own fact
	// (the shared list doesn't have one group progress), visible to the other
	// members. An entry carries its own `at`, like a ballot does, since an array
	// has no ordering signal for merging two of one person's devices' copies —
	// and so that clearing it (an empty `seasons` with a newer `at`) wins a merge
	// instead of being resurrected by a stale copy.
	season_watch?: Record<string, SeasonWatchEntry>;
	// The list-wide watched state (#342): one value for the whole list, the same
	// for every member, replacing the per-account `watch` map above. It carries
	// its own timestamp so that both "watched" and "unwatched" survive a merge
	// (a bare flag can't express a clear): the newer `at` wins, and on a tie
	// unwatched does. Absent on lists from before it existed; read it through
	// effectiveSharedWatch in collection-sync.ts, which derives it from the legacy
	// `watch` map until someone acts.
	shared_watch?: SharedWatchEntry;
	// The list-wide season progress (#342), the same idea for `season_watch`:
	// the complete list of watched seasons, newest `at` wins whole, so clearing a
	// season sticks. Read it through effectiveSharedSeasons.
	shared_seasons?: SharedSeasonsEntry;
	// The list-wide place inside a season (#134), "S3 E4": the same idea for the
	// queue's `current_season` / `current_episode`. Newest `at` wins whole, and
	// "none" is a stamped value too, so stepping back or finishing a season sticks.
	// Read it through effectiveSharedEpisode. A shared item never carries the
	// queue's own pair: toCollectionItem turns it into this.
	shared_episode?: SharedEpisodeEntry;
	// Members' requests that the owner remove this title (#376): account id ->
	// where that request stands. Only the owner may remove a title from a shared
	// list, so a member asks instead: their entry hides the title for them, and
	// while it is `asked` it is on the owner's list of requests. Per account, newer
	// `at` wins whole (see mergeRemovalRequests); read it through removal-requests.ts.
	removal_requests?: Record<string, RemovalRequestEntry>;
	// Which account originally added this title. Attribution, not edit
	// tracking — kept stable across merges rather than following whichever
	// side wins the field-group LWW.
	added_by_account_id?: string | null;
}

/**
 * Where one member's request to remove a title stands (#376): `asked` (waiting
 * on the owner), `kept` (the owner said no; still hidden for the member, who can
 * bring it back) or `withdrawn` (they brought it back). `withdrawn` is stored,
 * not deleted, so a stale copy still saying `asked` loses the merge.
 */
export type RemovalRequestState = 'asked' | 'kept' | 'withdrawn';

export interface RemovalRequestEntry {
	state: RemovalRequestState;
	at: string;
}

/** One member's season progress on a shared item — see `season_watch`. */
export interface SeasonWatchEntry {
	seasons: number[];
	at: string;
}

/** A shared item's list-wide watched state — see `shared_watch`. */
export interface SharedWatchEntry {
	watched: boolean;
	at: string;
}

/** A shared item's list-wide season progress — see `shared_seasons`. */
export interface SharedSeasonsEntry {
	seasons: number[];
	at: string;
}

/** A shared item's list-wide place inside a season — see `shared_episode`.
 * `season` and `episode` are both set, or both absent for "no position". */
export interface SharedEpisodeEntry {
	season?: number;
	episode?: number;
	at: string;
}

/**
 * The identity key the whole collections/sync merge system runs on — a
 * title's (media_type, tmdb_id) pair is unique within one queue or shared
 * list, and every merge/lookup keys off it. One definition so a drifted copy
 * (different separator, reversed field order) can't silently stop items from
 * matching during a merge instead of failing loudly.
 */
export function itemKey(item: { tmdb_id: number; media_type: 'movie' | 'tv' }): string {
	return `${item.media_type}:${item.tmdb_id}`;
}

/** List names this item currently belongs to — every deleted:true entry in
 *  queue_tags is a tombstone, not a membership, and must be excluded here.
 *  This is the one place that rule lives; every "is item in list X" check
 *  elsewhere should go through this or hasActiveTag rather than re-deriving
 *  it, so a missed spot can't silently resurrect a removed tag. */
export function activeQueueTags(item: { queue_tags?: WatchlistItem['queue_tags'] }): string[] {
	const tags = item.queue_tags;
	if (!tags) return [];
	return Object.keys(tags).filter((k) => !tags[k].deleted);
}

export function hasActiveTag(
	item: { queue_tags?: WatchlistItem['queue_tags'] },
	tag: string
): boolean {
	return item.queue_tags?.[tag]?.deleted !== true && item.queue_tags?.[tag] !== undefined;
}

/** First active tag, for the few spots that can only show one value — a color
 *  swatch, a share link's single-list attribution. Not meant for anything
 *  that decides membership; use hasActiveTag for that. */
export function representativeTag(item: {
	queue_tags?: WatchlistItem['queue_tags'];
}): string | null {
	return activeQueueTags(item)[0] ?? null;
}

/** Builds a one-key queue_tags map for an add-time write — the common case of
 *  "this item goes straight into list X" (or no list at all). */
export function soloTagMap(
	tag: string | null | undefined,
	at: string
): Record<string, { at: string }> | undefined {
	return tag ? { [tag]: { at } } : undefined;
}

export interface SearchResult {
	id: number;
	media_type: 'movie' | 'tv';
	title: string;
	poster_path: string | null;
	overview: string;
	year: string | null;
	providers: Provider[];
	rentable: boolean;
	runtime_minutes: number | null;
	seasons: SeasonSummary[];
	release: ReleaseInfo | null;
	genres: string[];
	cast: CastMember[];
	director: string | null;
	director_id: number | null;
	creator: string | null;
	imdb_id: string | null;
	backdrop_path: string | null;
}

export interface Suggestion {
	provider_id: number;
	name: string;
	logo_path: string;
	runtime_minutes: number;
	title_count: number;
}

export interface ShareItem {
	tmdb_id: number;
	media_type: 'movie' | 'tv';
	title: string;
	poster_path: string | null;
	providers: Provider[];
	runtime_minutes: number | null;
	seasons: Array<{ season_number: number; runtime_minutes: number }>;
	queue_tag?: string | null;
}

export interface SharePayload {
	v: 1;
	queue_name?: string;
	items: ShareItem[];
}
