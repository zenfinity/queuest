// Your own activity log (#344): what you did to your queue and your lists, kept
// on this device and carried to your others by personal sync. (A shared list's
// log is a different thing: it lives in the list's blob, where every member
// can read it, see collection-sync.ts.)
//
// It is stored in the IndexedDB `meta` store, not in the item rows, and synced as
// a top-level `activity` key beside `mediaServer` (sync.ts). Every device holds
// the whole log and unions what it pulls into it, so an older build that
// re-pushes the snapshot without the key only removes it from the server until
// the next device that has it pushes again: nothing is lost, and unlike a
// shared list this needs no format guard.
//
// Logging is a side effect of something the person did, and it must never be the
// reason that thing fails, so nothing here throws and callers don't await it
// for correctness.
import { getMeta, setMeta, deleteMeta, nowIso } from './db';
import { makeEntry, mergeActivity, parseActivity, type ActivityEntry } from './activity';

const KEY = 'activity_log';

/** What happened, before it has an id or a time. */
export type ActivityInput = Omit<ActivityEntry, 'id' | 'at'>;

// Reads and writes are one-at-a-time: a bulk action records many entries in a
// row, and two read-modify-writes in flight would each start from the same log
// and the later write would drop the earlier one's entries.
let queue: Promise<unknown> = Promise.resolve();

function exclusive<T>(job: () => Promise<T>): Promise<T> {
	const run = queue.then(job, job);
	queue = run.catch(() => {});
	return run;
}

async function load(): Promise<ActivityEntry[]> {
	const raw = await getMeta(KEY);
	if (!raw) return [];
	try {
		return parseActivity(JSON.parse(raw));
	} catch {
		return [];
	}
}

/** This device's log, newest first. Empty if it can't be read. */
export async function readPersonalActivity(): Promise<ActivityEntry[]> {
	try {
		return await exclusive(load);
	} catch {
		return [];
	}
}

/**
 * Adds entries to the log, trimming it to its limits. Resolves when written;
 * never rejects.
 */
export async function recordActivity(inputs: ActivityInput[]): Promise<void> {
	if (inputs.length === 0) return;
	try {
		await exclusive(async () => {
			const at = nowIso();
			const added = inputs.map((input) => makeEntry(input, at));
			const merged = mergeActivity([added, await load()]);
			await setMeta(KEY, JSON.stringify(merged));
		});
	} catch {
		// A log that can't be written is not worth interrupting what was done.
	}
}

/**
 * Merges a log pulled from another device into this one and keeps the result.
 * Returns what to push back: everything this device now knows, within limits.
 */
export async function mergeRemoteActivity(remote: ActivityEntry[]): Promise<ActivityEntry[]> {
	return exclusive(async () => {
		const local = await load();
		const merged = mergeActivity([local, remote]);
		// Only write when the remote brought something, so a settled sync doesn't
		// rewrite the log every time.
		if (merged.length !== local.length || merged.some((e, i) => e.id !== local[i]?.id)) {
			await setMeta(KEY, JSON.stringify(merged));
		}
		return merged;
	});
}

/** Drops the log from this device (Delete everything). */
export async function clearPersonalActivity(): Promise<void> {
	try {
		await exclusive(() => deleteMeta(KEY));
	} catch {
		// Nothing to clear is fine.
	}
}
