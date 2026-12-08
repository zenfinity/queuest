import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { WatchlistItem } from './types';
import { APP_STATE_VERSION, type BackupItem } from './app-state';
import * as db from './db';
import { episodeProgress, remainingRuntime } from './progress';
import { generateShareKey, encryptBytesWithDek, importDek } from './crypto';
import { gzip } from './gzip';
import {
	mergeItems,
	enableSyncWithDek,
	isSyncEnabled,
	disableSync,
	syncNow,
	getSyncStatus,
	markSessionExpired,
	ensureAccountId,
	restoreSyncState,
	SESSION_EXPIRED_MESSAGE
} from './sync';

const reportFailure = vi.fn();
vi.mock('./report-failure', () => ({
	reportFailure: (...args: unknown[]) => reportFailure(...args)
}));

// db.ts caches a single open IDBDatabase connection for the module's
// lifetime — clear both stores through the module's own functions between
// tests rather than deleting/recreating the database (see db.test.ts).
beforeEach(async () => {
	await db.replaceAll([]);
	await db.setServices([]);
	await disableSync();
	reportFailure.mockReset();
});

function makeItem(overrides: Partial<WatchlistItem> = {}): WatchlistItem {
	return {
		id: 1,
		tmdb_id: 100,
		media_type: 'movie',
		title: 'Local Title',
		poster_path: null,
		overview: null,
		providers: [],
		runtime_minutes: 120,
		seasons: [],
		watched_seasons: [],
		added_at: '2024-01-01T00:00:00.000Z',
		watched_at: null,
		updated_at: '2024-01-01T00:00:00.000Z',
		...overrides
	};
}

function makeBackupItem(overrides: Partial<BackupItem> = {}): BackupItem {
	const { id: _id, ...rest } = makeItem(overrides);
	return rest;
}

describe('mergeItems', () => {
	it('remote wins the field bundle when it is newer, but keeps the local id', () => {
		const local = makeItem({ id: 5, title: 'Old Title', updated_at: '2024-01-01T00:00:00.000Z' });
		const remote = makeBackupItem({ title: 'New Title', updated_at: '2024-06-01T00:00:00.000Z' });

		const [merged] = mergeItems([local], [remote]);

		expect(merged.title).toBe('New Title');
		expect(merged.id).toBe(5);
	});

	it('local wins the field bundle when it is newer', () => {
		const local = makeItem({ id: 5, title: 'Newer Local', updated_at: '2024-06-01T00:00:00.000Z' });
		const remote = makeBackupItem({
			title: 'Stale Remote',
			updated_at: '2024-01-01T00:00:00.000Z'
		});

		const [merged] = mergeItems([local], [remote]);

		expect(merged.title).toBe('Newer Local');
		expect(merged.id).toBe(5);
	});

	it('unions watched_seasons regardless of which side wins the rest of the fields', () => {
		const local = makeItem({
			id: 5,
			watched_seasons: [1, 2],
			updated_at: '2024-01-01T00:00:00.000Z'
		});
		const remote = makeBackupItem({
			watched_seasons: [2, 3],
			updated_at: '2024-06-01T00:00:00.000Z' // remote wins the bundle
		});

		const [merged] = mergeItems([local], [remote]);

		expect(merged.watched_seasons).toEqual([1, 2, 3]);
	});

	it('keeps the earlier added_at regardless of which side wins', () => {
		const local = makeItem({
			id: 5,
			added_at: '2024-03-01T00:00:00.000Z',
			updated_at: '2024-01-01T00:00:00.000Z'
		});
		const remote = makeBackupItem({
			added_at: '2024-01-01T00:00:00.000Z', // earlier
			updated_at: '2024-06-01T00:00:00.000Z' // remote wins the bundle
		});

		const [merged] = mergeItems([local], [remote]);

		expect(merged.added_at).toBe('2024-01-01T00:00:00.000Z');
	});

	it('adds a remote-only item with no id, so the store assigns one', () => {
		const remote = makeBackupItem({ tmdb_id: 200, title: 'Remote Only' });

		const [merged] = mergeItems([], [remote]);

		expect(merged.id).toBeUndefined();
		expect(merged.title).toBe('Remote Only');
	});

	it('keeps a local-only item unchanged', () => {
		const local = makeItem({ id: 9, title: 'Local Only' });

		const [merged] = mergeItems([local], []);

		expect(merged.id).toBe(9);
		expect(merged.title).toBe('Local Only');
	});

	it('lets a newer remote deletion tombstone a locally-untouched item', () => {
		const local = makeItem({ id: 5, updated_at: '2024-01-01T00:00:00.000Z', deleted_at: null });
		const remote = makeBackupItem({
			updated_at: '2024-06-01T00:00:00.000Z',
			deleted_at: '2024-06-01T00:00:00.000Z'
		});

		const [merged] = mergeItems([local], [remote]);

		expect(merged.deleted_at).toBe('2024-06-01T00:00:00.000Z');
	});

	it('lets a newer local edit undelete an item the remote had tombstoned', () => {
		const local = makeItem({
			id: 5,
			title: 'Revived',
			updated_at: '2024-06-01T00:00:00.000Z',
			deleted_at: null
		});
		const remote = makeBackupItem({
			updated_at: '2024-01-01T00:00:00.000Z',
			deleted_at: '2024-01-01T00:00:00.000Z'
		});

		const [merged] = mergeItems([local], [remote]);

		expect(merged.deleted_at).toBeFalsy();
		expect(merged.title).toBe('Revived');
	});

	it('merges items keyed by [tmdb_id, media_type], not array position', () => {
		const local = [
			makeItem({ id: 1, tmdb_id: 10, media_type: 'movie', title: 'Movie A' }),
			makeItem({ id: 2, tmdb_id: 20, media_type: 'tv', title: 'Show B' })
		];
		const remote = [
			makeBackupItem({ tmdb_id: 10, media_type: 'tv', title: 'Different media type' })
		];

		const merged = mergeItems(local, remote);

		// tmdb_id 10 as a movie (local) and tmdb_id 10 as a tv show (remote) are
		// different keys — three rows out, not two.
		expect(merged).toHaveLength(3);
	});

	// #274 — one row per title again; list membership merges as its own
	// per-key LWW-element-set field (queue_tags) rather than as part of row
	// identity. These cover the properties that actually matter: a plain add
	// merges cleanly, a newer entry on either side wins per key (not as a
	// whole-map swap), and — the real correctness risk — a removal survives
	// an offline device's stale copy without getting silently resurrected.
	describe('watched-state stamps (#342)', () => {
		const T1 = '2024-02-01T00:00:00.000Z';
		const T2 = '2024-03-01T00:00:00.000Z';
		const T3 = '2024-04-01T00:00:00.000Z';
		const EARLY = '2024-01-01T00:00:00.000Z';

		describe('watched state', () => {
			it('the newer stamp wins even when the other side was saved later for an unrelated edit', () => {
				// Device A unwatched at T2. Device B tagged the row at T3 and still
				// has the older watched state (stamp T1): its updated_at is newer.
				const local = makeItem({
					id: 5,
					watched_at: null,
					watched_state_at: T2,
					updated_at: T2
				});
				const remote = makeBackupItem({
					watched_at: T1,
					watched_state_at: T1,
					title: 'Retitled on B',
					updated_at: T3
				});

				const [merged] = mergeItems([local], [remote]);

				expect(merged.watched_at).toBeNull();
				expect(merged.watched_state_at).toBe(T2);
				// ...while every other field still follows the row's overall winner.
				expect(merged.title).toBe('Retitled on B');
			});

			it('works the same the other way round', () => {
				const local = makeItem({ id: 5, watched_at: T1, watched_state_at: T1, updated_at: T3 });
				const remote = makeBackupItem({ watched_at: null, watched_state_at: T2, updated_at: T2 });

				const [merged] = mergeItems([local], [remote]);

				expect(merged.watched_at).toBeNull();
				expect(merged.watched_state_at).toBe(T2);
			});

			it('falls back to the row winner when either side has no stamp', () => {
				const local = makeItem({ id: 5, watched_at: T1, updated_at: EARLY });
				const remote = makeBackupItem({
					watched_at: null,
					watched_state_at: T1,
					updated_at: T2 // remote wins the row
				});

				const [merged] = mergeItems([local], [remote]);

				expect(merged.watched_at).toBeNull();
				expect(merged.watched_state_at).toBe(T1);
			});

			it('keeps the stamp when the stamped side wins the row', () => {
				const local = makeItem({ id: 5, watched_at: T1, watched_state_at: T1, updated_at: T2 });
				const remote = makeBackupItem({ watched_at: T1, updated_at: EARLY });

				const [merged] = mergeItems([local], [remote]);

				expect(merged.watched_at).toBe(T1);
				expect(merged.watched_state_at).toBe(T1);
			});

			it("never leaves a stamped loser's stamp on an unstamped winner's value", () => {
				const local = makeItem({ id: 5, watched_at: null, updated_at: T3 });
				const remote = makeBackupItem({ watched_at: T1, watched_state_at: T1, updated_at: T2 });

				const [merged] = mergeItems([local], [remote]);

				expect(merged.watched_at).toBeNull();
				expect('watched_state_at' in merged).toBe(false);
			});

			it('leaves an unstamped row unstamped', () => {
				const local = makeItem({ id: 5, updated_at: EARLY });
				const remote = makeBackupItem({ updated_at: T1 });

				const [merged] = mergeItems([local], [remote]);

				expect('watched_state_at' in merged).toBe(false);
				expect('watched_seasons_at' in merged).toBe(false);
			});
		});

		describe('season progress', () => {
			it('the newer stamp wins whole, so a cleared season stays cleared', () => {
				const local = makeItem({
					id: 5,
					watched_seasons: [1],
					watched_seasons_at: T2,
					updated_at: T2
				});
				const remote = makeBackupItem({
					watched_seasons: [1, 2],
					watched_seasons_at: T1,
					updated_at: T3 // the stale copy was saved later
				});

				const [merged] = mergeItems([local], [remote]);

				expect(merged.watched_seasons).toEqual([1]);
				expect(merged.watched_seasons_at).toBe(T2);
			});

			it('still unions when neither side has a stamp', () => {
				const local = makeItem({ id: 5, watched_seasons: [1, 2] });
				const remote = makeBackupItem({ watched_seasons: [2, 3] });

				const [merged] = mergeItems([local], [remote]);

				expect(merged.watched_seasons).toEqual([1, 2, 3]);
				expect('watched_seasons_at' in merged).toBe(false);
			});

			it('unions with an unstamped side, so its additions are not lost, and drops the stamp', () => {
				const local = makeItem({ id: 5, watched_seasons: [1], watched_seasons_at: T2 });
				const remote = makeBackupItem({ watched_seasons: [1, 2] });

				const [merged] = mergeItems([local], [remote]);

				expect(merged.watched_seasons).toEqual([1, 2]);
				expect('watched_seasons_at' in merged).toBe(false);
			});

			it('keeps the stamp when an unstamped side adds nothing', () => {
				const local = makeItem({ id: 5, watched_seasons: [1, 2], watched_seasons_at: T2 });
				const remote = makeBackupItem({ watched_seasons: [2] });

				const [merged] = mergeItems([local], [remote]);

				expect(merged.watched_seasons).toEqual([1, 2]);
				expect(merged.watched_seasons_at).toBe(T2);
			});

			it('is the same whichever side is local', () => {
				const a = { watched_seasons: [1], watched_seasons_at: T2 };
				const b = { watched_seasons: [1, 2], watched_seasons_at: T1 };
				const [ab] = mergeItems([makeItem({ id: 5, ...a })], [makeBackupItem(b)]);
				const [ba] = mergeItems([makeItem({ id: 5, ...b })], [makeBackupItem(a)]);

				expect(ab.watched_seasons).toEqual([1]);
				expect(ba.watched_seasons).toEqual([1]);
				expect(ab.watched_seasons_at).toBe(ba.watched_seasons_at);
			});
		});
	});

	describe('episode position (#134)', () => {
		const T1 = '2024-02-01T00:00:00.000Z';
		const T2 = '2024-03-01T00:00:00.000Z';

		it('the newer row decides where you are, not the furthest one', () => {
			const local = makeItem({
				id: 5,
				current_season: 2,
				current_episode: 7,
				updated_at: T1
			});
			const remote = makeBackupItem({
				current_season: 1,
				current_episode: 3,
				updated_at: T2
			});

			const [merged] = mergeItems([local], [remote]);

			expect([merged.current_season, merged.current_episode]).toEqual([1, 3]);
		});

		it('and the other way round', () => {
			const local = makeItem({ id: 5, current_season: 1, current_episode: 3, updated_at: T2 });
			const remote = makeBackupItem({
				current_season: 2,
				current_episode: 7,
				updated_at: T1
			});

			const [merged] = mergeItems([local], [remote]);

			expect([merged.current_season, merged.current_episode]).toEqual([1, 3]);
		});

		it('a newer stamp beats a newer row: a step is not lost to a later edit elsewhere', () => {
			// This device stepped (stamped T1); the other saved the row later (a note) and
			// has an older position.
			const local = makeItem({
				id: 5,
				current_season: 1,
				current_episode: 6,
				current_episode_at: T2,
				updated_at: T1
			});
			const remote = makeBackupItem({
				current_season: 1,
				current_episode: 2,
				current_episode_at: T1,
				updated_at: T2
			});

			const [merged] = mergeItems([local], [remote]);

			expect([merged.current_season, merged.current_episode]).toEqual([1, 6]);
			expect(merged.current_episode_at).toBe(T2);
		});

		it('a cleared position with a newer stamp wins, and keeps its stamp', () => {
			const local = makeItem({
				id: 5,
				current_season: 1,
				current_episode: 6,
				current_episode_at: T1,
				updated_at: T2
			});
			const remote = makeBackupItem({ current_episode_at: T2, updated_at: T1 });

			const [merged] = mergeItems([local], [remote]);

			expect('current_season' in merged).toBe(false);
			expect('current_episode' in merged).toBe(false);
			expect(merged.current_episode_at).toBe(T2);
		});

		it('with no stamp on one side the newer row decides, as it did before stamps', () => {
			const local = makeItem({
				id: 5,
				current_season: 1,
				current_episode: 6,
				current_episode_at: T2,
				updated_at: T1
			});
			const remote = makeBackupItem({
				current_season: 1,
				current_episode: 2,
				updated_at: T2
			});

			const [merged] = mergeItems([local], [remote]);

			expect([merged.current_season, merged.current_episode]).toEqual([1, 2]);
			expect('current_episode_at' in merged).toBe(false);
		});

		it('a position cleared on the newer side stays cleared', () => {
			const local = makeItem({ id: 5, current_season: 1, current_episode: 3, updated_at: T1 });
			const remote = makeBackupItem({ updated_at: T2 });

			const [merged] = mergeItems([local], [remote]);

			expect('current_season' in merged).toBe(false);
			expect('current_episode' in merged).toBe(false);
		});

		it('a season ticked on the other side wins its seasons, and the stale position is then ignored', () => {
			const seasons = [{ season_number: 1, episode_count: 10, name: 'S1', runtime_minutes: 500 }];
			// This device was last to move the position; the other ticked the season, with a stamp.
			const local = makeItem({
				id: 5,
				media_type: 'tv',
				seasons,
				current_season: 1,
				current_episode: 4,
				watched_seasons: [],
				watched_seasons_at: T1,
				updated_at: T2
			});
			const remote = makeBackupItem({
				media_type: 'tv',
				seasons,
				watched_seasons: [1],
				watched_seasons_at: T2,
				updated_at: T1
			});

			const [merged] = mergeItems([local], [remote]);

			expect(merged.watched_seasons).toEqual([1]);
			// The stored position is still the winner's, but reading it says there isn't one.
			expect(episodeProgress(merged as WatchlistItem)).toBeNull();
			expect(remainingRuntime(merged as WatchlistItem)).toBe(0);
		});
	});

	describe('queue_tags merge (#274)', () => {
		it('takes the one side that has a tag when the other side has none', () => {
			const local = [
				makeItem({ id: 1, tmdb_id: 10, queue_tags: { Horror: { at: '2024-01-01T00:00:00.000Z' } } })
			];
			const remote = [makeBackupItem({ tmdb_id: 10 })];

			const merged = mergeItems(local, remote);

			expect(merged).toHaveLength(1);
			expect(merged[0].queue_tags).toEqual({ Horror: { at: '2024-01-01T00:00:00.000Z' } });
		});

		it('per key, the entry with the newer at wins — not a whole-map swap', () => {
			const local = [
				makeItem({
					id: 1,
					tmdb_id: 10,
					updated_at: '2024-06-01T00:00:00.000Z', // local wins the field bundle
					queue_tags: {
						Horror: { at: '2024-06-01T00:00:00.000Z' }, // newer than remote's Horror
						Comedy: { at: '2024-01-01T00:00:00.000Z' } // older than remote's Comedy
					}
				})
			];
			const remote = [
				makeBackupItem({
					tmdb_id: 10,
					updated_at: '2024-01-01T00:00:00.000Z',
					queue_tags: {
						Horror: { at: '2024-01-01T00:00:00.000Z' },
						Comedy: { at: '2024-06-01T00:00:00.000Z' }
					}
				})
			];

			const merged = mergeItems(local, remote);

			// Local wins Horror (its own entry is newer), remote wins Comedy —
			// per-key, independent of which side won the rest of the fields.
			expect(merged[0].queue_tags?.Horror.at).toBe('2024-06-01T00:00:00.000Z');
			expect(merged[0].queue_tags?.Comedy.at).toBe('2024-06-01T00:00:00.000Z');
		});

		// The real correctness risk: device A untags something and pushes;
		// device B, offline the whole time, still has the old add and merges
		// against A's pulled state once it comes back online. The tombstone
		// must win purely because its `at` is newer — no special-casing
		// `deleted` beyond that.
		it('a newer tombstone beats a stale add, and stays won', () => {
			const local = [
				// B's stale copy: still has the old add, never synced the untag.
				makeItem({ id: 1, tmdb_id: 10, queue_tags: { Horror: { at: '2024-01-01T00:00:00.000Z' } } })
			];
			const remote = [
				// A's pushed untag — newer `at` than B's stale add.
				makeBackupItem({
					tmdb_id: 10,
					queue_tags: { Horror: { at: '2024-06-01T00:00:00.000Z', deleted: true } }
				})
			];

			const merged = mergeItems(local, remote);

			expect(merged[0].queue_tags?.Horror).toEqual({
				at: '2024-06-01T00:00:00.000Z',
				deleted: true
			});

			// B re-merging its own now-updated state against the same remote
			// (idempotent re-merge, e.g. a retry) must not resurrect the tag.
			const rePulled = mergeItems([{ ...local[0], queue_tags: merged[0].queue_tags }], remote);
			expect(rePulled[0].queue_tags?.Horror?.deleted).toBe(true);
		});

		it('a stale tombstone does not beat a newer add', () => {
			const local = [
				makeItem({ id: 1, tmdb_id: 10, queue_tags: { Horror: { at: '2024-06-01T00:00:00.000Z' } } })
			];
			const remote = [
				makeBackupItem({
					tmdb_id: 10,
					queue_tags: { Horror: { at: '2024-01-01T00:00:00.000Z', deleted: true } }
				})
			];

			const merged = mergeItems(local, remote);

			expect(merged[0].queue_tags?.Horror.deleted).toBeUndefined();
		});

		// #274 PR2 — an accepted tradeoff, not a bug: reordering a list touches
		// every item in it (a fresh `at` on each one's Horror entry), which
		// widens the blast radius for racing a *removal* of one of those items
		// on another device, versus a targeted single-item edit. If the
		// reorder's `at` is newer, it wins per-key for that one item too — its
		// removal gets silently undone, since nothing about a reorder's write
		// distinguishes "I touched this key because I moved it" from "I
		// touched this key because I'm rewriting the whole list's order." Rare
		// (needs an offline removal AND an offline reorder of overlapping data
		// racing before either syncs) and low-stakes (redo the reorder or the
		// removal — no data destroyed) — documented here as a named
		// characterization test rather than left as an undiscovered property.
		it('a reorder touching every item in a list can win over, and undo, a concurrent removal of one of them', () => {
			const local = [
				// Device A: reordered Horror (both items got a fresh `at`), never
				// learned about B's removal of item 20.
				makeItem({
					id: 1,
					tmdb_id: 10,
					queue_tags: { Horror: { at: '2024-06-01T00:00:00.000Z', rank: 0 } }
				}),
				makeItem({
					id: 2,
					tmdb_id: 20,
					queue_tags: { Horror: { at: '2024-06-01T00:00:00.000Z', rank: 1 } }
				})
			];
			const remote = [
				// Device B: removed tmdb_id 20 from Horror before A's reorder.
				makeBackupItem({
					tmdb_id: 10,
					queue_tags: { Horror: { at: '2024-01-01T00:00:00.000Z', rank: 0 } }
				}),
				makeBackupItem({
					tmdb_id: 20,
					queue_tags: { Horror: { at: '2024-01-01T00:00:00.000Z', deleted: true } }
				})
			];

			const merged = mergeItems(local, remote);

			const item20 = merged.find((i) => i.tmdb_id === 20)!;
			// The reorder's newer `at` wins per-key, resurrecting the
			// membership B had just removed — accepted, not fixed.
			expect(item20.queue_tags?.Horror.deleted).toBeUndefined();
		});

		it('omits queue_tags entirely when neither side has any', () => {
			const local = [makeItem({ id: 1, tmdb_id: 10 })];
			const remote = [makeBackupItem({ tmdb_id: 10 })];

			const merged = mergeItems(local, remote);

			expect(merged[0].queue_tags).toBeUndefined();
		});
	});
});

describe('enableSyncWithDek / isSyncEnabled / disableSync', () => {
	beforeEach(async () => {
		await disableSync();
	});

	it('is disabled by default', async () => {
		expect(await isSyncEnabled()).toBe(false);
	});

	it('enables after importing a DEK, and disables again after clearing it', async () => {
		const dek = await generateShareKey();
		await enableSyncWithDek(dek, 'user@example.com');
		expect(await isSyncEnabled()).toBe(true);

		await disableSync();
		expect(await isSyncEnabled()).toBe(false);
	});
});

// ── Full push/pull cycle against a mocked /api/sync/blob ───────────────────

async function buildRemoteBlob(dekB64url: string, snapshot: unknown) {
	const key = await importDek(dekB64url, false);
	const compressed = await gzip(new TextEncoder().encode(JSON.stringify(snapshot)));
	return encryptBytesWithDek(compressed, key);
}

function mockFetchSequence(
	handlers: Array<(input: RequestInfo | URL, init?: RequestInit) => Response | Promise<Response>>
) {
	let call = 0;
	return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const handler = handlers[Math.min(call, handlers.length - 1)];
		call++;
		return handler(input, init);
	});
}

describe('syncNow', () => {
	beforeEach(async () => {
		await disableSync();
		vi.restoreAllMocks();
	});

	it('does nothing when sync is not enabled (no DEK)', async () => {
		const fetchSpy = vi.fn();
		vi.stubGlobal('fetch', fetchSpy);
		await syncNow();
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('a 401 flags the session as expired, with a message that says what to do (#320)', async () => {
		const dek = await generateShareKey();
		await enableSyncWithDek(dek, 'user@example.com');
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () => new Response(JSON.stringify({ error: 'Sign in required' }), { status: 401 })
			)
		);

		await expect(syncNow()).rejects.toThrow(SESSION_EXPIRED_MESSAGE);

		expect(getSyncStatus()).toMatchObject({
			sessionExpired: true,
			status: 'error',
			error: SESSION_EXPIRED_MESSAGE
		});
	});

	it('a later successful cycle clears the expired flag', async () => {
		const dek = await generateShareKey();
		await enableSyncWithDek(dek, 'user@example.com');
		await markSessionExpired();
		expect(getSyncStatus().sessionExpired).toBe(true);

		vi.stubGlobal(
			'fetch',
			mockFetchSequence([
				async () => new Response(new ArrayBuffer(0), { headers: { 'X-Sync-Version': '0' } }),
				async () =>
					new Response(JSON.stringify({ version: 1 }), {
						status: 200,
						headers: { Date: new Date().toUTCString() }
					})
			])
		);
		await syncNow();

		expect(getSyncStatus().sessionExpired).toBe(false);
		expect(getSyncStatus().status).toBe('idle');
	});

	it("markSessionExpired does nothing when sync isn't on (a signed-out 401 isn't an expiry)", async () => {
		await markSessionExpired();
		expect(getSyncStatus().sessionExpired).toBe(false);
	});

	it('pushes local state as the first-ever sync (empty remote, version 0)', async () => {
		const dek = await generateShareKey();
		await enableSyncWithDek(dek, 'user@example.com');
		await db.addItem(makeBackupItem({ tmdb_id: 1 }) as never);

		let putUrl = '';
		vi.stubGlobal(
			'fetch',
			mockFetchSequence([
				async () => new Response(new ArrayBuffer(0), { headers: { 'X-Sync-Version': '0' } }),
				async (input) => {
					putUrl = String(input);
					return new Response(JSON.stringify({ version: 1 }), {
						status: 200,
						headers: { Date: new Date().toUTCString() }
					});
				}
			])
		);

		await syncNow();

		expect(putUrl).toContain('version=0');
	});

	it('pulls, merges, and applies a remote item alongside the local one', async () => {
		const dek = await generateShareKey();
		await enableSyncWithDek(dek, 'user@example.com');
		await db.addItem(makeBackupItem({ tmdb_id: 1, title: 'Local Item' }) as never);

		const remoteBlob = await buildRemoteBlob(dek, {
			version: APP_STATE_VERSION,
			prefs: {},
			items: [makeBackupItem({ tmdb_id: 2, title: 'Remote Item' })],
			services: []
		});

		vi.stubGlobal(
			'fetch',
			mockFetchSequence([
				async () =>
					new Response(remoteBlob, {
						headers: { 'X-Sync-Version': '3', 'X-Sync-Updated-At': '2024-01-01T00:00:00.000Z' }
					}),
				async () =>
					new Response(JSON.stringify({ version: 4 }), {
						status: 200,
						headers: { Date: new Date().toUTCString() }
					})
			])
		);

		await syncNow();

		const all = await db.getAll();
		expect(all.map((i) => i.title).sort()).toEqual(['Local Item', 'Remote Item']);
	});

	it('retries once on a 409 version conflict, then succeeds', async () => {
		const dek = await generateShareKey();
		await enableSyncWithDek(dek, 'user@example.com');
		await db.addItem(makeBackupItem({ tmdb_id: 1 }) as never);

		let getCalls = 0;
		let putCalls = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
				const method = init?.method ?? 'GET';
				if (method === 'GET') {
					getCalls++;
					return new Response(new ArrayBuffer(0), { headers: { 'X-Sync-Version': '0' } });
				}
				putCalls++;
				if (putCalls === 1) {
					return new Response(JSON.stringify({ error: 'conflict' }), { status: 409 });
				}
				return new Response(JSON.stringify({ version: 1 }), {
					status: 200,
					headers: { Date: new Date().toUTCString() }
				});
			})
		);

		await expect(syncNow()).resolves.toBeUndefined();
		expect(getCalls).toBe(2);
		expect(putCalls).toBe(2);
	});

	it('reports sync_409_exhausted after MAX_RETRIES consecutive conflicts (#254)', async () => {
		const dek = await generateShareKey();
		await enableSyncWithDek(dek, 'user@example.com');
		await db.addItem(makeBackupItem({ tmdb_id: 1 }) as never);

		vi.stubGlobal(
			'fetch',
			vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
				const method = init?.method ?? 'GET';
				if (method === 'GET') {
					return new Response(new ArrayBuffer(0), { headers: { 'X-Sync-Version': '0' } });
				}
				return new Response(JSON.stringify({ error: 'conflict' }), { status: 409 });
			})
		);

		await expect(syncNow()).rejects.toThrow('repeated version conflicts');
		expect(reportFailure).toHaveBeenCalledWith('sync_409_exhausted');
	});

	it('reports backup_item_parse_rejected when a pulled item fails validation (#254)', async () => {
		const dek = await generateShareKey();
		await enableSyncWithDek(dek, 'user@example.com');

		// A well-formed-looking item missing the one field parseBackupItem
		// requires (title) alongside a genuinely valid one — the invalid entry
		// should be silently dropped from the merge *and* reported, the valid
		// one should still make it through.
		const remoteBlob = await buildRemoteBlob(dek, {
			version: APP_STATE_VERSION,
			prefs: {},
			items: [
				{ tmdb_id: 1, media_type: 'movie', title: 'Valid Item' },
				{ tmdb_id: 2, media_type: 'movie' }
			],
			services: []
		});

		vi.stubGlobal(
			'fetch',
			mockFetchSequence([
				async () => new Response(remoteBlob, { headers: { 'X-Sync-Version': '1' } }),
				async () =>
					new Response(JSON.stringify({ version: 2 }), {
						status: 200,
						headers: { Date: new Date().toUTCString() }
					})
			])
		);

		await syncNow();

		expect(reportFailure).toHaveBeenCalledWith('backup_item_parse_rejected');
		const all = await db.getAll();
		expect(all.map((i) => i.title)).toEqual(['Valid Item']);
	});

	describe('Jellyfin connection (mediaServer)', () => {
		const URL_OK = 'https://media.tail1234.ts.net';

		async function runAgainst(dekB64: string, remoteMediaServer: unknown) {
			const remoteBlob = await buildRemoteBlob(dekB64, {
				version: APP_STATE_VERSION,
				prefs: {},
				items: [],
				services: [],
				...(remoteMediaServer ? { mediaServer: remoteMediaServer } : {})
			} as never);
			let pushed: Record<string, unknown> | null = null;
			vi.stubGlobal(
				'fetch',
				mockFetchSequence([
					async () =>
						new Response(remoteBlob, {
							headers: { 'X-Sync-Version': '3', 'X-Sync-Updated-At': '2024-01-01T00:00:00.000Z' }
						}),
					async (_input, init) => {
						const { decryptBytesWithDek } = await import('./crypto');
						const { gunzip } = await import('./gzip');
						const dek = await importDek(dekB64, false);
						const body = await new Response(init!.body as BodyInit).arrayBuffer();
						const plain = await gunzip(await decryptBytesWithDek(body, dek));
						pushed = JSON.parse(new TextDecoder().decode(plain));
						return new Response(JSON.stringify({ version: 4 }), {
							status: 200,
							headers: { Date: new Date().toUTCString() }
						});
					}
				])
			);
			await syncNow();
			return pushed as Record<string, unknown> | null;
		}

		async function local() {
			const raw = await db.getMeta('jellyfin_config');
			return raw ? JSON.parse(raw) : null;
		}

		beforeEach(async () => {
			const { deleteStoredMediaServer } = await import('./media-server-config');
			await deleteStoredMediaServer();
		});

		it('applies a newer connection from another device, and pushes it back', async () => {
			const dek = await generateShareKey();
			await enableSyncWithDek(dek, 'user@example.com');
			const remote = { url: URL_OK, token: 'from-phone', updatedAt: '2026-11-21T00:00:00.000Z' };

			const pushed = await runAgainst(dek, remote);

			expect(await local()).toEqual(remote);
			expect(pushed?.mediaServer).toEqual(remote);
		});

		it("pushes this device's connection when the account has none", async () => {
			const dek = await generateShareKey();
			await enableSyncWithDek(dek, 'user@example.com');
			const mine = { url: URL_OK, token: 'mine', updatedAt: '2026-11-21T00:00:00.000Z' };
			await db.setMeta('jellyfin_config', JSON.stringify(mine));

			const pushed = await runAgainst(dek, null);

			expect(pushed?.mediaServer).toEqual(mine);
		});

		it('a newer disconnect from another device disconnects this one', async () => {
			const dek = await generateShareKey();
			await enableSyncWithDek(dek, 'user@example.com');
			await db.setMeta(
				'jellyfin_config',
				JSON.stringify({ url: URL_OK, token: 'mine', updatedAt: '2026-11-20T00:00:00.000Z' })
			);

			await runAgainst(dek, { cleared: true, updatedAt: '2026-11-21T00:00:00.000Z' });

			expect(await local()).toEqual({ cleared: true, updatedAt: '2026-11-21T00:00:00.000Z' });
		});

		it('ignores a pulled connection that points anywhere but a .ts.net https address', async () => {
			const dek = await generateShareKey();
			await enableSyncWithDek(dek, 'user@example.com');

			const pushed = await runAgainst(dek, {
				url: 'https://evil.example.com',
				token: 'x',
				updatedAt: '2030-01-01T00:00:00.000Z'
			});

			expect(await local()).toBeNull();
			expect(pushed?.mediaServer).toBeUndefined();
		});

		it('is never part of a .queuest export', async () => {
			const { serializeAppState } = await import('./app-state');
			await db.setMeta(
				'jellyfin_config',
				JSON.stringify({ url: URL_OK, token: 'mine', updatedAt: '2026-11-21T00:00:00.000Z' })
			);
			expect(JSON.stringify(await serializeAppState())).not.toContain('mine');
		});
	});

	describe('activity log (#344)', () => {
		const day = 24 * 3600_000;
		const at = (ago: number) => new Date(Date.now() - ago).toISOString();
		const entry = (id: string, ago: number, over: Record<string, unknown> = {}) => ({
			id,
			at: at(ago),
			kind: 'added',
			key: 'movie:1',
			title: 'Arrival',
			...over
		});

		async function runAgainst(dekB64: string, remoteActivity: unknown) {
			const remoteBlob = await buildRemoteBlob(dekB64, {
				version: APP_STATE_VERSION,
				prefs: {},
				items: [],
				services: [],
				...(remoteActivity ? { activity: remoteActivity } : {})
			} as never);
			let pushed: Record<string, unknown> | null = null;
			vi.stubGlobal(
				'fetch',
				mockFetchSequence([
					async () =>
						new Response(remoteBlob, {
							headers: { 'X-Sync-Version': '3', 'X-Sync-Updated-At': '2024-01-01T00:00:00.000Z' }
						}),
					async (_input, init) => {
						const { decryptBytesWithDek } = await import('./crypto');
						const { gunzip } = await import('./gzip');
						const dek = await importDek(dekB64, false);
						const body = await new Response(init!.body as BodyInit).arrayBuffer();
						pushed = JSON.parse(
							new TextDecoder().decode(await gunzip(await decryptBytesWithDek(body, dek)))
						);
						return new Response(JSON.stringify({ version: 4 }), {
							status: 200,
							headers: { Date: new Date().toUTCString() }
						});
					}
				])
			);
			await syncNow();
			return pushed as Record<string, unknown> | null;
		}

		const ids = (log: unknown) => (log as { id: string }[]).map((e) => e.id);

		beforeEach(async () => {
			const { clearPersonalActivity } = await import('./activity-log');
			await clearPersonalActivity();
		});

		it('takes the log from another device, keeps this one’s own, and pushes the union', async () => {
			const { recordActivity, readPersonalActivity } = await import('./activity-log');
			const dek = await generateShareKey();
			await enableSyncWithDek(dek, 'user@example.com');
			await recordActivity([{ kind: 'removed', key: 'movie:2', title: 'Mine' }]);
			const mine = (await readPersonalActivity()).map((e) => e.id);

			const pushed = await runAgainst(dek, [
				entry('theirs-1', 2 * day),
				entry('theirs-2', 3 * day)
			]);

			expect(ids(pushed?.activity).sort()).toEqual([...mine, 'theirs-1', 'theirs-2'].sort());
			expect((await readPersonalActivity()).map((e) => e.id).sort()).toEqual(
				[...mine, 'theirs-1', 'theirs-2'].sort()
			);
		});

		it('pushes this device’s log when the account has none yet', async () => {
			const { recordActivity } = await import('./activity-log');
			const dek = await generateShareKey();
			await enableSyncWithDek(dek, 'user@example.com');
			await recordActivity([
				{ kind: 'watched', key: 'tv:5', title: 'Severance', to: { watched: true } }
			]);

			const pushed = await runAgainst(dek, null);

			expect(pushed?.activity).toHaveLength(1);
			expect((pushed?.activity as { title: string }[])[0].title).toBe('Severance');
		});

		it('adds nothing twice: an entry both devices have is one entry', async () => {
			const { mergeRemoteActivity, readPersonalActivity } = await import('./activity-log');
			const dek = await generateShareKey();
			await enableSyncWithDek(dek, 'user@example.com');
			await mergeRemoteActivity([entry('same', day)] as never);

			const pushed = await runAgainst(dek, [entry('same', day)]);

			expect(ids(pushed?.activity)).toEqual(['same']);
			expect(await readPersonalActivity()).toHaveLength(1);
		});

		it('trims what it pulls: entries older than 90 days are dropped, and so is anything malformed', async () => {
			const dek = await generateShareKey();
			await enableSyncWithDek(dek, 'user@example.com');

			const pushed = await runAgainst(dek, [
				entry('fresh', day),
				entry('ancient', 120 * day),
				{ id: 'no kind', at: at(day) },
				'garbage'
			]);

			expect(ids(pushed?.activity)).toEqual(['fresh']);
		});

		it('writes no activity key when there is no log', async () => {
			const dek = await generateShareKey();
			await enableSyncWithDek(dek, 'user@example.com');
			expect(await runAgainst(dek, null)).not.toHaveProperty('activity');
		});

		it('is never part of a .queuest export', async () => {
			const { recordActivity } = await import('./activity-log');
			const { serializeAppState } = await import('./app-state');
			await recordActivity([{ kind: 'added', key: 'movie:9', title: 'Secret Title' }]);
			expect(JSON.stringify(await serializeAppState())).not.toContain('Secret Title');
		});
	});

	it('migrates a stale version-2 remote blob (pre-#274 scalar queue_tag) instead of failing forever', async () => {
		const dek = await generateShareKey();
		await enableSyncWithDek(dek, 'user@example.com');

		// A pre-#274 remote snapshot: two rows for the same title, one per list
		// membership, using the old scalar queue_tag field — exactly what an
		// account whose last sync predates the v1.19.0 version bump still has
		// sitting on the server.
		const remoteBlob = await buildRemoteBlob(dek, {
			version: 2,
			prefs: {},
			items: [
				{ tmdb_id: 1, media_type: 'movie', title: 'Arrival', queue_tag: 'Horror' },
				{ tmdb_id: 1, media_type: 'movie', title: 'Arrival', queue_tag: 'Comedy' }
			],
			services: []
		});

		vi.stubGlobal(
			'fetch',
			mockFetchSequence([
				async () => new Response(remoteBlob, { headers: { 'X-Sync-Version': '1' } }),
				async () =>
					new Response(JSON.stringify({ version: 2 }), {
						status: 200,
						headers: { Date: new Date().toUTCString() }
					})
			])
		);

		// Before this fix, deserializeAppState threw "Unsupported backup format
		// version" on the pull step and the whole cycle aborted — this asserts
		// it completes instead.
		await expect(syncNow()).resolves.toBeUndefined();

		const all = await db.getAll();
		expect(all).toHaveLength(1);
		expect(all[0].queue_tags?.Horror).toBeTruthy();
		expect(all[0].queue_tags?.Comedy).toBeTruthy();
	});
});

describe('the account id (#337, #338)', () => {
	beforeEach(async () => {
		await disableSync();
		vi.restoreAllMocks();
	});

	const me = (id: unknown, email: unknown, status = 200) =>
		vi.fn(async () => new Response(JSON.stringify({ id, email }), { status }));

	it('asks the server once, keeps the answer, and stores it for the next page load', async () => {
		await enableSyncWithDek(await generateShareKey(), 'user@example.com');
		const fetchMock = me('acct-1', 'user@example.com');
		vi.stubGlobal('fetch', fetchMock);

		await ensureAccountId();
		await ensureAccountId();

		expect(getSyncStatus().accountId).toBe('acct-1');
		expect(fetchMock).toHaveBeenCalledTimes(1);
		const stored = JSON.parse((await db.getMeta('sync_account_id')) ?? '{}');
		expect(stored).toEqual({ email: 'user@example.com', id: 'acct-1' });
	});

	it('does not ask at all with sync off', async () => {
		const fetchMock = me('acct-1', 'user@example.com');
		vi.stubGlobal('fetch', fetchMock);
		await ensureAccountId();
		expect(fetchMock).not.toHaveBeenCalled();
		expect(getSyncStatus().accountId).toBeNull();
	});

	it('ignores an answer for a different email than the signed-in one', async () => {
		await enableSyncWithDek(await generateShareKey(), 'user@example.com');
		vi.stubGlobal('fetch', me('acct-9', 'someone-else@example.com'));
		await ensureAccountId();
		expect(getSyncStatus().accountId).toBeNull();
	});

	it('a 401 flags the session as expired instead of leaving it a silent failure', async () => {
		await enableSyncWithDek(await generateShareKey(), 'user@example.com');
		vi.stubGlobal('fetch', me(undefined, undefined, 401));
		await ensureAccountId();
		expect(getSyncStatus().sessionExpired).toBe(true);
		expect(getSyncStatus().accountId).toBeNull();
	});

	it('survives a failed request quietly, to try again next load', async () => {
		await enableSyncWithDek(await generateShareKey(), 'user@example.com');
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				throw new Error('offline');
			})
		);
		await expect(ensureAccountId()).resolves.toBeUndefined();
		expect(getSyncStatus().accountId).toBeNull();
	});

	it('restores a stored id on startup, but only for the account it was stored for', async () => {
		await enableSyncWithDek(await generateShareKey(), 'user@example.com');
		await db.setMeta(
			'sync_account_id',
			JSON.stringify({ email: 'user@example.com', id: 'acct-1' })
		);
		await restoreSyncState();
		expect(getSyncStatus().accountId).toBe('acct-1');

		// A different account's stored id is not trusted.
		await disableSync();
		await enableSyncWithDek(await generateShareKey(), 'other@example.com');
		await db.setMeta(
			'sync_account_id',
			JSON.stringify({ email: 'user@example.com', id: 'acct-1' })
		);
		await restoreSyncState();
		expect(getSyncStatus().accountId).toBeNull();
	});

	it('signing out forgets it, on the device and in memory', async () => {
		await enableSyncWithDek(await generateShareKey(), 'user@example.com');
		vi.stubGlobal('fetch', me('acct-1', 'user@example.com'));
		await ensureAccountId();

		await disableSync();

		expect(getSyncStatus().accountId).toBeNull();
		expect(await db.getMeta('sync_account_id')).toBeUndefined();
	});
});
