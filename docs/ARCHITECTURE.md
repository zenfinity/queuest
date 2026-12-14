# Architecture

How Queuest fits together, and the decisions that are expensive to rediscover by reading code. This is a map and a set of rules, not a tour of every file: the code comments explain _what_ a function does, and this explains _why the system is shaped this way_ and what that rules out.

If you are about to change something that touches sync, sharing, or what the server stores, read sections 2–6 first.

## 1. The shape of it

```
 TMDB ──► /api/* (SvelteKit on Cloudflare) ──► your browser
          holds the TMDB key; proxies          IndexedDB: your queue (the source of truth)
          search/lookups, never stores them    localStorage: preferences ("sq:" keys)
                                                    │
                                    encrypt in the browser with a key only you hold
                                                    ▼
                                 Cloudflare D1: opaque encrypted blobs
                                 + the few plaintext columns in section 3
                                                    │
                                          your other devices / list members
                                          decrypt with their own copy of the key
```

- **The app is local-first.** Your queue lives in the browser's IndexedDB (`streamq` database: `watchlist`, `services` and `meta` stores). Every feature works with sync off. Sync is an opt-in that copies an _encrypted_ snapshot elsewhere.
- **The server is a dumb, honest store.** It authenticates people, enforces who may read or write which blob, and rate-limits. It cannot read a queue or a shared list, and that is a design goal, not a gap.
- **TMDB is only ever called from the server** (`$lib/tmdb.ts`, `$lib/server/*`), because the API key is a Worker secret. Results are hydrated into the item at add time and stored with it.
- **Sessions** are random tokens in Workers KV (`sess:<token>`, 30-day expiry), set as a cookie. A 401 from any account endpoint means the session is gone; the client then shows an "expired" state rather than failing silently (`markSessionExpired` in `sync.ts`).

## 2. The encryption model

There are four kinds of key. Knowing which one protects what is most of the model.

| Key                                  | Made by                         | Held by                                                      | Protects                                                      |
| ------------------------------------ | ------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------- |
| **authKey**                          | passphrase + email, via PBKDF2  | sent to the server to log in; only a hash of it is stored    | proves you know the passphrase. Cannot decrypt anything.      |
| **Personal DEK**                     | random, at signup               | your devices, and wrapped copies on the server (see below)   | your personal sync blob, and your keypair                     |
| **Your keypair** (RSA-OAEP)          | your first device, once         | public key on the server; private key wrapped under your DEK | lets another member hand _you_ a shared list's key            |
| **Collection DEK** (one per shared list) | the person who shares the list | each member, wrapped under their own public key              | the shared list's blob                                        |

How they chain:

1. **Passphrase → two independent things.** `deriveAuthKey` (`auth-crypto.ts`) turns email + passphrase into the login credential; the same passphrase separately wraps the DEK with its own random salt. The two derivations use different salts, so the server holding one reveals nothing about the other. The auth salt is derived from the email, so sign-in needs no "fetch my salt" request, which would be a way to ask whether an email has an account.
2. **A random DEK, wrapped per unlock method.** The data is never encrypted _by the passphrase directly_. It is encrypted by a random DEK, and the DEK is stored wrapped (`wrapped_dek` rows) once per way of unlocking: `passphrase`, `recovery`, and (planned, #105) `passkey`. That indirection is what lets you change the passphrase or recover an account by re-wrapping one small key instead of re-encrypting everything, and it is what makes passkeys addable later without touching existing data.
3. **Recovery.** At signup the client makes a high-entropy recovery code, which wraps the same DEK (`recovery_auth` + `wrapped_dek(method='recovery')`). A lost passphrase _and_ lost recovery code is unrecoverable data loss. There is no reset and no server-side copy; the app advertises that as the feature it is.
4. **Shared lists use a keypair, not the passphrase.** Each member's copy of a list key is wrapped under their _public_ key, so any member can re-key the list for everyone who remains without needing anyone else's private material. Your private key is itself wrapped under your personal DEK, so it follows your account across devices and survives passphrase changes and recovery for free.
5. **Invites carry the key.** An invite link has the collection DEK in the URL _fragment_ (`#…`), which browsers never send to a server. The server stores only a hash of the invite token, and the invite is single-use, expiring and revocable, because holding the link means holding the key.
6. **Removing a member rotates the key.** There is no partial revocation with a symmetric key, so removal means a new collection DEK, the blob re-encrypted under it, and fresh wrapped copies for everyone who remains (`removeMemberAndRotate`). `dek_version` ties each wrapped key and each blob to a generation so a client can tell "encrypted under a generation I don't hold" from "corrupt".

**What this rules out.** Anything that needs the server to look at your titles cannot be built server-side. Concretely: server-run release alerts (#8) and a pre-signup preview of a shared list (#242) were both blocked by this. Features in that space have to run on a device that holds the key.

## 3. What the server can and can't see

Draw this line before designing any feature that adds a column or an endpoint.

**Plaintext on the server** (D1): account email; a hash of the auth key; collection **names** (deliberately, so an invite preview can say what you're being invited to before you hold the key); who is a member of what and their role; invite hashes, expiry and claim/revoke state; each blob's version, key generation, minimum writer format and timestamps; plan/entitlement columns; the `deleted_at` of a deleted list; failure counters (class name and a daily count only, no user or list ids).

**Ciphertext only**: your queue; every item in a shared list; ballots; each member's watched marks, season progress and media-server marks; notes (no screen shows or edits them since 1.74.0, #366, but the field is still carried through sync, backup and shared lists); list membership of titles; the activity logs (your own, and each shared list's: who did what, and the titles' names). The server stores `blob` as an opaque string and checks only its size.

**Consequence for writes.** Because the server cannot read a blob, it cannot tell a removal from an edit. Rules like "only the owner may remove a title" are enforced by what the UI offers, not by the server. (A member who wants a title gone asks the owner instead, §5, and nothing about the request is visible to the server either.) If you need a server-enforced rule, it has to be expressed in terms of plaintext columns (membership, role, version, format), the way the format guard in section 6 is.

## 4. Identity: three different keys for "the same title"

- **`WatchlistItem.id`** is a local IndexedDB autoincrement. It means nothing on another device or in a shared list.
- **`itemKey(item)`** is `media_type:tmdb_id`. This is the real identity of a title everywhere things are merged or looked up. There is **one row per title** in your queue (#274); membership of lists is a field on the row (`queue_tags`), not a copy of the row.
- **A shared list's `CollectionItem`** has no `id` at all; it is identified by `itemKey`.

That mismatch is the root of several past bugs and of `sharedViewId()` / `sharedAsQueueItem()` in `shared-view.ts`: views that key by numeric `id` (the queue's grid and list, drag-and-drop, the detail panel) are given shared items through that one adapter, which assigns each a stable negative id, puts the list's own watched state, seasons and place where a queue row keeps its own, and maps back. It is also why a copy of a component for shared items (#243, #334) drifts: two identity schemes can't share markup unless something bridges them.

**Deletion is a tombstone.** Removing a title sets `deleted_at` rather than deleting the row, so a deletion survives sync instead of being undone by a device that still has the title. Tombstones are garbage-collected after 90 days; a device offline longer than that can resurrect a deletion. This is a deliberate trade.

## 5. Two merge engines, and why they differ

Both turn "two copies that changed independently" into one. They differ because the failure they must avoid differs.

**Personal sync (`sync.ts`)** merges one person's devices. Whichever side has the newer `updated_at` wins every field, with three exceptions: `queue_tags` is a per-key last-writer-wins set (a list membership has to be removable, which a union can't express), and the watched facts each carry a stamp of their own. `watched_state_at` records when the watched state last changed _in either direction_ (`watched_at` goes null on an unwatch, so it can't say), and when both copies have one, the newer stamp's state wins whatever the rows' `updated_at` say. `watched_seasons_at` does the same for the season list; with a stamp on both sides the newer list wins whole, so a cleared season stays cleared, and otherwise the seasons union, as they always did. A stamp is absent on rows from before it existed and on any row an older build re-saved (it drops fields it doesn't know), and absent always means "older than any stamp", so that failure degrades to the old behaviour rather than corrupting anything. The place inside a season (#134) is a third such fact: `current_episode_at` (below), compared the same way, so a step on one device isn't lost to a later edit of the row on another. The stamps are written only by `setWatched`, `updateShowProgress` and `setEpisodeProgress` in `db.ts`. Pushes use an optimistic version (`PUT ?version=N`); a 409 means another device wrote first, so re-pull, re-merge, retry.

**Shared lists (`collection-sync.ts`)** merge several _people_, and whole-item last-writer-wins would be wrong: if Alice marks a title watched while Bob edits its note, one of them would silently lose their change. So fields are merged **per field**, each with the rule its meaning needs. A fact that belongs to one person (their ballot, their "on my media server" mark) is stored **per account** and merged **per account**, so writing yours can never touch anyone else's. A fact that belongs to the _list_ (is this title watched, which seasons) is one value with its own stamp:

| Field                          | Shape                          | Merge                                                  |
| ------------------------------ | ------------------------------ | ------------------------------------------------------ |
| `shared_watch` (#342)          | `{ watched, at }`              | newer `at` wins, whole; on a tie, unwatched wins       |
| `shared_seasons` (#342)        | `{ seasons, at }`              | newer `at` wins, whole; on a tie, the shorter list     |
| `shared_episode` (#134)        | `{ season?, episode?, at }`    | newer `at` wins, whole; on a tie, no place, then the earlier one |
| `in_library`                   | `{ accountId: isoTimestamp }`  | union of accounts; newer timestamp wins per account    |
| `removal_requests` (#376)      | `{ accountId: { state, at } }` | per account, newer `at` wins whole; on a tie, `withdrawn`, then `asked`, then `kept` |
| `watch`, `season_watch` (legacy, before #342) | per-account maps | merged as they always were, and read only until `shared_watch` / `shared_seasons` exist |
| ballots (a sibling of `items`) | `{ accountId: { items, updatedAt } }` | newer ballot wins per account, whole             |
| `activity` (a sibling of `items`, #344) | append-only entries, each with a unique id | union by id, then trim: see below         |
| everything else                | plain fields                   | newer `updated_at` wins                                |
| `added_by_account_id`          | attribution                    | kept from whichever side already has it                |

A bare timestamp can't represent "I cleared this", and a bare array has no ordering signal; that is why `shared_watch`, `shared_seasons` and ballots carry their own stamp. If you add a per-person field, follow the per-account pattern. If you add a list-wide one, give it a stamp and settle ties the same way on every client (never "keep mine", which leaves two clients disagreeing until the next write). Do not add a group-wide array that members write to without one.

**Watched is one state per list (#342).** Every member sees the same watched state and the same seasons for a title; there is no "watched by". Read it only through `effectiveSharedWatch` / `effectiveSharedSeasons`, never the maps directly. Until a list has a `shared_watch`, that is derived from the legacy `watch` map (watched if any member has a mark, stamped with the newest) and from every member's `season_watch` entry (their seasons together, stamped with the newest `at`). Nothing is rewritten until someone acts, so there is no migration to run and no data lost; once the new field exists the legacy maps are ignored but left in the blob. A person's own action is stamped _after_ the state it was made on top of (`stampAfter`), so a device with a fast clock can't make everyone else's taps do nothing.

**Activity log (#344).** A log of what happened (added, removed, watched, seasons, and who did it) is the one group-wide field that every member writes to, which the paragraph above warns against; the safe form of it is an **append-only set keyed by id**, so there is nothing to resolve. Two copies merge by union on `id` (`mergeActivity`, `activity.ts`) and are then **trimmed**: only entries from the last 90 days, newest 500. The trim is a pure function of the union (ties ordered by id), so every client holding the same entries keeps the same ones, and an entry one client trimmed can't be revived by another that still has it. Ids are deterministic (`activityId`: the time plus a hash of what was done), so recording the same action twice is one entry.

- **Shared lists record by difference.** Item writes go through `syncCollectionItems`; pass it `record: { actor }` and it works out the entries from what the mutation changed (`diffItemsToActivity`: a title that appeared, one that went, a different list-wide watched state or seasons), rather than every caller describing what it did. So a new way of changing a list is logged from the day it exists and the log can't disagree with what was written. Entries are kept across a 409 retry (the carried-forward base already holds the change, so only the attempt that first made it can describe it), and a write that passes no `record` (seeding a list from a queue, an "on my server" mark, a note) records nothing. More than 10 additions in one write are one `imported` entry, so one import can't push everything else out of the 500.
- **Your own log** (`activity-log.ts`) is for what happens to _your_ queue and lists: it is recorded by the actions that do it (`queue-actions`, `add-actions`, the Lists page) once the change has gone through, kept in the IndexedDB `meta` store, and synced as a top-level `activity` key in the personal snapshot, beside `mediaServer`. Every device holds the whole log and unions what it pulls into it, so an older build that re-pushes the snapshot without the key only removes it from the server until the next device that has it pushes again; it needs no format guard. List-level events (you shared, renamed, deleted, joined or left a list) are in your own log and not the list's, so they survive losing access to the list. It is not part of an export, and "Delete everything" clears it.
- **Size.** An entry is about 200 bytes; a full 500-entry log is about 105 KB raw and 11 KB gzipped, about 0.5% of the 2 MB blob limit.
- **The entry carries `from` and `to`** (the state a title was in, and was put in), and a removal keeps what the title was like, which is what Undo (#345) reverses. Changing the shape of an entry is a format bump for shared lists (§6).

**Undo (#345).** An undo is a **new action, never a rewind**: it makes the change now, through the same functions and the same sync and merge paths a person's own action uses, is stamped now, and is logged as an entry of its own with `undoes: <id of the entry it reversed>`. It reads as the opposite change (an undone removal is an `added`), so nothing else about the entry is special; `describeUndo` in `activity-view.ts` writes "undid …". Nothing in the log is edited or deleted, so the append-only merge above is untouched. Undoing an undo is the redo.

- **Whether to offer it is pure** (`undoStatus`, `activity-undo.ts`): `none` (an import, or creating, deleting, sharing, joining or leaving a list), `undone` (an entry `undoes` it), `blocked` with a reason, or `ready`. It is `ready` only when the title is still as the entry left it (the watched flag or seasons equal `to`, the title is still there or still removed) **and** nothing has happened to it since that still stands. A later entry on the same title counts unless it was itself taken back (an entry with an undo, or an undo of something later still), which is what lets you undo the last thing, then the one before it. A newer change is never overwritten: the entry says why not instead ("Changed since", "Removed since", "Added again since").
- **It checks twice.** The screen's check is a snapshot. The write checks again: for your own queue, against the rows as they are then; for a shared list, **inside the push, on the list as merged with whatever landed meanwhile** (`UndoBlocked` is thrown from the mutation before anything is written, and the 409 retry re-runs it). A refused undo writes nothing.
- **How each is reversed.** Your queue: a mark or seasons are set back with `setWatched` / `updateShowProgress` (then mirrored to shared lists as any change is, §7); an add is a soft delete; a removal is `restoreItem`, which clears the tombstone and **keeps the row exactly as it was** (notes, lists, place, progress), stamped now so it beats the removed copy in sync; list membership is `addQueueTag` / `removeQueueTag` (a tag's rank survives a removal); a list rename is `renameCollectionTag` + its color. Shared list: watched and seasons are written with a stamp after the one they replace; an add is removed (owner only, as removing is in the UI); a removal is put back, which needs the title again, since a shared removal is a hard removal and leaves nothing behind. The entry only has which title it was, so the title is fetched by id (`GET /api/title`, hydrated like a search result) and given back the watched state and seasons the entry kept. Notes and ballots on a shared title are not restored.
- **A rename is found by name.** The entry has names, not ids, and a promoted list shares its name with the personal list it came from, so a rename is undone only when exactly one list (a personal one, or a shared one you own) has the name it was given.
- **Who may.** Any member can undo any entry on a shared list, within what the UI lets them do by hand. It is logged under the person who undid it.
- **Format 5** is the `undoes` field (§6), since an older build would strip it from a shared list's log.

**Removal requests (#376).** Only the owner removes a title from a shared list. A member asks: the same ✕ Remove in the detail panel (not on the card, which stays the owner's) confirms with "Hide this for you and ask {owner} to remove it for everyone?", which writes **their own entry** in the title's `removal_requests`, and nothing is removed for anyone. That one entry does both jobs: while it is `asked` or `kept` the title is hidden for that member (on every device, since it is in the list's blob), and while it is `asked` it is on the owner's list of requests.

- **States.** `asked` (waiting on the owner), `kept` (the owner left the title, and it stays hidden for the member until they bring it back) and `withdrawn` (they brought it back). `withdrawn` is stored, not deleted, so a stale copy still saying `asked` loses the merge. Removing the title removes its requests with it, since they live on the item.
- **Who writes what.** A member writes only their own entry (`asked`, `withdrawn`). The owner's "Keep it" writes the *requester's* entry to `kept`, stamped after the request it answers (`stampAfter`), which is the one write to someone else's entry; it is safe because the entry is merged whole by its own stamp, like a ballot. "Remove it" is the ordinary owner removal.
- **Applied after the merge, checked then** (`canMoveRequest`, `removal-requests.ts`): a Keep for a request that was withdrawn meanwhile does nothing, and a retry after a version conflict doesn't stamp the entry twice.
- **Hidden is a cause in the hidden-titles note**, attributed first ("1 you asked to remove"); a tap shows them on that list only, marked, with Bring back in the panel. The owner sees a "Removal requests" strip, a marker on the title and a count in the list's header (the Lists page totals them for every list it loads, so it can say so before the list is opened).
- **Not told, only shown.** The owner learns of a request when they open the app. Telling them while they are away needs a plaintext signal the server doesn't have (#377 email, #378 web push, both related to #8).
- **Format 7** (§6): an older build would strip the field on its next write and drop everyone's requests.

The shared engine keeps **no local cache**: every change pulls the latest blob, merges, applies the change on top of the merged result, and pushes, retrying on a version conflict. Applying the change _after_ merging, on every attempt, is what makes a retry safe, which means the function you pass in must be idempotent.

## 6. Shared blob format and rolling upgrades

Older app builds stay in use after a deploy (an open tab, a home-screen app that hasn't reloaded). When a build re-reads a shared list it passes every item through `parseBackupItemPublic`, an allowlist that drops fields it doesn't know, and then it pushes the whole list back. So **an older build can silently delete a field a newer build added**, for everyone.

The guard is server-enforced, because a client-side check can't protect builds that already exist:

- Every blob write sends `X-Collection-Format: <n>` (`COLLECTION_FORMAT` in `collection-sync.ts`; a missing header counts as 1).
- The server keeps `collection_blobs.min_format`. A write below it gets **426** and nothing is stored; a write at or above it succeeds and raises the minimum in the same statement. Reads are never affected.
- 426, not 409: today's builds retry a 409 until they give up, but stop at any other status with the write refused and nothing lost.

**Rule: bump `COLLECTION_FORMAT` only for a change an older build would strip** (a new field on shared items), not for every release, since each bump makes older members reload before they can edit again. A new shared field therefore needs: an entry in the `parseBackupItem` allowlist (validated like any untrusted input), a merge rule in `mergeCollectionItem`, and a format bump in the same release. (Format 3 is `shared_watch` / `shared_seasons`, #342; format 4 is the list's `activity` log, #344; format 5 is `undoes` on an activity entry, #345; format 6 is `shared_episode`, #134; format 7 is `removal_requests`, #376.) After the first format-3 write, a member still on an older build can read the list but not edit it, and sees the old per-member marks, which stop moving, until they reload.

**Deploy order for a database change** (e.g. migration `0007_collection_min_format.sql`): apply the migration to production _before_ the code that uses it deploys. Migrations are additive and defaulted so the old code keeps working against the new schema. See `CLAUDE.md`: production migrations are run by a person, not by an agent.

## 7. Keeping a title's state in step

A title's watched state, season progress and place inside a season can live in several places: your queue row, and each shared list that has it. The rule (#274, #337, #329, #342) is **watched anywhere means watched everywhere**: of all the places that hold a title, the one whose state was set **most recently** wins, and the others are brought into line with it (`watched-mirror.ts`).

- **Everything has a stamp.** A shared list's state carries `at`. A queue row carries `watched_state_at` (when the watched state last changed, _either way_, since `watched_at` goes null on an unwatch and `updated_at` moves on every edit) and `watched_seasons_at`, and `current_episode_at` for the place inside a season. Only `setWatched`, `updateShowProgress` and `setEpisodeProgress` in `db.ts` write them, and they stamp it. A missing stamp is "unknown" and always loses.
- **A stamp travels with its value.** A place that adopts a state takes the winner's stamp instead of minting its own, so copying a state never makes the copy "newer" and nothing ping-pongs. Only a _different value_ is ever written: equal values with different stamps are left alone, so a settled title costs no writes and raises no "new activity" dots.
- **An explicit action** (tapping Watched, toggling a season) updates your queue row first, locally and instantly, then the list you did it on, then every other shared list with the title, each stamped after what it held. Local first means closing the page mid-write can't undo what you just did: the queue's newer stamp pushes it on the next load.
- **Reconcile.** Mirror writes are network calls and can fail or be offline, and other members' changes arrive on the lists, so whenever shared lists load, `reconcileWatched` plans every title across the queue and all the loaded lists (`planWatchedSync`, pure and unit-tested) and applies it: a change someone else made reaches your queue, and a change of yours that never reached a list is pushed. Ties go to unwatched (and the shorter season list), the same as the merge, so an unwatch sticks.
- **The first run after #342.** Lists still holding only legacy marks are read as derived state (above). Watched needs no special case: a derived watched list beats a queue row with no stamp, and a watched queue row beats a list with no marks. Season lists have no such natural winner, so when _nothing_ anywhere has a seasons stamp yet, they are unioned once, so no one's progress is lost, and written with `materialize`, which only lands while the list still has no seasons of its own. A stamped state always beats an unstamped one.
- **A consequence worth knowing:** because your queue is one of the places a title lives, a change on list A reaches list B through any member who is on both. That is the "newest wins" rule working as written, not a leak to close.
- A title that is only on shared lists is kept in step between those lists, and nowhere else. When a shared title enters your queue (copy, or keeping a deleted list), the new row starts from the list's state, with its stamps.

### Caught up (#347)

A series that is still returning is not "watched", it is waiting. **Caught up** is a third state a title can be in (`caught-up.ts`): a `Returning Series` whose every _aired_ season is ticked. **Nothing is stored for it.** It is derived from the title's release info, its seasons and its watched seasons, so there is no field to sync, no format bump and nothing to migrate, and it works the same on a queue row and on a shared item (which reads its list-wide `shared_watch` / `shared_seasons`).

- **Aired** means a season with episodes, short of the season that is next to air (`release.next_season`); that season counts too once its date has passed, so a stale copy of the release info stops being caught up instead of hiding a season that has since aired. Specials (season 0) are dropped when seasons are fetched.
- **One state at a time.** A title is `watched`, `caught-up` or `none`, and caught up wins when both hold, so it never counts twice in a filter or a hidden-titles count. Movies and ended series are only ever watched or none.
- **✓ Watched on a returning series** ticks its aired seasons instead of setting `watched_at` (`watchedChange`), so it keeps its place and reappears on its own when a season airs; the undo unticks them. A series with no season data falls back to the plain watched flag. Anything that writes watched state from a button goes through `toggledChange` / `watchedChange`, then `setWatched` / `updateShowProgress` (queue) or `setCollectionWatchState` (shared list), which writes only what differs.
- **Filtering** is one function, `hiddenByState`, used by the queue, personal lists and shared lists, so the three can't disagree; `queueControls.watched` and `queueControls.caughtUp` (each `hide` / `include` / `only`) are session settings, not synced or saved. If either is on `only`, the view narrows to the states whose control is `only` and everything else is hidden, counted under the `only` control. The hidden-titles counts (#346) attribute a title to exactly one cause.
- **Freshness.** Caught up is only as current as the release info behind it. The queue quietly re-fetches it for the caught-up titles when it opens, at most every 12 hours (`release-refresh.ts`, `sq:release-checked`, device-local), and Settings' Refresh does the same for everything; a caught-up series that has since ended with every season ticked is marked watched at that point. A shared list's copy is not refreshed (only the date rule above keeps it honest), so a season announced and aired since the title was added shows up there once its stored date passes, or once a member re-adds it.

### Episode progress (#134)

Your place inside a season ("S3 E4 of 10") is one pair: the season you're partway through, and how many of its episodes you've watched. On your queue row it is `current_season` / `current_episode`, with `current_episode_at`; on a shared list it is the **list-wide** `shared_episode` (`{ season?, episode?, at }`), the same for every member, like the watched state and seasons (#342), and it is mirrored between the two as they are (§7).

- **Read it only through `episodeProgress` (`progress.ts`).** The stored pair is only _usable_ while the season exists, isn't already ticked, and `1 <= episode < episode_count`; anything else reads as no progress. That is what makes a stale value harmless: a season ticked on another device, from a shared list, or a season list that has since changed can't leave a ghost position behind. (Marking a whole title watched doesn't clear it: the title leaves the queue's totals, and an unwatch brings you back to where you were.) A shared item is read through `sharedEpisodeView`, which gives the list's place in the queue row's own `current_season` / `current_episode` shape, so the same code (the chip, the stepper, `remainingRuntime`) serves both.
- **It needs its own stamp, and "none" is a value.** Stepping back to no place, or finishing a season, has to win a merge against a stale copy that still has a place, so a cleared place keeps its stamp (`{ at }` with no `season` / `episode`; on the queue row, `current_episode_at` with the pair removed). Newest stamp wins whole; on a tie, no place wins, then the earlier place, so every client picks the same. It can't ride the seasons stamp: a step taken on a device that hasn't yet seen another's season tick would then un-tick it.
- **Ticking a season clears the place that sat in it,** in the same write and stamped after the place it clears: `updateShowProgress` on the queue, `clearTickedEpisode` on a shared list (`setCollectionSeasons`, `setCollectionWatchState`, and the mirror's season writes). Without it a stale place would come back whenever the season was unticked.
- **Sharing a row** turns its pair into `shared_episode` (`toCollectionItem`, stamped with `current_episode_at`) and strips the pair, so a shared item doesn't carry a queue row's own copy (a pair left on one by an earlier build is never read); copying a shared title into your queue does the reverse (`queueEpisodeFromShared`), with the list's stamp. Format 6 (§6) is this field, since an older build would strip it.
- **Sync on the queue:** `mergeEpisode` (`sync.ts`) takes the newer stamp's pair when both copies have one, and otherwise the winning row's, like the watched state. A row from before the stamp, or one an older build re-saved, has none, which loses, and a pair with no stamp is dated by its row's `updated_at` when the mirror compares it.
- **Finishing a season is a tick, not an episode write.** `stepEpisode` (pure) turns a tap on + or − into `progress`, `clear` or `complete`; `complete` goes through `toggleSeasonProgress` (queue) or the shared list's `toggleSeason`, so it is logged and mirrored like any tick. Taps are applied one at a time, each from the row or list as stored by then rather than the caller's copy, so two quick taps are two episodes, not one.
- **Runtime:** `remainingRuntime` prorates the in-progress season (its runtime over its episode count, times the episodes left), which is the one place the Gantt, the budget and the per-service totals read from.
- **Not covered:** the activity log (a place isn't an entry, so it raises no "new activity" dot, and undoing a season tick doesn't bring back the place it cleared), and one place per title, so stepping a different season moves it there.

Your own account id (needed to key per-account entries such as your ranked picks, and to color your drag handles) is not known to the client at sign-in; `ensureAccountId()` asks `GET /api/auth/me` once and keeps it per account.

## 8. Storage partition: synced vs local `sq:` keys

Every `sq:` localStorage key belongs to exactly one of two sets in `app-state.ts`:

- **`SYNCED_KEYS`**: describes _you_ (theme, budget, sort/view, queue name and list colors, feature-discovery state). Travels with sync and export.
- **`LOCAL_KEYS`**: describes _this device_ (onboarding seen, per-device dismissals, shared-list color swatches). Never syncs.

The test is simple: _if you signed in on a new phone, would you expect it to carry over?_ Yes means synced. A test greps the source tree for `sq:` string literals and fails if one is in neither set (or both), so a new key can't be added without deciding. Device-level bookkeeping that isn't a preference (the sync email, your account id, the backfill flags) lives in the IndexedDB `meta` store instead.

## 9. Server-side notes

- **Rate limiting is in-memory per Worker isolate** (`$lib/server/rate-limit.ts`), so limits are approximate. It writes nothing to KV, which keeps it off the free tier's write quota. A Cloudflare WAF rule on `/api/*` is the hard backstop.
- **KV is used only for** sessions, read-only share links, and a rare failure counter. Avoid putting anything on a hot path there.
- **Failure counters (#254)** are content-free by design: a class name and a daily count, so the few silent crypto/sync failures leave a trace without collecting anything about anyone. Add a class in both `report-failure.ts` and the server's allowlist.
- **Collection deletion is staged** (the server can't turn a list into a member's personal list; only a member's device can, by reading it once). The owner's delete sets `deleted_at`; each member's app keeps the titles as a plain list and then leaves; the last one out purges it.

## 10. Testing and running it

- `npm test` runs the unit suite (logic modules and server routes). `npm run check` and `npm run lint` are type-check and lint/format.
- `npm run test:e2e` runs Playwright against a built app and **local** D1 (`npm run db:migrate:local` first). The suite is small on purpose: it covers flows a unit test structurally can't see, such as two real people on one shared list, a queue ⇄ shared-list round trip, and what is actually on screen. It runs as its own workflow (`e2e.yml`) on every pull request and push to `main`, and on demand from the Actions tab. Whether it blocks a merge is the `main merge` ruleset's required checks (the job name, `e2e`), not the workflow; don't give the workflow `paths:` filters, since a required check that is skipped never reports.
- Production (D1, KV, deploys) is touched by a person, not an agent. See `CLAUDE.md`.

## 11. Checklist for common changes

- **New field on shared items** → parse allowlist + merge rule + bump `COLLECTION_FORMAT` + a stamp of its own (a per-account map if it's one person's fact, one value with `at` and a deterministic tie-break if it's the list's) + a reader that derives it from the old fields until it exists.
- **A new kind of event in the activity log, or a new field on an entry** → add it to the `ActivityKind` / parse allowlist in `activity.ts` and the sentence in `activity-view.ts`. An entry in a shared list's log is an allowlisted field, so a change to the shape is a `COLLECTION_FORMAT` bump. A new way of changing a shared list needs nothing: pass `record` to `syncCollectionItems` and the diff logs it. If the new kind of entry can be reversed, add it to `UNDOABLE` and `undoStatus` (`activity-undo.ts`) and a case to `undoPersonalEntry` / `undoSharedEntry` (`undo-actions.ts`), with a test for the conflict case; if not, leave it out and it shows no button.
- **Anything that reads a show's progress or time left** → go through `episodeProgress` / `remainingRuntime` rather than `watched_seasons` alone, so the position is counted and a stale one is ignored. A shared item gets the list's place through `sharedEpisodeView`, never its own `current_season` / `current_episode`.
- **A change to watched state, seasons or the place inside a season** → it must go through `setWatched` / `updateShowProgress` / `setEpisodeProgress` (so it is stamped) and, from a shared list, through `mirrorWatchedEverywhere`; the rule lives in `planWatchedSync`. A new kind of fact to keep in step needs a leg in the planner, a stamp on the queue row, and the same on the list.
- **Anything that hides or shows titles by watch state** → go through `hiddenByState` (and extend `HiddenCounts`) so the queue, lists and shared lists agree, and add the cause to the hidden-titles note.
- **New `sq:` key** → decide synced vs local, add it to exactly one set.
- **New column or table** → additive and defaulted, migration applied before deploy, and ask what plaintext it puts on the server.
- **New feature that "needs the server to look at items"** → it can't; run it on a device that holds the key, or rethink it.
- **A field the cards, the runtime sums or the detail panel read from a shared item** → add it to `sharedAsQueueItem` (`shared-view.ts`), the one adapter. Don't spread it inline at a call site: there used to be five of those, and a new field had to be remembered in all of them.
- **A change to the detail panel** → it is one `DetailPanel`, fed by `QueueDetail` (the queue page and a personal list on the Lists page) or by `SharedListSection` (a shared list). A footer button goes in `DetailWatchedButton` / `DetailRemoveButton`, not drawn again per surface. Remove looks the same everywhere and takes the title off only the surface it is on (a list is a subset of the queue, so leaving one never touches it); a shared list alone asks first, since it removes the title for every member. `e2e/detail-panel-parity.spec.ts` pins what each surface offers: extend it when a section is added.
- **A component for shared items that looks like a queue component** → don't fork it; adapt the item and pass the differences in through slots (see `QueueGridView`'s optional props).
