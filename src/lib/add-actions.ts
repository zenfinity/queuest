import { hasActiveTag, itemKey, soloTagMap, type SearchResult, type WatchlistItem } from './types';
import { addItem, addQueueTag, getItemByTmdbId, nowIso, reviveItem } from './db';
import { isConstraintError } from './http';
import { addItemsToSharedCollection, type SharedCollection } from './collection-actions';
import { sharedListColor } from './queue-colors';
import { recordActivity, type ActivityInput } from './activity-log';

export interface AddActionDeps {
	setAdding: (id: number, adding: boolean) => void;
	setAdded: (id: number, added: boolean) => void;
	setError: (id: number, error: string) => void;
}

async function addAndPlace(
	result: SearchResult,
	queueTag: string | undefined,
	sharedCollection: SharedCollection | undefined,
	deps: AddActionDeps
): Promise<void> {
	deps.setAdding(result.id, true);
	deps.setError(result.id, '');

	try {
		const item: Omit<WatchlistItem, 'id' | 'added_at' | 'watched_at' | 'updated_at'> = {
			tmdb_id: result.id,
			media_type: result.media_type,
			title: result.title,
			poster_path: result.poster_path,
			overview: result.overview,
			year: result.year,
			providers: result.providers,
			rentable: result.rentable,
			runtime_minutes: result.runtime_minutes,
			seasons: result.seasons,
			watched_seasons: [],
			release: result.release,
			genres: result.genres,
			cast: result.cast,
			director: result.director,
			director_id: result.director_id,
			creator: result.creator,
			imdb_id: result.imdb_id,
			backdrop_path: result.backdrop_path,
			queue_tags: soloTagMap(queueTag, nowIso())
		};

		let created: WatchlistItem;
		// What went into the queue, for the activity log (#344): the title as added,
		// or, for one already there, its new list.
		let event: ActivityInput | null = {
			kind: 'added',
			key: itemKey(item),
			title: item.title,
			...(queueTag ? { list: queueTag } : {})
		};
		try {
			created = await addItem(item);
		} catch (e) {
			if (!isConstraintError(e)) throw e;
			// #274 — identity is global again (one row per title), so a
			// collision here means "already in the queue somewhere," not
			// "already in this exact list" the way it did under #221's
			// per-list uniqueness. Additively tag the existing row rather than
			// treating the collision as fully satisfied and silently dropping
			// the list/collection this add was actually targeting.
			const existing = await getItemByTmdbId(result.id, result.media_type);
			if (!existing) {
				deps.setAdded(result.id, true);
				return;
			}
			event = null;
			if (existing.deleted_at) {
				// A previously-removed title still occupies this [tmdb_id,
				// media_type] slot as a tombstone — the ConstraintError above
				// means "was queued," not "still is." Revive it rather than
				// silently no-oping (see reviveItem's doc comment in db.ts).
				created = await reviveItem(existing.id, item);
				event = {
					kind: 'added',
					key: itemKey(item),
					title: item.title,
					...(queueTag ? { list: queueTag } : {})
				};
			} else {
				if (queueTag) await addQueueTag(existing.id, queueTag);
				if (queueTag && !hasActiveTag(existing, queueTag)) {
					event = { kind: 'tagged', key: itemKey(item), title: item.title, list: queueTag };
				}
				created = existing;
			}
		}
		if (event) void recordActivity([event]);

		if (sharedCollection) {
			// Same "blob write first" ordering promoteCollection relies on — a
			// failure here leaves the title in the personal queue rather than
			// losing it, at the cost of a retry not re-attempting the shared
			// push specifically.
			const ok = await addItemsToSharedCollection(sharedCollection, [created], {
				setBusy: () => {},
				setError: (msg) => deps.setError(result.id, msg)
			});
			if (!ok) return;
		}

		deps.setAdded(result.id, true);
	} catch (e) {
		const msg = e instanceof Error ? e.message : 'Failed to add';
		deps.setError(result.id, msg);
	} finally {
		deps.setAdding(result.id, false);
	}
}

export async function addSearchResultToQueue(
	result: SearchResult,
	deps: AddActionDeps
): Promise<void> {
	return addAndPlace(result, undefined, undefined, deps);
}

export type AddListTarget = { tag: string } | { collection: SharedCollection };

/** Whether a personal-list destination has nothing currently tagged into it —
 *  #293's "should /add's orientation copy still show?" check. */
export function isDestinationEmpty(items: WatchlistItem[], tag: string): boolean {
	return !items.some((i) => hasActiveTag(i, tag));
}

// The one-tap-away targeted version of addSearchResultToQueue — lands the
// title straight in a personal or shared list instead of the untagged queue,
// skipping the "add, then open the detail panel to assign a list" round trip.
export async function addSearchResultToList(
	result: SearchResult,
	target: AddListTarget,
	deps: AddActionDeps
): Promise<void> {
	if ('tag' in target) {
		return addAndPlace(result, target.tag, undefined, deps);
	}
	return addAndPlace(result, undefined, target.collection, deps);
}

// ── Adding from a list (#340) ─────────────────────────────────────────────
// A list's "+ Add" opens /add already aimed at it. A personal list is named by
// `?list=<name>`; a shared one by `?shared=<id>`, because a shared list's name
// can collide with a personal list's (or another shared list's). Both carry
// back the same way, so once a title is added the page can return to the list.

/** `/add` aimed at a personal list. */
export function addHrefForList(name: string): `/add?list=${string}` {
	return `/add?list=${encodeURIComponent(name)}`;
}

/** `/add` aimed at a shared list, by id. */
export function addHrefForSharedList(id: string): `/add?shared=${string}` {
	return `/add?shared=${encodeURIComponent(id)}`;
}

/** `/lists` with a personal list opened and scrolled into view. */
export function listsHrefForList(name: string): `/lists?list=${string}` {
	return `/lists?list=${encodeURIComponent(name)}`;
}

/** `/lists` with a shared list opened and scrolled into view. */
export function listsHrefForSharedList(id: string): `/lists?shared=${string}` {
	return `/lists?shared=${encodeURIComponent(id)}`;
}

/** Where /add was aimed, and what its big button should say and look like. */
export interface AddDestination {
	/** "+ Add to <label>": the list's name. */
	label: string;
	target: AddListTarget;
	/** The list's own color, or null when it has none (the button stays orange). */
	color: string | null;
	/** Where "back to the list" goes on /lists. */
	listHref: `/lists?list=${string}` | `/lists?shared=${string}`;
}

/**
 * Turns /add's `list` / `shared` params into a destination, or null for plain
 * "add to my queue". A `shared` param that doesn't match a list you can see
 * (you left it, it was deleted, you're signed out, or the lists haven't
 * loaded yet) resolves to null rather than falling back to `list`: adding
 * to the wrong place is worse than adding to the queue.
 */
export function resolveAddDestination(
	params: { list: string | null; shared: string | null },
	known: {
		sharedCollections: SharedCollection[];
		queueColors: Record<string, string>;
		sharedListColors: Record<string, string>;
	}
): AddDestination | null {
	if (params.shared) {
		const collection = known.sharedCollections.find((c) => c.id === params.shared);
		if (!collection) return null;
		return {
			label: collection.name,
			target: { collection },
			color: known.sharedListColors[collection.id] ?? sharedListColor(collection),
			listHref: listsHrefForSharedList(collection.id)
		};
	}
	if (params.list) {
		return {
			label: params.list,
			target: { tag: params.list },
			color: known.queueColors[params.list] ?? null,
			listHref: listsHrefForList(params.list)
		};
	}
	return null;
}

/** Whether an add went to the list /add was opened for (as opposed to the
 *  queue or some other list picked from the menu). */
export function isAddToDestination(dest: AddDestination | null, target: AddListTarget): boolean {
	if (!dest) return false;
	if ('tag' in target) return 'tag' in dest.target && dest.target.tag === target.tag;
	return 'collection' in dest.target && dest.target.collection.id === target.collection.id;
}

/**
 * Whether the Add page puts the cursor in its search field when it opens (#402).
 * Yes for every ordinary arrival: the "+ Add" button, a list's own "+ Add", a typed
 * address. No when the page opens on a search that is already in the address (the
 * results are what to look at), and no in onboarding (the setup screen comes first).
 */
export function wantsSearchFocus(url: URL): boolean {
	if (url.searchParams.has('onboarding')) return false;
	return (url.searchParams.get('q') ?? '').trim() === '';
}

/**
 * Whether following this link, from the page `from`, opens Add in a way that wants the
 * cursor in the search field: a link to this site's Add page, from some other page, that
 * `wantsSearchFocus`. A phone needs to know this inside the tap (focus-bridge.ts).
 */
export function opensAddForSearch(href: string, from: URL): boolean {
	let to: URL;
	try {
		to = new URL(href, from);
	} catch {
		return false;
	}
	if (to.origin !== from.origin || to.pathname !== '/add') return false;
	if (from.pathname === '/add') return false;
	return wantsSearchFocus(to);
}
