import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import * as db from './db';
import type { WatchlistItem, Provider } from './types';
import { makeNewItem as makeItem } from './test-fixtures';

// db.ts caches a single open IDBDatabase connection for the module's lifetime and
// never closes it, so deleting/recreating the database between tests would queue
// behind that open connection and hang. Clearing both stores through the module's
// own functions keeps one long-lived connection and avoids that entirely.
beforeEach(async () => {
	await db.replaceAll([]);
	await db.setServices([]);
});

describe('db: watchlist items', () => {
	it('starts empty', async () => {
		expect(await db.getAll()).toEqual([]);
	});

	it('adds and retrieves an item', async () => {
		await db.addItem(makeItem({ title: 'Arrival' }));
		const all = await db.getAll();
		expect(all).toHaveLength(1);
		expect(all[0].title).toBe('Arrival');
		expect(all[0].watched_at).toBeNull();
		expect(typeof all[0].added_at).toBe('string');
	});

	it('rejects a duplicate tmdb_id + media_type pair', async () => {
		await db.addItem(makeItem({ tmdb_id: 1, media_type: 'movie' }));
		await expect(db.addItem(makeItem({ tmdb_id: 1, media_type: 'movie' }))).rejects.toThrow();
	});

	it('allows the same tmdb_id across different media types', async () => {
		await db.addItem(makeItem({ tmdb_id: 1, media_type: 'movie' }));
		await db.addItem(makeItem({ tmdb_id: 1, media_type: 'tv' }));
		expect(await db.getAll()).toHaveLength(2);
	});

	it('getItemByTmdbId finds the row a duplicate add collided with', async () => {
		await db.addItem(makeItem({ tmdb_id: 1, media_type: 'movie', title: 'Arrival' }));
		const found = await db.getItemByTmdbId(1, 'movie');
		expect(found?.title).toBe('Arrival');
	});

	it('getItemByTmdbId returns undefined when there is no match', async () => {
		expect(await db.getItemByTmdbId(999, 'movie')).toBeUndefined();
	});

	// #274 — one row per title again (uniqueness moved back to global), list
	// membership is a map on that one row rather than a duplicated row.
	describe('global uniqueness restored (#274)', () => {
		it('rejects a second row for the same title even when the new one targets a different list', async () => {
			await db.addItem(makeItem({ tmdb_id: 1, media_type: 'movie' }));
			await expect(
				db.addItem(
					makeItem({ tmdb_id: 1, media_type: 'movie', queue_tags: { Horror: { at: 'x' } } })
				)
			).rejects.toThrow();
		});

		it('a title can carry more than one active tag on its one row', async () => {
			await db.addItem(
				makeItem({
					tmdb_id: 1,
					media_type: 'movie',
					queue_tags: {
						Horror: { at: '2024-01-01T00:00:00.000Z' },
						Comedy: { at: '2024-01-01T00:00:00.000Z' }
					}
				})
			);

			const [item] = await db.getAll();
			expect(Object.keys(item.queue_tags ?? {}).sort()).toEqual(['Comedy', 'Horror']);
		});
	});

	describe('setQueueTag / addQueueTag / removeQueueTag / setTagRank (#274 PR2)', () => {
		it('setQueueTag activates the given tag and tombstones every other active tag', async () => {
			await db.addItem(
				makeItem({
					tmdb_id: 1,
					media_type: 'movie',
					queue_tags: { Horror: { at: '2024-01-01T00:00:00.000Z' } }
				})
			);
			const [{ id }] = await db.getAll();

			await db.setQueueTag(id, 'Comedy');

			const [item] = await db.getAll();
			expect(item.queue_tags?.Comedy?.deleted).toBeUndefined();
			expect(item.queue_tags?.Horror?.deleted).toBe(true);
		});

		it('setQueueTag(id, null) tombstones every active tag, leaving none active', async () => {
			await db.addItem(
				makeItem({
					tmdb_id: 1,
					media_type: 'movie',
					queue_tags: { Horror: { at: '2024-01-01T00:00:00.000Z' } }
				})
			);
			const [{ id }] = await db.getAll();

			await db.setQueueTag(id, null);

			const [item] = await db.getAll();
			expect(item.queue_tags?.Horror?.deleted).toBe(true);
		});

		it("setQueueTag preserves the target tag's existing rank if it was already present (tombstoned)", async () => {
			await db.addItem(
				makeItem({
					tmdb_id: 1,
					media_type: 'movie',
					queue_tags: { Comedy: { at: '2024-01-01T00:00:00.000Z', rank: 3, deleted: true } }
				})
			);
			const [{ id }] = await db.getAll();

			await db.setQueueTag(id, 'Comedy');

			const [item] = await db.getAll();
			expect(item.queue_tags?.Comedy).toMatchObject({ rank: 3 });
			expect(item.queue_tags?.Comedy?.deleted).toBeUndefined();
		});

		it("addQueueTag adds a tag without touching the item's other active tags", async () => {
			await db.addItem(
				makeItem({
					tmdb_id: 1,
					media_type: 'movie',
					queue_tags: { Horror: { at: '2024-01-01T00:00:00.000Z' } }
				})
			);
			const [{ id }] = await db.getAll();

			await db.addQueueTag(id, 'Comedy');

			const [item] = await db.getAll();
			expect(item.queue_tags?.Horror?.deleted).toBeUndefined();
			expect(item.queue_tags?.Comedy?.deleted).toBeUndefined();
		});

		it('addQueueTag preserves an existing rank when re-adding a previously-tombstoned tag', async () => {
			await db.addItem(
				makeItem({
					tmdb_id: 1,
					media_type: 'movie',
					queue_tags: { Comedy: { at: '2024-01-01T00:00:00.000Z', rank: 3, deleted: true } }
				})
			);
			const [{ id }] = await db.getAll();

			await db.addQueueTag(id, 'Comedy');

			const [item] = await db.getAll();
			expect(item.queue_tags?.Comedy).toMatchObject({ rank: 3 });
			expect(item.queue_tags?.Comedy?.deleted).toBeUndefined();
		});

		it('removeQueueTag tombstones only the target tag, leaving other active tags untouched', async () => {
			await db.addItem(
				makeItem({
					tmdb_id: 1,
					media_type: 'movie',
					queue_tags: {
						Horror: { at: '2024-01-01T00:00:00.000Z' },
						Comedy: { at: '2024-01-01T00:00:00.000Z' }
					}
				})
			);
			const [{ id }] = await db.getAll();

			await db.removeQueueTag(id, 'Horror');

			const [item] = await db.getAll();
			expect(item.queue_tags?.Horror?.deleted).toBe(true);
			expect(item.queue_tags?.Comedy?.deleted).toBeUndefined();
		});

		it('removeQueueTag preserves the existing rank on the tombstone', async () => {
			await db.addItem(
				makeItem({
					tmdb_id: 1,
					media_type: 'movie',
					queue_tags: { Horror: { at: '2024-01-01T00:00:00.000Z', rank: 7 } }
				})
			);
			const [{ id }] = await db.getAll();

			await db.removeQueueTag(id, 'Horror');

			const [item] = await db.getAll();
			expect(item.queue_tags?.Horror).toMatchObject({ rank: 7, deleted: true });
		});

		it('removeQueueTag no-ops (no write) when the tag is already inactive', async () => {
			await db.addItem(
				makeItem({
					tmdb_id: 1,
					media_type: 'movie',
					queue_tags: { Horror: { at: '2024-01-01T00:00:00.000Z', deleted: true } }
				})
			);
			const [{ id, updated_at: before }] = await db.getAll();

			await db.removeQueueTag(id, 'Horror');

			const [item] = await db.getAll();
			expect(item.updated_at).toBe(before);
		});

		it('removeQueueTag no-ops (no write) when the tag was never present', async () => {
			await db.addItem(makeItem({ tmdb_id: 1, media_type: 'movie' }));
			const [{ id, updated_at: before }] = await db.getAll();

			await db.removeQueueTag(id, 'Horror');

			const [item] = await db.getAll();
			expect(item.updated_at).toBe(before);
			expect(item.queue_tags?.Horror).toBeUndefined();
		});

		it('setTagRank renumbers exactly the given ids to array position', async () => {
			await db.addItem(
				makeItem({
					tmdb_id: 1,
					title: 'A',
					queue_tags: { Horror: { at: '2024-01-01T00:00:00.000Z' } }
				})
			);
			await db.addItem(
				makeItem({
					tmdb_id: 2,
					title: 'B',
					queue_tags: { Horror: { at: '2024-01-01T00:00:00.000Z' } }
				})
			);
			const all = await db.getAll();
			const a = all.find((i) => i.title === 'A')!;
			const b = all.find((i) => i.title === 'B')!;

			await db.setTagRank('Horror', [b.id, a.id]);

			const after = await db.getAll();
			expect(after.find((i) => i.title === 'B')!.queue_tags?.Horror?.rank).toBe(0);
			expect(after.find((i) => i.title === 'A')!.queue_tags?.Horror?.rank).toBe(1);
		});

		it("setTagRank bumps both updated_at and the tag entry's own at", async () => {
			await db.addItem(
				makeItem({
					tmdb_id: 1,
					queue_tags: { Horror: { at: '2020-01-01T00:00:00.000Z' } }
				})
			);
			const [{ id }] = await db.getAll();

			await db.setTagRank('Horror', [id]);

			const [item] = await db.getAll();
			expect(item.updated_at).not.toBe('2020-01-01T00:00:00.000Z');
			expect(item.queue_tags?.Horror?.at).not.toBe('2020-01-01T00:00:00.000Z');
		});

		it('setTagRank leaves ids outside the array untouched', async () => {
			await db.addItem(
				makeItem({
					tmdb_id: 1,
					title: 'A',
					queue_tags: { Horror: { at: '2024-01-01T00:00:00.000Z', rank: 9 } }
				})
			);
			await db.addItem(
				makeItem({
					tmdb_id: 2,
					title: 'B',
					queue_tags: { Horror: { at: '2024-01-01T00:00:00.000Z' } }
				})
			);
			const all = await db.getAll();
			const b = all.find((i) => i.title === 'B')!;

			await db.setTagRank('Horror', [b.id]);

			const after = await db.getAll();
			expect(after.find((i) => i.title === 'A')!.queue_tags?.Horror?.rank).toBe(9);
			expect(after.find((i) => i.title === 'B')!.queue_tags?.Horror?.rank).toBe(0);
		});

		it('setTagRank skips an id in the array whose item does not currently have that tag active', async () => {
			await db.addItem(
				makeItem({
					tmdb_id: 1,
					queue_tags: { Horror: { at: '2024-01-01T00:00:00.000Z', deleted: true } }
				})
			);
			const [{ id, updated_at: before }] = await db.getAll();

			await db.setTagRank('Horror', [id]);

			const [item] = await db.getAll();
			expect(item.queue_tags?.Horror?.rank).toBeUndefined();
			expect(item.updated_at).toBe(before);
		});
	});

	it('removes an item by id', async () => {
		await db.addItem(makeItem());
		const [{ id }] = await db.getAll();
		await db.removeItem(id);
		expect(await db.getAll()).toEqual([]);
	});

	it('removeItem is a no-op for an id that does not exist', async () => {
		await expect(db.removeItem(999)).resolves.toBeUndefined();
	});

	it('sets and clears watched_at', async () => {
		await db.addItem(makeItem());
		const [{ id }] = await db.getAll();

		await db.setWatched(id, true);
		let item = (await db.getAll())[0];
		expect(item.watched_at).not.toBeNull();

		await db.setWatched(id, false);
		item = (await db.getAll())[0];
		expect(item.watched_at).toBeNull();
	});

	it('stamps when the watched state changed, in both directions (#342)', async () => {
		await db.addItem(makeItem());
		const [{ id }] = await db.getAll();
		expect((await db.getAll())[0].watched_state_at).toBeUndefined();

		await db.setWatched(id, true);
		let item = (await db.getAll())[0];
		expect(item.watched_state_at).toBe(item.watched_at);

		// An unwatch has no watched_at, so the stamp is the only record of when.
		await new Promise((r) => setTimeout(r, 5));
		await db.setWatched(id, false);
		item = (await db.getAll())[0];
		expect(item.watched_at).toBeNull();
		expect(item.watched_state_at).toBeDefined();
		expect(item.watched_state_at! > '2000-01-01').toBe(true);
		expect(item.watched_state_at).toBe(item.updated_at);
	});

	it('carries a given watched timestamp into the stamp (#342)', async () => {
		await db.addItem(makeItem());
		const [{ id }] = await db.getAll();
		const at = '2026-03-04T05:06:07.000Z';

		await db.setWatched(id, true, at);

		const item = (await db.getAll())[0];
		expect(item.watched_at).toBe(at);
		expect(item.watched_state_at).toBe(at);
	});

	it('stamps when the season list changed, and leaves the watched stamp alone (#342)', async () => {
		await db.addItem(makeItem({ media_type: 'tv' }));
		const [{ id }] = await db.getAll();

		await db.updateShowProgress(id, [1]);
		const item = (await db.getAll())[0];

		expect(item.watched_seasons_at).toBe(item.updated_at);
		expect(item.watched_state_at).toBeUndefined();
	});

	it('updates show progress', async () => {
		await db.addItem(makeItem({ media_type: 'tv' }));
		const [{ id }] = await db.getAll();
		await db.updateShowProgress(id, [1, 2]);
		const item = (await db.getAll())[0];
		expect(item.watched_seasons).toEqual([1, 2]);
	});

	describe('episode position (#134)', () => {
		it('sets and clears it, and a write that changes nothing does not touch updated_at', async () => {
			await db.addItem(makeItem({ media_type: 'tv' }));
			const [{ id }] = await db.getAll();

			await db.setEpisodeProgress(id, 2, 5);
			let item = (await db.getAll())[0];
			expect([item.current_season, item.current_episode]).toEqual([2, 5]);

			// The same position again is a no-op, so it can't win a future sync merge.
			const stamp = item.updated_at;
			await db.setEpisodeProgress(id, 2, 5);
			expect((await db.getAll())[0].updated_at).toBe(stamp);

			await db.setEpisodeProgress(id, null, null);
			item = (await db.getAll())[0];
			expect(item.current_season).toBeUndefined();
			expect(item.current_episode).toBeUndefined();

			// Clearing what isn't there is a no-op too.
			const cleared = item.updated_at;
			await db.setEpisodeProgress(id, null, null);
			expect((await db.getAll())[0].updated_at).toBe(cleared);
		});

		it('stamps every change, a clear included, and takes the stamp it is given', async () => {
			await db.addItem(makeItem({ media_type: 'tv' }));
			const [{ id }] = await db.getAll();
			expect((await db.getAll())[0].current_episode_at).toBeUndefined();

			await db.setEpisodeProgress(id, 2, 5);
			const set = (await db.getAll())[0].current_episode_at;
			expect(set).toBeDefined();

			// A clear is a change that has a time of its own: it is how "stepped back" wins.
			await db.setEpisodeProgress(id, null, null);
			const cleared = (await db.getAll())[0].current_episode_at;
			expect(cleared! >= set!).toBe(true);

			// One taken from a shared list keeps that list's stamp, so nobody re-wins by copying.
			await db.setEpisodeProgress(id, 1, 2, '2026-01-01T00:00:00.000Z');
			expect((await db.getAll())[0].current_episode_at).toBe('2026-01-01T00:00:00.000Z');
		});

		it('a write that changes nothing keeps its stamp', async () => {
			await db.addItem(makeItem({ media_type: 'tv' }));
			const [{ id }] = await db.getAll();
			await db.setEpisodeProgress(id, 2, 5, '2026-01-01T00:00:00.000Z');
			await db.setEpisodeProgress(id, 2, 5);
			expect((await db.getAll())[0].current_episode_at).toBe('2026-01-01T00:00:00.000Z');
		});

		it('ticking the season you are in clears the position with a stamp of its own', async () => {
			await db.addItem(makeItem({ media_type: 'tv' }));
			const [{ id }] = await db.getAll();
			await db.setEpisodeProgress(id, 2, 5, '2026-01-01T00:00:00.000Z');

			await db.updateShowProgress(id, [2], '2026-02-01T00:00:00.000Z');
			const item = (await db.getAll())[0];
			expect(item.current_season).toBeUndefined();
			expect(item.current_episode_at).toBe('2026-02-01T00:00:00.000Z');
		});

		it('ticking the season you are partway through clears the position; ticking another keeps it', async () => {
			await db.addItem(makeItem({ media_type: 'tv' }));
			const [{ id }] = await db.getAll();
			await db.setEpisodeProgress(id, 2, 5);

			await db.updateShowProgress(id, [1]);
			let item = (await db.getAll())[0];
			expect([item.current_season, item.current_episode]).toEqual([2, 5]);

			await db.updateShowProgress(id, [1, 2]);
			item = (await db.getAll())[0];
			expect(item.current_season).toBeUndefined();
			expect(item.current_episode).toBeUndefined();
		});

		it('unticking a season does not bring a cleared position back', async () => {
			await db.addItem(makeItem({ media_type: 'tv' }));
			const [{ id }] = await db.getAll();
			await db.setEpisodeProgress(id, 1, 3);
			await db.updateShowProgress(id, [1]);
			await db.updateShowProgress(id, []);
			expect((await db.getAll())[0].current_episode).toBeUndefined();
		});

		it('rejects an id that does not exist', async () => {
			await expect(db.setEpisodeProgress(999, 1, 1)).rejects.toThrow('Item with id 999 not found');
		});
	});

	it('replaceAll clears existing items and inserts the given ones', async () => {
		await db.addItem(makeItem({ title: 'Old' }));
		const replacement: WatchlistItem = {
			id: 99,
			tmdb_id: 5,
			media_type: 'movie',
			title: 'New',
			poster_path: null,
			overview: null,
			providers: [],
			runtime_minutes: 90,
			seasons: [],
			watched_seasons: [],
			added_at: new Date().toISOString(),
			watched_at: null
		};
		await db.replaceAll([replacement]);
		const all = await db.getAll();
		expect(all).toHaveLength(1);
		expect(all[0].title).toBe('New');
	});

	it('rejects setWatched when id does not exist', async () => {
		await expect(db.setWatched(999, true)).rejects.toThrow('Item with id 999 not found');
	});

	it('rejects updateShowProgress when id does not exist', async () => {
		await expect(db.updateShowProgress(999, [1, 2])).rejects.toThrow('Item with id 999 not found');
	});

	it('rejects setQueueTag when id does not exist', async () => {
		await expect(db.setQueueTag(999, 'Favorites')).rejects.toThrow('Item with id 999 not found');
	});

	it('rejects setNote when id does not exist', async () => {
		await expect(db.setNote(999, 'hello')).rejects.toThrow('Item with id 999 not found');
	});

	it('sets, updates, and clears a note', async () => {
		await db.addItem(makeItem());
		const [{ id }] = await db.getAll();

		await db.setNote(id, 'watch with the group');
		expect((await db.getAll())[0].notes).toBe('watch with the group');

		await db.setNote(id, null);
		expect((await db.getAll())[0].notes).toBeUndefined();
	});

	it('marks and unmarks a title as on the media server', async () => {
		await db.addItem(makeItem());
		const [{ id }] = await db.getAll();

		await db.setInLibrary(id, true);
		const marked = (await db.getAll())[0];
		expect(marked.in_library_at).toEqual(expect.any(String));

		// A repeat mark keeps the original date and doesn't bump updated_at.
		await db.setInLibrary(id, true);
		const again = (await db.getAll())[0];
		expect(again.in_library_at).toBe(marked.in_library_at);
		expect(again.updated_at).toBe(marked.updated_at);

		await db.setInLibrary(id, false);
		expect((await db.getAll())[0].in_library_at).toBeNull();
	});

	it('caps a note at NOTE_MAX_LENGTH', async () => {
		await db.addItem(makeItem());
		const [{ id }] = await db.getAll();

		await db.setNote(id, 'x'.repeat(db.NOTE_MAX_LENGTH + 500));
		expect((await db.getAll())[0].notes).toHaveLength(db.NOTE_MAX_LENGTH);
	});

	it('stamps updated_at on add', async () => {
		await db.addItem(makeItem());
		const item = (await db.getAll())[0];
		expect(typeof item.updated_at).toBe('string');
	});

	it('bumps updated_at on setWatched, updateShowProgress, and setQueueTag', async () => {
		await db.addItem(makeItem({ media_type: 'tv' }));
		const [{ id }] = await db.getAll();

		await db.setWatched(id, true);
		let item = (await db.getAll())[0];
		expect(typeof item.updated_at).toBe('string');

		await db.updateShowProgress(id, [1]);
		item = (await db.getAll())[0];
		expect(typeof item.updated_at).toBe('string');

		await db.setQueueTag(id, 'Favorites');
		item = (await db.getAll())[0];
		expect(typeof item.updated_at).toBe('string');

		await db.setNote(id, 'a note');
		item = (await db.getAll())[0];
		expect(typeof item.updated_at).toBe('string');
	});

	it('does not stamp updated_at from patchProviders', async () => {
		await db.addItem(makeItem());
		const [{ id, updated_at: original }] = await db.getAll();
		await db.patchProviders(id, [], false, null);
		const item = (await db.getAll())[0];
		expect(item.updated_at).toBe(original);
	});

	it('patchProviders persists providers, rentable, release, and the optional fields', async () => {
		await db.addItem(makeItem({ media_type: 'tv' }));
		const [{ id }] = await db.getAll();
		const providers: Provider[] = [
			{ provider_id: 8, provider_name: 'Netflix', logo_path: '/n.png' }
		];
		const release = {
			theatrical_date: null,
			digital_date: '2026-06-01'
		} as WatchlistItem['release'];
		const seasons = [{ season_number: 1, episode_count: 8, name: 'S1', runtime_minutes: 240 }];

		await db.patchProviders(
			id,
			providers,
			true,
			release,
			seasons,
			240,
			['Drama'],
			[{ name: 'Actor', character: 'Lead', profile_path: null, id: 42 }],
			'Director Name',
			7,
			'Creator Name',
			'tt0111161',
			'/backdrop.jpg'
		);

		const item = (await db.getAll())[0];
		expect(item.providers).toEqual(providers);
		expect(item.rentable).toBe(true);
		expect(item.release).toEqual(release);
		expect(item.seasons).toEqual(seasons);
		expect(item.runtime_minutes).toBe(240);
		expect(item.genres).toEqual(['Drama']);
		expect(item.cast).toEqual([{ name: 'Actor', character: 'Lead', profile_path: null, id: 42 }]);
		expect(item.director).toBe('Director Name');
		expect(item.director_id).toBe(7);
		expect(item.creator).toBe('Creator Name');
		expect(item.backdrop_path).toBe('/backdrop.jpg');
		expect(item.imdb_id).toBe('tt0111161');
	});

	it('patchProviders leaves seasons/runtime untouched when not provided', async () => {
		await db.addItem(makeItem({ media_type: 'tv', runtime_minutes: 100 }));
		const [{ id }] = await db.getAll();
		await db.updateShowProgress(id, []); // no-op, just to have a stable baseline
		await db.patchProviders(id, [], false, null, [], null);
		const item = (await db.getAll())[0];
		expect(item.seasons).toEqual([]);
		expect(item.runtime_minutes).toBe(100);
	});

	it('rejects patchProviders when id does not exist', async () => {
		await expect(db.patchProviders(999, [], false, null)).rejects.toThrow(
			'Item with id 999 not found'
		);
	});
});

describe('db: soft-delete tombstones', () => {
	it('removeItem sets deleted_at and updated_at instead of deleting the row', async () => {
		await db.addItem(makeItem({ title: 'Arrival' }));
		const [{ id }] = await db.getAll();

		await db.removeItem(id);

		const all = await db.getAllIncludingDeleted();
		expect(all).toHaveLength(1);
		expect(all[0].title).toBe('Arrival');
		expect(typeof all[0].deleted_at).toBe('string');
		expect(typeof all[0].updated_at).toBe('string');
	});

	it('getAll() excludes tombstoned items', async () => {
		await db.addItem(makeItem({ title: 'Arrival' }));
		const [{ id }] = await db.getAll();
		await db.removeItem(id);

		expect(await db.getAll()).toEqual([]);
	});

	it('getAllIncludingDeleted() returns tombstoned items alongside live ones', async () => {
		await db.addItem(makeItem({ tmdb_id: 1, title: 'Live' }));
		await db.addItem(makeItem({ tmdb_id: 2, title: 'Deleted' }));
		const all = await db.getAll();
		const toDelete = all.find((i) => i.title === 'Deleted')!;
		await db.removeItem(toDelete.id);

		const everything = await db.getAllIncludingDeleted();
		expect(everything).toHaveLength(2);
		expect(everything.map((i) => i.title).sort()).toEqual(['Deleted', 'Live']);
	});

	it('gcTombstones removes tombstones older than the 90-day horizon', async () => {
		await db.addItem(makeItem({ title: 'Old deletion' }));
		const [{ id }] = await db.getAll();
		await db.removeItem(id);

		const ninetyOneDaysLater = new Date(Date.now() + 91 * 24 * 60 * 60 * 1000);
		const removed = await db.gcTombstones(ninetyOneDaysLater);

		expect(removed).toBe(1);
		expect(await db.getAllIncludingDeleted()).toEqual([]);
	});

	it('gcTombstones leaves tombstones within the horizon alone', async () => {
		await db.addItem(makeItem({ title: 'Recent deletion' }));
		const [{ id }] = await db.getAll();
		await db.removeItem(id);

		const oneDayLater = new Date(Date.now() + 24 * 60 * 60 * 1000);
		const removed = await db.gcTombstones(oneDayLater);

		expect(removed).toBe(0);
		expect(await db.getAllIncludingDeleted()).toHaveLength(1);
	});

	it('gcTombstones leaves live items alone', async () => {
		await db.addItem(makeItem({ title: 'Still here' }));

		const farFuture = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
		const removed = await db.gcTombstones(farFuture);

		expect(removed).toBe(0);
		expect(await db.getAll()).toHaveLength(1);
	});

	// A removed title's [tmdb_id, media_type] slot is still occupied by its
	// tombstone, so a plain re-add collides on the unique index exactly like a
	// live duplicate would — addItem alone can't tell the two apart, which is
	// why this stays a ConstraintError rather than silently reviving. Callers
	// are expected to inspect the collision via getItemByTmdbId and call
	// reviveItem themselves (see add-actions.ts/queue-actions.ts).
	it('addItem still rejects when the collision is a tombstone, not a live duplicate', async () => {
		await db.addItem(makeItem({ tmdb_id: 1, media_type: 'movie' }));
		const [{ id }] = await db.getAll();
		await db.removeItem(id);

		await expect(db.addItem(makeItem({ tmdb_id: 1, media_type: 'movie' }))).rejects.toThrow();
	});

	describe('restoreItem (#345)', () => {
		it('brings a removed row back as it was, keeping its note, lists, place and progress', async () => {
			await db.addItem(
				makeItem({
					tmdb_id: 1,
					media_type: 'movie',
					queue_tags: { Horror: { at: '2024-01-01T00:00:00.000Z', rank: 2 } },
					notes: 'watch with the lights off',
					watched_seasons: [1]
				})
			);
			const [{ id }] = await db.getAll();
			await db.setWatched(id, true);
			const before = (await db.getAll())[0];
			await db.removeItem(id);

			expect(await db.restoreItem(id)).toBe(true);

			const [back] = await db.getAll();
			expect(back.deleted_at).toBeNull();
			expect(back.notes).toBe('watch with the lights off');
			expect(back.queue_tags).toEqual(before.queue_tags);
			expect(back.watched_at).toBe(before.watched_at);
			expect(back.watched_seasons).toEqual([1]);
			expect(back.sort_order).toBe(before.sort_order);
		});

		it('is stamped now, so it beats the removed copy in a sync merge', async () => {
			await db.addItem(makeItem({ tmdb_id: 1, media_type: 'movie' }));
			const [{ id }] = await db.getAll();
			await db.removeItem(id);
			const removed = (await db.getAllIncludingDeleted())[0];
			await new Promise((r) => setTimeout(r, 3));

			await db.restoreItem(id);

			expect((await db.getAll())[0].updated_at! > removed.updated_at!).toBe(true);
		});

		it('says no, and writes nothing, for a row that is not removed or is not there', async () => {
			await db.addItem(makeItem({ tmdb_id: 1, media_type: 'movie' }));
			const [{ id, updated_at }] = await db.getAll();

			expect(await db.restoreItem(id)).toBe(false);
			expect((await db.getAll())[0].updated_at).toBe(updated_at);
			expect(await db.restoreItem(9999)).toBe(false);
		});
	});

	describe('reviveItem', () => {
		it("clears the tombstone and reuses the row's existing id", async () => {
			await db.addItem(makeItem({ tmdb_id: 1, media_type: 'movie', title: 'Arrival' }));
			const [{ id }] = await db.getAll();
			await db.removeItem(id);

			const revived = await db.reviveItem(id, makeItem({ tmdb_id: 1, media_type: 'movie' }));

			expect(revived.id).toBe(id);
			expect(revived.deleted_at).toBeFalsy();
			const all = await db.getAll();
			expect(all).toHaveLength(1);
			expect(all[0].id).toBe(id);
			expect(all[0].deleted_at).toBeFalsy();
		});

		it('bumps updated_at so the revival outraces the tombstone in a sync LWW merge', async () => {
			await db.addItem(makeItem({ tmdb_id: 1, media_type: 'movie' }));
			const [{ id }] = await db.getAll();
			await db.removeItem(id);
			const tombstoned = (await db.getAllIncludingDeleted())[0];

			const revived = await db.reviveItem(id, makeItem({ tmdb_id: 1, media_type: 'movie' }));

			expect(typeof revived.updated_at).toBe('string');
			expect(revived.updated_at! >= tombstoned.updated_at!).toBe(true);
		});

		it('treats the revival as a fresh add, not a merge with the tombstoned state', async () => {
			await db.addItem(
				makeItem({
					tmdb_id: 1,
					media_type: 'movie',
					queue_tags: { Horror: { at: '2024-01-01T00:00:00.000Z' } },
					notes: 'watch with the lights off',
					watched_seasons: [1]
				})
			);
			const [{ id }] = await db.getAll();
			await db.setWatched(id, true);
			await db.removeItem(id);

			const revived = await db.reviveItem(
				id,
				makeItem({ tmdb_id: 1, media_type: 'movie', watched_seasons: [] })
			);

			expect(revived.watched_at).toBeNull();
			expect(revived.watched_seasons).toEqual([]);
			expect(revived.notes).toBeUndefined();
			expect(revived.queue_tags).toBeUndefined();
		});

		it('lands the revived item at the end of custom Rank order, like a brand-new add', async () => {
			await db.addItem(makeItem({ tmdb_id: 1, media_type: 'movie', title: 'A' }));
			const [{ id }] = await db.getAll();
			await db.removeItem(id);
			await db.addItem(makeItem({ tmdb_id: 2, media_type: 'movie', title: 'B' }));

			const revived = await db.reviveItem(id, makeItem({ tmdb_id: 1, media_type: 'movie' }));

			const b = (await db.getAll()).find((i) => i.title === 'B')!;
			expect(revived.sort_order).toBeGreaterThan(b.sort_order!);
		});
	});
});

describe('db: collection tag bulk updates', () => {
	const AT = '2024-01-01T00:00:00.000Z';

	it('renameCollectionTag updates matching non-deleted items and bumps updated_at', async () => {
		await db.addItem(makeItem({ tmdb_id: 1, title: 'A', queue_tags: { Action: { at: AT } } }));
		await db.addItem(makeItem({ tmdb_id: 2, title: 'B', queue_tags: { Drama: { at: AT } } }));

		await db.renameCollectionTag('Action', 'Thrillers');

		const after = await db.getAll();
		const a = after.find((i) => i.title === 'A')!;
		expect(a.queue_tags?.Thrillers?.deleted).toBeUndefined();
		expect(a.queue_tags?.Action?.deleted).toBe(true);
		expect(after.find((i) => i.title === 'B')!.queue_tags?.Drama?.deleted).toBeUndefined();
		expect(typeof a.updated_at).toBe('string');
	});

	it('renameCollectionTag does not touch tombstoned items', async () => {
		await db.addItem(
			makeItem({ tmdb_id: 1, title: 'Deleted', queue_tags: { Action: { at: AT } } })
		);
		const [{ id }] = await db.getAll();
		await db.removeItem(id);

		await db.renameCollectionTag('Action', 'Thrillers');

		const tombstone = (await db.getAllIncludingDeleted())[0];
		expect(tombstone.queue_tags?.Action?.deleted).toBeUndefined();
		expect(tombstone.queue_tags?.Thrillers).toBeUndefined();
	});

	it('renameCollectionTag preserves tombstones sitting in the store', async () => {
		await db.addItem(makeItem({ tmdb_id: 1, title: 'Live', queue_tags: { Action: { at: AT } } }));
		await db.addItem(makeItem({ tmdb_id: 2, title: 'Deleted' }));
		const all = await db.getAll();
		await db.removeItem(all.find((i) => i.title === 'Deleted')!.id);

		await db.renameCollectionTag('Action', 'Thrillers');

		expect(await db.getAllIncludingDeleted()).toHaveLength(2);
	});

	it('clearCollectionTag clears matching non-deleted items', async () => {
		await db.addItem(makeItem({ tmdb_id: 1, title: 'A', queue_tags: { Action: { at: AT } } }));
		await db.addItem(makeItem({ tmdb_id: 2, title: 'B', queue_tags: { Drama: { at: AT } } }));

		await db.clearCollectionTag('Action');

		const after = await db.getAll();
		expect(after.find((i) => i.title === 'A')!.queue_tags?.Action?.deleted).toBe(true);
		expect(after.find((i) => i.title === 'B')!.queue_tags?.Drama?.deleted).toBeUndefined();
	});

	it('clearCollectionTag preserves tombstones sitting in the store', async () => {
		await db.addItem(makeItem({ tmdb_id: 1, title: 'Live', queue_tags: { Action: { at: AT } } }));
		await db.addItem(
			makeItem({ tmdb_id: 2, title: 'Deleted', queue_tags: { Action: { at: AT } } })
		);
		const all = await db.getAll();
		await db.removeItem(all.find((i) => i.title === 'Deleted')!.id);

		await db.clearCollectionTag('Action');

		expect(await db.getAllIncludingDeleted()).toHaveLength(2);
	});

	// #274 — one row per title again, so a bulk rename/clear can no longer
	// collide with a *different* row the way it briefly could under #221's
	// per-list uniqueness. The only related case left is a single row that
	// already independently carries both the old and new tag at once.
	it('renameCollectionTag leaves an already-active target tag alone rather than overwriting it', async () => {
		await db.addItem(
			makeItem({
				tmdb_id: 1,
				title: 'Both',
				queue_tags: {
					Action: { at: AT, rank: 1 },
					Thrillers: { at: AT, rank: 9 }
				}
			})
		);

		await db.renameCollectionTag('Action', 'Thrillers');

		const [item] = await db.getAll();
		expect(item.queue_tags?.Action?.deleted).toBe(true);
		// Thrillers' own existing entry (rank 9) survives untouched — Action's
		// rank (1) is not clobbered onto it.
		expect(item.queue_tags?.Thrillers).toMatchObject({ rank: 9 });
		expect(item.queue_tags?.Thrillers?.deleted).toBeUndefined();
	});
});

describe('db: custom sort order (#216)', () => {
	it('assigns each new item a later sort_order than the last', async () => {
		await db.addItem(makeItem({ tmdb_id: 1, title: 'A' }));
		await db.addItem(makeItem({ tmdb_id: 2, title: 'B' }));
		await db.addItem(makeItem({ tmdb_id: 3, title: 'C' }));

		const all = await db.getAll();
		const a = all.find((i) => i.title === 'A')!;
		const b = all.find((i) => i.title === 'B')!;
		const c = all.find((i) => i.title === 'C')!;
		expect(a.sort_order).toBeLessThan(b.sort_order!);
		expect(b.sort_order).toBeLessThan(c.sort_order!);
	});

	it('setSortOrder renumbers the given ids to match their array position', async () => {
		await db.addItem(makeItem({ tmdb_id: 1, title: 'A' }));
		await db.addItem(makeItem({ tmdb_id: 2, title: 'B' }));
		await db.addItem(makeItem({ tmdb_id: 3, title: 'C' }));
		const [a, b, c] = await db.getAll();

		await db.setSortOrder([c.id, a.id, b.id]);

		const after = await db.getAll();
		expect(after.find((i) => i.id === c.id)!.sort_order).toBe(0);
		expect(after.find((i) => i.id === a.id)!.sort_order).toBe(1);
		expect(after.find((i) => i.id === b.id)!.sort_order).toBe(2);
	});

	it('setSortOrder bumps updated_at on every reordered item', async () => {
		await db.addItem(makeItem({ tmdb_id: 1, title: 'A' }));
		const [a] = await db.getAll();

		await db.setSortOrder([a.id]);

		expect(typeof (await db.getAll())[0].updated_at).toBe('string');
	});

	it('setSortOrder leaves ids outside the list untouched', async () => {
		await db.addItem(makeItem({ tmdb_id: 1, title: 'A' }));
		await db.addItem(makeItem({ tmdb_id: 2, title: 'B' }));
		const [a, b] = await db.getAll();

		await db.setSortOrder([a.id]);

		expect((await db.getAll()).find((i) => i.id === b.id)!.sort_order).toBe(b.sort_order);
	});
});

describe('db: meta store', () => {
	it('returns undefined for an unset key', async () => {
		expect(await db.getMeta('nope')).toBeUndefined();
	});

	it('sets and gets a value', async () => {
		await db.setMeta('cursor', '42');
		expect(await db.getMeta('cursor')).toBe('42');
	});

	it('getDeviceId generates and persists a stable id', async () => {
		const first = await db.getDeviceId();
		const second = await db.getDeviceId();
		expect(first).toBe(second);
		expect(typeof first).toBe('string');
		expect(first.length).toBeGreaterThan(0);
	});
});

describe('db: services (subscribed providers)', () => {
	const netflix: Provider = { provider_id: 8, provider_name: 'Netflix', logo_path: '/n.png' };
	const hulu: Provider = { provider_id: 15, provider_name: 'Hulu', logo_path: '/h.png' };

	it('starts with no subscribed services', async () => {
		expect(await db.getServices()).toEqual([]);
	});

	it('toggleService adds a service the first time and reports true', async () => {
		const nowSubscribed = await db.toggleService(netflix);
		expect(nowSubscribed).toBe(true);
		expect(await db.getServices()).toEqual([netflix]);
	});

	it('toggleService removes an already-subscribed service and reports false', async () => {
		await db.toggleService(netflix);
		const nowSubscribed = await db.toggleService(netflix);
		expect(nowSubscribed).toBe(false);
		expect(await db.getServices()).toEqual([]);
	});

	it('tracks multiple subscribed services independently', async () => {
		await db.toggleService(netflix);
		await db.toggleService(hulu);
		const services = await db.getServices();
		expect(services.map((s) => s.provider_id).sort((a, b) => a - b)).toEqual([8, 15]);
	});

	it('setServices replaces the whole set', async () => {
		await db.toggleService(netflix);
		await db.setServices([hulu]);
		expect(await db.getServices()).toEqual([hulu]);
	});
});
