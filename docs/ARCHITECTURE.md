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

**Ciphertext only**: your queue; every item in a shared list; ballots; each member's watched marks, season progress and media-server marks; notes; list membership of titles. The server stores `blob` as an opaque string and checks only its size.

**Consequence for writes.** Because the server cannot read a blob, it cannot tell a removal from an edit. Rules like "only the owner may remove a title" are enforced by what the UI offers, not by the server. If you need a server-enforced rule, it has to be expressed in terms of plaintext columns (membership, role, version, format), the way the format guard in section 6 is.

## 4. Identity: three different keys for "the same title"

- **`WatchlistItem.id`** is a local IndexedDB autoincrement. It means nothing on another device or in a shared list.
- **`itemKey(item)`** is `media_type:tmdb_id`. This is the real identity of a title everywhere things are merged or looked up. There is **one row per title** in your queue (#274); membership of lists is a field on the row (`queue_tags`), not a copy of the row.
- **A shared list's `CollectionItem`** has no `id` at all; it is identified by `itemKey`.

That mismatch is the root of several past bugs and of `syntheticId()` in `SharedListSection`: views that key by numeric `id` (the queue's grid and list, drag-and-drop, the detail panel) are given shared items through an adapter that assigns each a stable negative id and maps back. It is also why a copy of a component for shared items (#243, #334) drifts: two identity schemes can't share markup unless something bridges them.

**Deletion is a tombstone.** Removing a title sets `deleted_at` rather than deleting the row, so a deletion survives sync instead of being undone by a device that still has the title. Tombstones are garbage-collected after 90 days; a device offline longer than that can resurrect a deletion. This is a deliberate trade.

## 5. Two merge engines, and why they differ

Both turn "two copies that changed independently" into one. They differ because the failure they must avoid differs.

**Personal sync (`sync.ts`)** merges one person's devices. Whichever side has the newer `updated_at` wins every field, with three exceptions: `queue_tags` is a per-key last-writer-wins set (a list membership has to be removable, which a union can't express), and the two watched facts each carry a stamp of their own. `watched_state_at` records when the watched state last changed _in either direction_ (`watched_at` goes null on an unwatch, so it can't say), and when both copies have one, the newer stamp's state wins whatever the rows' `updated_at` say. `watched_seasons_at` does the same for the season list; with a stamp on both sides the newer list wins whole, so a cleared season stays cleared, and otherwise the seasons union, as they always did. A stamp is absent on rows from before it existed and on any row an older build re-saved (it drops fields it doesn't know), and absent always means "older than any stamp", so that failure degrades to the old behaviour rather than corrupting anything. The stamps are written only by `setWatched` and `updateShowProgress` in `db.ts`. Pushes use an optimistic version (`PUT ?version=N`); a 409 means another device wrote first, so re-pull, re-merge, retry.

**Shared lists (`collection-sync.ts`)** merge several _people_, and whole-item last-writer-wins would be wrong: if Alice marks a title watched while Bob edits its note, one of them would silently lose their change. So fields that belong to one person are stored **per account** and merged **per account**, so writing yours can never touch anyone else's:

| Field                          | Shape                          | Merge                                                  |
| ------------------------------ | ------------------------------ | ------------------------------------------------------ |
| `watch`, `in_library`          | `{ accountId: isoTimestamp }`  | union of accounts; newer timestamp wins per account    |
| `season_watch`                 | `{ accountId: { seasons, at } }` | newer entry wins per account, whole (so clearing sticks) |
| ballots (a sibling of `items`) | `{ accountId: { items, updatedAt } }` | newer ballot wins per account, whole             |
| everything else                | plain fields                   | newer `updated_at` wins                                |
| `added_by_account_id`          | attribution                    | kept from whichever side already has it                |

A bare timestamp can't represent "I cleared this", and a bare array has no ordering signal; that is why `season_watch` and ballots carry their own stamp. If you add a per-person field, follow that pattern. Do not add a group-wide array that members write to.

The shared engine keeps **no local cache**: every change pulls the latest blob, merges, applies the change on top of the merged result, and pushes, retrying on a version conflict. Applying the change _after_ merging, on every attempt, is what makes a retry safe, which means the function you pass in must be idempotent.

## 6. Shared blob format and rolling upgrades

Older app builds stay in use after a deploy (an open tab, a home-screen app that hasn't reloaded). When a build re-reads a shared list it passes every item through `parseBackupItemPublic`, an allowlist that drops fields it doesn't know, and then it pushes the whole list back. So **an older build can silently delete a field a newer build added**, for everyone.

The guard is server-enforced, because a client-side check can't protect builds that already exist:

- Every blob write sends `X-Collection-Format: <n>` (`COLLECTION_FORMAT` in `collection-sync.ts`; a missing header counts as 1).
- The server keeps `collection_blobs.min_format`. A write below it gets **426** and nothing is stored; a write at or above it succeeds and raises the minimum in the same statement. Reads are never affected.
- 426, not 409: today's builds retry a 409 until they give up, but stop at any other status with the write refused and nothing lost.

**Rule: bump `COLLECTION_FORMAT` only for a change an older build would strip** (a new field on shared items), not for every release, since each bump makes older members reload before they can edit again. A new shared field therefore needs: an entry in the `parseBackupItem` allowlist (validated like any untrusted input), a merge rule in `mergeCollectionItem`, and a format bump in the same release.

**Deploy order for a database change** (e.g. migration `0007_collection_min_format.sql`): apply the migration to production _before_ the code that uses it deploys. Migrations are additive and defaulted so the old code keeps working against the new schema. See `CLAUDE.md`: production migrations are run by a person, not by an agent.

## 7. Keeping your own marks in step

Your watched status and season progress exist in up to three places: your queue row, and your entry on each shared list that has the title. The rule (#274, #337, #329) is **watched anywhere means watched everywhere**, across _your own_ memberships of a title, while other members' entries stay theirs.

- **When the title is in your queue, the queue is the source of truth.** Changing it anywhere (queue, personal list, or a shared list) updates the queue row first, locally and instantly, and then your entry on every shared list that has the title (`watched-mirror.ts`). Local first means closing the page mid-write can't undo what you just did.
- **Mirror writes are network calls and can fail or be offline**, so whenever shared lists load, a reconcile pass pushes your entry wherever it disagrees with the queue. The queue wins, or an Unwatch would never stick.
- **One-time backfill.** The first reconcile on a device is "watched wins" in both directions, so a mark made in only one place before this existed isn't lost. A title you act on while that is still pending is planned as an ordinary mirror, so an explicit action beats the backfill.
- A title that is only on shared lists keeps its marks only there. When a shared title enters your queue, the new row starts from your own entry, never anyone else's.

Your own account id (needed to key those entries, and to color your drag handles) is not known to the client at sign-in; `ensureAccountId()` asks `GET /api/auth/me` once and keeps it per account.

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
- `npm run test:e2e` runs Playwright against a built app and **local** D1 (`npm run db:migrate:local` first). The suite is small on purpose: it covers flows a unit test structurally can't see, such as two real people on one shared list, a queue ⇄ shared-list round trip, and what is actually on screen. It runs from a manual workflow, not as a required check.
- Production (D1, KV, deploys) is touched by a person, not an agent. See `CLAUDE.md`.

## 11. Checklist for common changes

- **New field on shared items** → parse allowlist + merge rule + bump `COLLECTION_FORMAT` + (if it's per person) a per-account map with its own stamp.
- **New `sq:` key** → decide synced vs local, add it to exactly one set.
- **New column or table** → additive and defaulted, migration applied before deploy, and ask what plaintext it puts on the server.
- **New feature that "needs the server to look at items"** → it can't; run it on a device that holds the key, or rethink it.
- **A component for shared items that looks like a queue component** → don't fork it; adapt the item and pass the differences in through slots (see `QueueGridView`'s optional props).
