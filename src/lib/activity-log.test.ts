import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import {
	clearPersonalActivity,
	mergeRemoteActivity,
	readPersonalActivity,
	recordActivity
} from './activity-log';
import { ACTIVITY_MAX_ENTRIES, type ActivityEntry } from './activity';

beforeEach(async () => {
	await clearPersonalActivity();
});

describe('your own activity log (#344)', () => {
	it('starts empty', async () => {
		expect(await readPersonalActivity()).toEqual([]);
	});

	it('records what happened, newest first, each entry with an id and a time', async () => {
		await recordActivity([{ kind: 'added', key: 'movie:1', title: 'Arrival' }]);
		await new Promise((r) => setTimeout(r, 5));
		await recordActivity([
			{
				kind: 'watched',
				key: 'movie:1',
				title: 'Arrival',
				from: { watched: false },
				to: { watched: true }
			}
		]);

		const log = await readPersonalActivity();
		expect(log.map((e) => e.kind)).toEqual(['watched', 'added']);
		expect(log.every((e) => e.id && !Number.isNaN(Date.parse(e.at)))).toBe(true);
		// Your own log has no actor: it is you.
		expect(log.every((e) => e.actor === undefined)).toBe(true);
	});

	it('records nothing for nothing', async () => {
		await recordActivity([]);
		expect(await readPersonalActivity()).toEqual([]);
	});

	it('loses nothing when a bulk action records many entries at once', async () => {
		await Promise.all(
			Array.from({ length: 25 }, (_, i) =>
				recordActivity([{ kind: 'removed', key: `movie:${i + 1}`, title: `T${i}` }])
			)
		);
		expect(await readPersonalActivity()).toHaveLength(25);
	});

	it('keeps to its limit, newest first', async () => {
		const many: ActivityEntry[] = Array.from({ length: ACTIVITY_MAX_ENTRIES + 50 }, (_, i) => ({
			id: `e${i}`,
			at: new Date(Date.now() - (i + 10) * 60_000).toISOString(),
			kind: 'added',
			key: 'movie:1'
		}));
		await mergeRemoteActivity(many);
		await recordActivity([{ kind: 'added', key: 'movie:2', title: 'Newest' }]);

		const log = await readPersonalActivity();
		expect(log).toHaveLength(ACTIVITY_MAX_ENTRIES);
		expect(log[0].title).toBe('Newest');
	});

	it('merges another device’s log into this one without duplicating', async () => {
		await recordActivity([{ kind: 'added', key: 'movie:1', title: 'Mine' }]);
		const mine = (await readPersonalActivity())[0];
		const theirs: ActivityEntry = {
			id: 'theirs',
			at: new Date(Date.now() - 1000).toISOString(),
			kind: 'removed',
			key: 'movie:3'
		};

		const merged = await mergeRemoteActivity([theirs, mine]);

		expect(merged.map((e) => e.id).sort()).toEqual([mine.id, 'theirs'].sort());
		expect(await readPersonalActivity()).toEqual(merged);
	});

	it('can be cleared', async () => {
		await recordActivity([{ kind: 'added', key: 'movie:1', title: 'Arrival' }]);
		await clearPersonalActivity();
		expect(await readPersonalActivity()).toEqual([]);
	});
});
