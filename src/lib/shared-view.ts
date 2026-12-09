// How a shared-list item is shown by code written for a queue row.
//
// A shared item (`CollectionItem`) is a queue row without an `id`, and with the
// list's own state in place of a person's: watched, seasons and the place inside
// a season are one value for the whole list (#342, #134), not the row's
// `watched_at` / `watched_seasons` / `current_*`. The cards, the runtime sums, the
// watched helpers, the detail panel and the "put this on another list" dialog all
// read a queue row, so each used to rebuild that reshaping inline: five copies,
// and a new shared field had to be added to all five (the episode place, in 1.73.0,
// was). This is the one place that does it.

import type { WatchlistItem } from './types';
import {
	effectiveSharedWatch,
	sharedEpisodeView,
	sharedSeasonList,
	type CollectionItem
} from './collection-sync';

/**
 * A numeric id for an item that has none. The panel and the card views key their
 * UI state off `item.id`; a shared item's identity is tmdb_id + media_type. The
 * id only has to be stable and never collide with a real queue id (all positive),
 * and is never stored, so a negative encoding of the identity is enough.
 */
export function sharedViewId(item: Pick<CollectionItem, 'tmdb_id' | 'media_type'>): number {
	return -(item.tmdb_id * 2 + (item.media_type === 'tv' ? 1 : 0)) - 1;
}

/** When the list's watched state was set, or null when the title isn't watched. */
export function sharedWatchedAt(item: CollectionItem): string | null {
	const w = effectiveSharedWatch(item);
	return w?.watched ? w.at : null;
}

/**
 * The item as a queue row: its details, with the list's watched state, seasons
 * and place in place of a row's own.
 *
 * `inLibraryAt` is the caller's to say because it differs by who is looking: a
 * card shows the 📀 when *any* member has the title, the panel's checkbox is the
 * viewer's own mark. `id` defaults to `sharedViewId`; the one caller that needs a
 * different stand-in id says so.
 *
 * `current_episode_at` is the list's stamp for the place, so a queue row made
 * from this (a copy into your queue, or putting it on another list) agrees with
 * the list from the moment it exists instead of being dated by its creation.
 */
export function sharedAsQueueItem(
	item: CollectionItem,
	options: { id?: number; inLibraryAt?: string | null } = {}
): WatchlistItem {
	return {
		...item,
		id: options.id ?? sharedViewId(item),
		watched_at: sharedWatchedAt(item),
		watched_seasons: sharedSeasonList(item),
		...sharedEpisodeView(item),
		...(item.shared_episode ? { current_episode_at: item.shared_episode.at } : {}),
		in_library_at: options.inLibraryAt ?? null
	};
}
