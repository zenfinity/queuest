import { loadCollectionItems, type SharedCollection } from './collection-actions';
import type { CollectionItem } from './collection-sync';
import type { SharedListRef } from './queue-actions';
import { sharedListColor } from './queue-colors';
import { titlesWithRequests } from './removal-requests';
import { itemKey } from './types';

/** What opening every shared list tells the Queue and Lists pages. */
export interface SharedMembership {
	/** For each title (by `itemKey`), the shared lists it is on: what the list chips and the detail panel show. */
	membership: Map<string, SharedListRef[]>;
	/** The lists that loaded cleanly, with their items, for `reconcileWatched`. A list that failed to load is left out. */
	loaded: { collection: SharedCollection; items: CollectionItem[] }[];
	/** For each list this account owns that loaded: how many of its titles have a removal request waiting (#376). */
	requestCounts: Record<string, number>;
}

/**
 * Opens each shared list in turn and works out which lists each title is on (#274, #287).
 * The Queue page and the Lists page both did this, each with its own copy, which had
 * already drifted (only Lists counted removal requests); each now takes what it needs
 * from the one result.
 *
 * Best-effort background work for chips and counts, so a list that can't be opened
 * (a stale key, a transient failure) is skipped quietly rather than surfaced as an
 * error banner on the whole page, and the rest still load. `colors` is each list's
 * display color by id; one it lacks falls back to the list's own.
 */
export async function loadSharedMembership(
	collections: SharedCollection[],
	colors: Record<string, string>
): Promise<SharedMembership> {
	const grouped: Record<string, SharedListRef[]> = {};
	const loaded: SharedMembership['loaded'] = [];
	const requestCounts: Record<string, number> = {};
	for (const coll of collections) {
		let failed = false;
		const { items } = await loadCollectionItems(coll, {
			setBusy: () => {},
			setError: (e) => {
				if (e) failed = true;
			}
		});
		if (!failed) {
			loaded.push({ collection: coll, items });
			if (coll.role === 'owner') requestCounts[coll.id] = titlesWithRequests(items);
		}
		const color = colors[coll.id] ?? sharedListColor(coll);
		for (const item of items) {
			(grouped[itemKey(item)] ??= []).push({ id: coll.id, name: coll.name, color });
		}
	}
	return { membership: new Map(Object.entries(grouped)), loaded, requestCounts };
}
