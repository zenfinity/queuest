import type { ImportFormat, ImportRow } from './import';
import { soloTagMap, type WatchlistItem } from './types';
import {
	addItem,
	addQueueTag,
	getItemByTmdbId,
	nowIso,
	replaceAll,
	reviveItem,
	setServices
} from './db';
import { decrypt } from './crypto';
import { deserializeAppState } from './app-state';
import { setQueueName, setQueueColor } from './queue-colors';
import { parseImportCSV } from './import';
import { saveBudgetPrefs } from './progress';
import { throwIfNotOk, isConstraintError } from './http';
import { addItemsToSharedCollection, type SharedCollection } from './collection-actions';
import { recordActivity } from './activity-log';

export interface ImportActionDeps {
	setImporting: (importing: boolean) => void;
	setImportTotal: (total: number) => void;
	setImportDone: (done: number) => void;
	setImportAdded: (added: number) => void;
	setImportError: (error: string) => void;
	setMissedTitles: (titles: string[]) => void;
	setImportDoneOnce: (done: boolean) => void;
}

export interface RestoreDeps extends ImportActionDeps {
	setThemeDark: (dark: boolean) => void;
}

export type ImportTarget = { tag: string } | { collection: SharedCollection };

const BATCH = 10;

export async function importRows(
	rows: ImportRow[],
	deps: ImportActionDeps,
	target?: ImportTarget
): Promise<void> {
	if (!rows.length) return;
	deps.setImporting(true);
	deps.setImportError('');
	deps.setImportTotal(rows.length);
	let importDone = 0;
	let importAdded = 0;
	let missedTitles: string[] = [];
	const queueTag = target && 'tag' in target ? target.tag : undefined;
	// Collected only for a shared destination, and pushed once at the end in
	// a single pull-merge-push rather than one round trip per row.
	const addedForSharedPush: WatchlistItem[] = [];

	try {
		for (let i = 0; i < rows.length; i += BATCH) {
			const batch = rows.slice(i, i + BATCH);
			const res = await fetch('/api/import-search', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(batch)
			});
			await throwIfNotOk(res);
			const matched = (await res.json()) as Array<{
				title: string;
				result: Omit<WatchlistItem, 'id' | 'added_at' | 'watched_at'> | null;
			}>;
			for (const { title, result } of matched) {
				if (result) {
					const payload = { ...result, queue_tags: soloTagMap(queueTag, nowIso()) };
					try {
						const created = await addItem(payload);
						importAdded++;
						if (target && 'collection' in target) addedForSharedPush.push(created);
					} catch (e) {
						if (!isConstraintError(e)) throw e;
						// #274 — identity is global again, so a collision means
						// "already in the queue somewhere," not "already in this
						// exact list" the way it did under #221's per-list
						// uniqueness. Additively tag the existing row and still
						// queue it for the shared push, rather than leaving this
						// import's actual target (the list, or the shared
						// collection) silently unfulfilled for a title that
						// happened to already be queued.
						//
						// A tombstoned row (previously removed) still occupies the
						// unique index slot, so the collision only means "was
						// queued," not "still is" — revive it rather than counting
						// a title as imported that never actually landed (see
						// reviveItem in db.ts).
						const existing = await getItemByTmdbId(result.tmdb_id, result.media_type);
						if (existing?.deleted_at) {
							const revived = await reviveItem(existing.id, payload);
							if (target && 'collection' in target) addedForSharedPush.push(revived);
						} else if (existing) {
							if (queueTag) await addQueueTag(existing.id, queueTag);
							if (target && 'collection' in target) addedForSharedPush.push(existing);
						}
						importAdded++;
					}
				} else {
					missedTitles = [...missedTitles, title];
				}
				importDone++;
				deps.setImportDone(importDone);
			}
		}

		if (target && 'collection' in target && addedForSharedPush.length > 0) {
			await addItemsToSharedCollection(target.collection, addedForSharedPush, {
				setBusy: () => {},
				setError: deps.setImportError
			});
		}

		// One entry for the lot, not one per title (#344). A shared destination
		// logs its own side from the push above.
		if (importAdded > 0 && !(target && 'collection' in target)) {
			void recordActivity([
				{ kind: 'imported', count: importAdded, ...(queueTag ? { list: queueTag } : {}) }
			]);
		}

		deps.setImportDoneOnce(true);
		deps.setMissedTitles(missedTitles);
		try {
			localStorage.setItem('sq:import-missed', JSON.stringify(missedTitles));
		} catch {
			// Best-effort localStorage write; app works fine without missed titles cache
		}
		deps.setImportAdded(importAdded);
	} catch (e) {
		deps.setImportError(e instanceof Error ? e.message : 'Import failed.');
	} finally {
		deps.setImporting(false);
	}
}

export async function replaceAllItems(items: Omit<WatchlistItem, 'id'>[]): Promise<void> {
	// deserializeAppState's item validation already fills in real added_at/
	// watched_at values when the backup has them (or sensible defaults when it
	// doesn't) — nothing to reconstruct here. Just make sure no id rides along:
	// ids are IndexedDB autoIncrement, so they're device-local and would
	// collide with (or silently shadow) whatever this device already assigned
	// to other items.
	const fullItems = items.map((item) => {
		const { id: _id, ...rest } = item as unknown as Partial<WatchlistItem>;
		return rest as Omit<WatchlistItem, 'id'>;
	});
	await replaceAll(fullItems);
}

export async function restoreBackup(
	file: File,
	passphrase: string,
	deps: RestoreDeps
): Promise<void> {
	if (!file || !passphrase) return;
	deps.setImporting(true);
	deps.setImportError('');
	try {
		const parsed = deserializeAppState(
			JSON.parse(await decrypt(await file.arrayBuffer(), passphrase))
		);

		const ops: Promise<void>[] = [replaceAllItems(parsed.items)];

		if (parsed.prefs?.theme) {
			const dark = parsed.prefs.theme === 'dark';
			deps.setThemeDark(dark);
			localStorage.setItem('sq:theme', parsed.prefs.theme);
			document.documentElement.classList.toggle('dark', dark);
		}
		if (
			typeof parsed.prefs?.weeklyHours === 'number' &&
			typeof parsed.prefs?.weeksPerMonth === 'number'
		) {
			saveBudgetPrefs(parsed.prefs.weeklyHours, parsed.prefs.weeksPerMonth);
		} else if (typeof parsed.prefs?.budget === 'number') {
			// Legacy backups only stored the derived total, not the weekly/weeks pair —
			// write sq:budget as the exact original value rather than saveBudgetPrefs'
			// weeklyHours * weeksPerMonth, which would introduce rounding drift.
			localStorage.setItem('sq:budget:weekly', JSON.stringify(Math.round(parsed.prefs.budget / 4)));
			localStorage.setItem('sq:budget:weeks', '4');
			localStorage.setItem('sq:budget', JSON.stringify(parsed.prefs.budget));
		}
		if (typeof parsed.prefs?.queueName === 'string') setQueueName(parsed.prefs.queueName);
		if (parsed.prefs?.queueColors && typeof parsed.prefs.queueColors === 'object') {
			for (const [tag, color] of Object.entries(parsed.prefs.queueColors)) {
				if (typeof color === 'string') setQueueColor(tag, color);
			}
		}
		if (typeof parsed.prefs?.sort === 'string') localStorage.setItem('sq:sort', parsed.prefs.sort);
		if (typeof parsed.prefs?.sortDir === 'string')
			localStorage.setItem('sq:sortDir', parsed.prefs.sortDir);
		if (typeof parsed.prefs?.view === 'string') localStorage.setItem('sq:view', parsed.prefs.view);
		if (typeof parsed.prefs?.cancelAlerts === 'boolean')
			localStorage.setItem('sq:cancel-alerts', parsed.prefs.cancelAlerts ? 'true' : 'false');
		if (parsed.prefs?.hints && typeof parsed.prefs.hints === 'object') {
			localStorage.setItem('sq:hints', JSON.stringify(parsed.prefs.hints));
		}

		if (parsed.services) ops.push(setServices(parsed.services));
		await Promise.all(ops);
		deps.setImportDoneOnce(true);
	} catch (e) {
		deps.setImportError(e instanceof Error ? e.message : 'Import failed.');
	} finally {
		deps.setImporting(false);
	}
}

export async function fetchCsvFromUrl(
	url: string
): Promise<{ rows: ImportRow[]; format: ImportFormat }> {
	if (!url.trim()) return { rows: [], format: 'unknown' };
	try {
		try {
			const direct = await fetch(url.trim());
			if (direct.ok) return parseImportCSV(await direct.text());
		} catch {
			// CSP and CORS may block direct fetch — fall through to server proxy
		}
		const res = await fetch('/api/import-fetch', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ url: url.trim() })
		});
		await throwIfNotOk(res);
		return parseImportCSV(await res.text());
	} catch (e) {
		throw e instanceof Error ? e : new Error('Failed to fetch URL.');
	}
}
