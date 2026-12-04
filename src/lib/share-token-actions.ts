import { soloTagMap, type ShareItem } from './types';
import { addItem, addQueueTag, getItemByTmdbId, nowIso, reviveItem } from './db';
import { getOrAssignColor } from './queue-colors';
import { isConstraintError } from './http';
import { recordActivity } from './activity-log';

/** One title skipped because it's already in the queue — `existingTag` is
 * the list it's already under, or null for the untagged personal queue. */
export interface DuplicateSkip {
	title: string;
	existingTag: string | null;
}

export interface ShareTokenActionDeps {
	setAddingAll: (adding: boolean) => void;
	setAddedCount: (count: number) => void;
	setSkips: (skips: DuplicateSkip[]) => void;
	setAddDone: (done: boolean) => void;
	setAddError: (error: string) => void;
}

export async function addAllToQueue(
	items: ShareItem[],
	queueName: string,
	deps: ShareTokenActionDeps
): Promise<void> {
	deps.setAddingAll(true);
	deps.setAddError('');
	const fallbackTag = queueName || 'Shared List';
	getOrAssignColor(fallbackTag);
	let added = 0;
	const skips: DuplicateSkip[] = [];
	const failures: string[] = [];
	try {
		for (const item of items) {
			const tag = item.queue_tag || fallbackTag;
			if (tag !== fallbackTag) getOrAssignColor(tag);
			const payload = {
				tmdb_id: item.tmdb_id,
				media_type: item.media_type,
				title: item.title,
				poster_path: item.poster_path,
				overview: null,
				providers: item.providers.map((p) => ({
					provider_id: p.provider_id,
					provider_name: p.provider_name,
					logo_path: p.logo_path
				})),
				rentable: false,
				runtime_minutes: item.runtime_minutes,
				seasons: (item.seasons ?? []).map((s) => ({
					season_number: s.season_number,
					episode_count: 0,
					name: '',
					runtime_minutes: s.runtime_minutes
				})),
				watched_seasons: [],
				release: null,
				queue_tags: soloTagMap(tag, nowIso())
			};
			try {
				await addItem(payload);
				added++;
			} catch (err) {
				if (!isConstraintError(err)) {
					const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
					console.error('addItem failed for', item.title, err);
					failures.push(`${item.title}: ${msg}`);
					continue;
				}
				// #274 — identity is global again, so a conflict here means
				// "already in the queue somewhere," not "already in this exact
				// list." Membership is additive now, so this gains the tag
				// rather than reporting a no-op skip. A tombstoned row
				// (previously removed, still occupying the index slot) means
				// "was queued," not "still is" — revive it instead of telling
				// the user it's already in their queue (see reviveItem in db.ts).
				const existing = await getItemByTmdbId(item.tmdb_id, item.media_type);
				if (existing?.deleted_at) {
					await reviveItem(existing.id, payload);
					added++;
				} else if (existing) {
					await addQueueTag(existing.id, tag);
					added++;
				} else {
					skips.push({ title: item.title, existingTag: null });
				}
			}
		}
		// One entry for the lot, not one per title (#344).
		if (added > 0) void recordActivity([{ kind: 'imported', count: added, list: fallbackTag }]);
		deps.setAddedCount(added);
		deps.setSkips(skips);
		deps.setAddDone(true);
		if (failures.length > 0) {
			deps.setAddError(failures.join('\n'));
		}
	} catch (e) {
		const msg = e instanceof Error ? e.message : 'Failed to add items';
		deps.setAddError(msg);
	} finally {
		deps.setAddingAll(false);
	}
}
