import { activeQueueTags, hasActiveTag, itemKey, type WatchlistItem } from './types';
import { remainingRuntime, stepEpisode } from './progress';
import type { HiddenCounts } from './hidden-titles';
import {
	hiddenByState,
	toggledChange,
	watchedChange,
	watchState,
	type CaughtUpMode,
	type WatchedChange
} from './caught-up';
import type { SortKey, ServiceFilterKey } from './queue-controls.svelte';
import {
	effectiveSharedSeasons,
	effectiveSharedWatch,
	queueEpisodeFromShared,
	type CollectionItem
} from './collection-sync';
import { isConstraintError } from './http';
import { mirrorWatchedEverywhere } from './watched-mirror';
import { recordActivity, type ActivityInput } from './activity-log';
import {
	getAll,
	addItem,
	removeItem,
	setWatched,
	updateShowProgress,
	setEpisodeProgress,
	setQueueTag,
	addQueueTag,
	removeQueueTag,
	setNote,
	setInLibrary,
	setSortOrder,
	setTagRank,
	gcTombstones,
	getItemByTmdbId,
	reviveItem
} from './db';

/**
 * Callbacks the caller supplies so this module stays free of any Svelte/UI
 * state — plain functions, easy to unit test, no runes and no component
 * mounting required. `onError` messages are user-facing strings.
 */
export interface QueueActionDeps {
	setItems: (items: WatchlistItem[]) => void;
	setBusy: (id: number, busy: boolean) => void;
	setError: (message: string) => void;
}

/** One name+color pair for a list-membership chip. */
export interface Chip {
	name: string;
	color: string;
}

/** Per-item chip data for the Queue view's card/row list chips (#274 PR2) —
 *  `personal` (this device's own queue_tags, writable via DetailPanel's
 *  toggle chips) and `shared` (derived from loaded shared-collection
 *  contents, read-only display here) are kept as separate clusters rather
 *  than one flat list: a promoted personal list and its same-named shared
 *  counterpart can both be active on one item at once (promotion is
 *  additive, see collection-actions.ts's promoteCollection), and a flat
 *  mixed row would render that as two identical-looking chips. */
export interface ItemChips {
	personal: Chip[];
	shared: Chip[];
}

/** A shared list a title is in, as the chips need it. */
export interface SharedListRef {
	id: string;
	name: string;
	color: string;
}

/**
 * The list chips for one title (#274 PR2, #333): personal lists from its own
 * `queue_tags`, shared lists from what's been loaded of them. `exceptPersonal`
 * and `exceptSharedId` leave out the list the card is being shown in — a chip
 * saying "this list" inside that list is just noise. Pass `null` for a title
 * that isn't in the queue: it has no personal lists.
 */
export function buildItemChips(
	item: WatchlistItem | null,
	shared: SharedListRef[],
	queueColors: Record<string, string>,
	except: { personal?: string; sharedId?: string } = {}
): ItemChips {
	return {
		personal: (item ? activeQueueTags(item) : [])
			.filter((name) => name !== except.personal)
			.map((name) => ({ name, color: queueColors[name] ?? '#f97316' })),
		shared: shared
			.filter((c) => c.id !== except.sharedId)
			.map((c) => ({ name: c.name, color: c.color }))
	};
}

export async function reloadQueue(
	deps: Pick<QueueActionDeps, 'setItems' | 'setError'>
): Promise<void> {
	try {
		deps.setItems(await getAll());
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not read your queue from local storage.');
	}
	// Best-effort tombstone GC; never blocks or fails the queue load itself.
	gcTombstones().catch(() => {});
}

/**
 * Writes a watched change to a queue row: the watched flag when it differs from
 * what the row has, and the season ticks when the change carries them (#347).
 * Only what differs is written, so a no-op doesn't stamp the row.
 */
async function applyWatchedChange(item: WatchlistItem, change: WatchedChange): Promise<void> {
	const events: ActivityInput[] = [];
	const wasWatched = Boolean(item.watched_at);
	if (wasWatched !== change.watched) {
		await setWatched(item.id, change.watched);
		events.push(
			titleEvent('watched', item, {
				from: { watched: wasWatched },
				to: { watched: change.watched }
			})
		);
	}
	const had = item.watched_seasons ?? [];
	if (change.seasons && !sameNumbers(change.seasons, had)) {
		await updateShowProgress(item.id, change.seasons);
		events.push(
			titleEvent('seasons', item, {
				from: { seasons: sorted(had) },
				to: { seasons: sorted(change.seasons) }
			})
		);
	}
	void recordActivity(events);
}

const sorted = (seasons: readonly number[]) => [...seasons].sort((a, b) => a - b);

/** What a person did to one title, as the activity log (#344) takes it. The
 *  entry is written once the change has gone through, never before. */
function titleEvent(
	kind: ActivityInput['kind'],
	item: WatchlistItem,
	extra: Partial<ActivityInput> = {}
): ActivityInput {
	return { kind, key: itemKey(item), title: item.title, ...extra };
}

/** What a removed title was like, which is what undoing the removal needs (#345). */
function removedEvent(item: WatchlistItem): ActivityInput {
	return titleEvent('removed', item, {
		from: { watched: Boolean(item.watched_at), seasons: sorted(item.watched_seasons ?? []) }
	});
}

function sameNumbers(a: readonly number[], b: readonly number[]): boolean {
	return a.length === b.length && a.every((n) => b.includes(n));
}

/** The change as the mirror carries it to shared lists: the flag, and the
 *  seasons when the change touched them. */
function mirrorTarget(item: WatchlistItem, change: WatchedChange) {
	return {
		tmdb_id: item.tmdb_id,
		media_type: item.media_type,
		watched: change.watched,
		...(change.seasons ? { seasons: change.seasons } : {})
	};
}

export async function toggleWatched(
	item: WatchlistItem,
	deps: QueueActionDeps,
	onSuccess?: () => void
): Promise<void> {
	deps.setBusy(item.id, true);
	try {
		// A returning series is caught up, not watched (#347): its aired seasons get
		// ticked and it stays in the queue until a new season airs.
		const change = toggledChange(item);
		await applyWatchedChange(item, change);
		onSuccess?.();
		await reloadQueue(deps);
		// Your mark on any shared list with this title follows (#337). Not awaited:
		// it's network work the person shouldn't wait on, and it's silent on failure.
		void mirrorWatchedEverywhere([mirrorTarget(item, change)]);
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not update this title.');
	} finally {
		deps.setBusy(item.id, false);
	}
}

export async function removeQueueItem(
	item: WatchlistItem,
	deps: QueueActionDeps,
	onSuccess?: () => void
): Promise<void> {
	deps.setBusy(item.id, true);
	try {
		await removeItem(item.id);
		void recordActivity([removedEvent(item)]);
		onSuccess?.();
		await reloadQueue(deps);
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not remove this title.');
	} finally {
		deps.setBusy(item.id, false);
	}
}

// The episode taps waiting their turn, see stepEpisodeProgress.
let stepping: Promise<void> = Promise.resolve();

/**
 * One tap of + or − on a season's episode count (#134). Setting or clearing the
 * position is a local edit that is then mirrored to your shared lists. Reaching the last episode is not an episode
 * edit at all but a season tick, so it goes through `toggleSeasonProgress`: that is
 * what logs it, mirrors it to your shared lists and clears the position, the same
 * as ticking the chip by hand.
 *
 * Taps are applied one at a time, each from the row as it is stored by then, not
 * from the `item` the caller holds: a tap is quick, and a caller's copy is only
 * refreshed after the write before it has finished, so two quick taps would both
 * start from the same place and the second would count for nothing.
 */
export function stepEpisodeProgress(
	item: WatchlistItem,
	seasonNum: number,
	delta: 1 | -1,
	deps: Pick<QueueActionDeps, 'setItems' | 'setError'>
): Promise<void> {
	const run = stepping.then(() => applyEpisodeStep(item, seasonNum, delta, deps));
	stepping = run;
	return run;
}

async function applyEpisodeStep(
	item: WatchlistItem,
	seasonNum: number,
	delta: 1 | -1,
	deps: Pick<QueueActionDeps, 'setItems' | 'setError'>
): Promise<void> {
	try {
		const stored = await getItemByTmdbId(item.tmdb_id, item.media_type);
		if (stored?.deleted_at) return;
		const current = stored ?? item;
		const step = stepEpisode(current, seasonNum, delta);
		if (!step) return;
		if (step.kind === 'complete') {
			await toggleSeasonProgress(current, step.season, deps);
			return;
		}
		const episode = step.kind === 'clear' ? null : { season: step.season, episode: step.episode };
		await setEpisodeProgress(current.id, episode?.season ?? null, episode?.episode ?? null);
		await reloadQueue(deps);
		// The same place on every shared list that has the title (#134), as a
		// watched change is (#337). Not awaited: network work, silent on failure.
		void mirrorWatchedEverywhere([
			{ tmdb_id: current.tmdb_id, media_type: current.media_type, episode }
		]);
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not update episode progress.');
	}
}

export async function toggleSeasonProgress(
	item: WatchlistItem,
	seasonNum: number,
	deps: Pick<QueueActionDeps, 'setItems' | 'setError'>
): Promise<void> {
	const current = item.watched_seasons ?? [];
	const next = current.includes(seasonNum)
		? current.filter((s) => s !== seasonNum)
		: [...current, seasonNum];
	try {
		await updateShowProgress(item.id, next);
		void recordActivity([
			titleEvent('seasons', item, {
				from: { seasons: sorted(current) },
				to: { seasons: sorted(next) }
			})
		]);
		await reloadQueue(deps);
		// Your progress on any shared list with this title follows (#329).
		void mirrorWatchedEverywhere([
			{ tmdb_id: item.tmdb_id, media_type: item.media_type, seasons: next }
		]);
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not update season progress.');
	}
}

/**
 * Returns sorted, deduped list of collection names found in items, plus any
 * `extraNames` (e.g. collections created empty in Settings via the color
 * palette — see queue-colors.ts — that have no items tagged yet).
 */
export function listCollections(items: WatchlistItem[], extraNames: string[] = []): string[] {
	const names = new Set<string>();
	for (const item of items) {
		for (const tag of activeQueueTags(item)) names.add(tag);
	}
	for (const name of extraNames) names.add(name);
	return Array.from(names).sort();
}

/**
 * Sorts a list's items by that list's own per-tag rank (PR2's Lists-page
 * ordering) — ranked items first by `rank`, then any unranked items
 * (queue_tags[tag].rank is only ever assigned once something reorders that
 * list — see setTagRank in db.ts) appended at the end ordered by `added_at`,
 * matching "new items join at the end" everywhere else in this app rather
 * than falling back to `rank ?? 0`, which would collide every untouched
 * item at the front instead. The first reorder of a partially-ranked list
 * stamps contiguous ranks on every item in it (reorderCollectionItems always
 * passes the full array), self-healing from then on.
 *
 * `dir` (#273) only flips the comparison between two *ranked* items —
 * unranked items stay appended at the end in `added_at` order regardless of
 * direction, since that fallback placement isn't part of "rank" and
 * shouldn't flip just because the user toggled the dock's sort arrow.
 */
export function sortByRank(
	items: WatchlistItem[],
	tag: string,
	dir: 'asc' | 'desc' = 'asc'
): WatchlistItem[] {
	const mul = dir === 'asc' ? 1 : -1;
	return [...items].sort((a, b) => {
		const ra = a.queue_tags?.[tag]?.rank;
		const rb = b.queue_tags?.[tag]?.rank;
		if (ra !== undefined && rb !== undefined) return (ra - rb) * mul;
		if (ra !== undefined) return -1;
		if (rb !== undefined) return 1;
		return a.added_at.localeCompare(b.added_at);
	});
}

/**
 * Sorts by a non-rank field — the queue and per-list browse views (#273)
 * both need identical title/runtime/added-at ordering, so this is shared
 * rather than duplicated; 'rank' is deliberately excluded since it means
 * different things on each surface (queue-wide sort_order vs a list's own
 * per-tag rank via sortByRank above) and stays a caller-specific branch.
 */
export function sortByField(
	list: WatchlistItem[],
	sortBy: Exclude<SortKey, 'rank'>,
	sortDir: 'asc' | 'desc'
): WatchlistItem[] {
	const mul = sortDir === 'asc' ? 1 : -1;
	// remainingRuntime() walks the item's seasons, so compute it once per
	// item (#246) rather than ~2·N·log N times inside the comparator.
	const runtimeOf =
		sortBy === 'runtime' ? new Map(list.map((item) => [item, remainingRuntime(item)])) : null;
	return [...list].sort((a, b) => {
		if (sortBy === 'title') return a.title.localeCompare(b.title) * mul;
		if (runtimeOf) return ((runtimeOf.get(a) ?? 0) - (runtimeOf.get(b) ?? 0)) * mul;
		return a.added_at.localeCompare(b.added_at) * mul;
	});
}

/**
 * Subscribed/not-subscribed service filtering — shared by the queue and
 * per-list browse views (#273), which both filter the same way. `all` and
 * "nothing subscribed yet" both pass everything through unfiltered, the
 * same "meaningless filter falls back to showing everything" convention
 * queue-controls.svelte.ts's serviceFilter auto-reset already relies on.
 */
export function filterByService(
	items: WatchlistItem[],
	serviceFilter: ServiceFilterKey,
	subscribedIds: ReadonlySet<number>
): WatchlistItem[] {
	if (serviceFilter === 'all' || subscribedIds.size === 0) return items;
	if (serviceFilter === 'subscribed') {
		return items.filter((item) => item.providers.some((p) => subscribedIds.has(p.provider_id)));
	}
	// not-subscribed: has providers, none of which are subscribed
	return items.filter(
		(item) =>
			item.providers.length > 0 && !item.providers.some((p) => subscribedIds.has(p.provider_id))
	);
}

/**
 * The titles a personal list is currently showing: everything tagged with the
 * list, minus watched and caught-up ones when they're hidden (#347), narrowed
 * by the service filter. One definition for the list body and its header (#331) so the count
 * and runtime never describe titles the list isn't displaying.
 */
export function visibleInList(
	items: WatchlistItem[],
	tag: string,
	view: TitleFilterView
): WatchlistItem[] {
	const tagged = items.filter((i) => hasActiveTag(i, tag));
	return filterByService(
		tagged.filter((i) => hiddenByState(watchState(i), view) === null),
		view.serviceFilter,
		view.subscribedIds
	);
}

/** The switches that decide which titles a queue or list view shows. */
export interface TitleFilterView {
	showWatched: boolean;
	/** What to do with titles you're caught up on (#347). */
	caughtUp: CaughtUpMode;
	serviceFilter: ServiceFilterKey;
	subscribedIds: ReadonlySet<number>;
}

/**
 * What `view`'s filters take out of `inScope` (the queue, or one list's titles
 * before filtering), by cause (#346). Built from the same steps as
 * `visibleInList` — the watch-state rule (`hiddenByState`), then
 * `filterByService` — so the counts plus what's shown always add up to
 * `inScope.length`.
 */
export function hiddenInScope(inScope: WatchlistItem[], view: TitleFilterView): HiddenCounts {
	let watched = 0;
	let caughtUp = 0;
	const passing: WatchlistItem[] = [];
	for (const item of inScope) {
		const by = hiddenByState(watchState(item), view);
		if (by === 'watched') watched++;
		else if (by === 'caught-up') caughtUp++;
		else passing.push(item);
	}
	const shown = filterByService(passing, view.serviceFilter, view.subscribedIds);
	return { watched, caughtUp, service: passing.length - shown.length };
}

/** Header numbers for a set of visible titles: how many, and the runtime still
 * to watch across them. */
export function summarizeList(visible: WatchlistItem[]): { count: number; runtime: number } {
	return {
		count: visible.length,
		runtime: visible.reduce((sum, i) => sum + remainingRuntime(i), 0)
	};
}

/**
 * Persists the full settled order from a drag gesture (#231) via
 * setSortOrder — the sorted/filtered list being dragged, not necessarily the
 * whole queue (see setSortOrder in db.ts for why only that list gets
 * renumbered). No per-item busy state: a drag has one "settled" moment
 * (drop), not a discrete request per item.
 */
export async function reorderItems(
	newOrder: WatchlistItem[],
	deps: QueueActionDeps
): Promise<void> {
	try {
		await setSortOrder(newOrder.map((i) => i.id));
		await reloadQueue(deps);
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not reorder your queue.');
	}
}

/**
 * Persists the full settled order from a drag gesture, scoped to one list,
 * via setTagRank(tag, …) instead of setSortOrder. `newOrder` must be the
 * full current order for `tag` — see setTagRank's own doc comment (db.ts)
 * for why a partial array would break the per-key merge's "one device's
 * whole reorder wins atomically" property — the caller's dragHandleZone must
 * have dropFromOthersDisabled set so a foreign-zone drop can't violate that.
 */
export async function reorderCollectionItems(
	newOrder: WatchlistItem[],
	tag: string,
	deps: QueueActionDeps
): Promise<void> {
	try {
		await setTagRank(
			tag,
			newOrder.map((i) => i.id)
		);
		await reloadQueue(deps);
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not reorder this list.');
	}
}

/**
 * Persistent drag handles (#294-drag) mean picking up a handle can switch
 * sort to Rank from any other sort — but Grid/List's live drag-tracking
 * (`dndItems`, a writable $derived reassigned by onconsider) assumes its
 * `items` prop doesn't change mid-gesture. Reassigning it as a side effect
 * of a reload — even to a value-equal array — makes that mirror snap back
 * and discard whatever the in-progress drag has accumulated so far.
 *
 * These two stamp the rank field into the already-in-memory items array
 * synchronously via deps.setItems (so the visual order the drag zone reads
 * doesn't move at all) and persist in the background — deliberately NOT
 * going through reorderItems/reorderCollectionItems's own reloadQueue,
 * which is exactly the async reassignment that would race the drag. Call
 * once, right when a drag starts, with whatever order was on screen at
 * that moment — the point is that switching sortBy to 'rank' immediately
 * afterward is then a no-op, because the freshly-stamped rank already
 * matches the current visual order.
 */
export function snapshotSortOrderLocally(
	allItems: WatchlistItem[],
	visibleOrder: WatchlistItem[],
	deps: QueueActionDeps
): void {
	const rankOf = new Map(visibleOrder.map((item, i) => [item.id, i]));
	deps.setItems(
		allItems.map((item) =>
			rankOf.has(item.id) ? { ...item, sort_order: rankOf.get(item.id) } : item
		)
	);
	void setSortOrder(visibleOrder.map((i) => i.id));
}

/** Same as snapshotSortOrderLocally, scoped to one list's queue_tags[tag].rank
 *  instead of the queue-wide sort_order — see that function's doc comment. */
export function snapshotTagRankLocally(
	allItems: WatchlistItem[],
	visibleOrder: WatchlistItem[],
	tag: string,
	deps: QueueActionDeps
): void {
	const rankOf = new Map(visibleOrder.map((item, i) => [item.id, i]));
	deps.setItems(
		allItems.map((item) => {
			const r = rankOf.get(item.id);
			const existing = item.queue_tags?.[tag];
			if (r === undefined || !existing || existing.deleted) return item;
			return { ...item, queue_tags: { ...item.queue_tags, [tag]: { ...existing, rank: r } } };
		})
	);
	void setTagRank(
		tag,
		visibleOrder.map((i) => i.id)
	);
}

/**
 * Drop-zone action-bar helpers (#294-drag Phase 2) — move one item to the
 * very front or back of its current order without requiring the caller to
 * actually drag it there. `currentOrder` must be the same full order the
 * caller would otherwise drag within (queue-wide for moveItemToEdge, one
 * list's for moveCollectionItemToEdge) — same reasoning as reorderItems/
 * reorderCollectionItems, which these delegate straight to.
 */
export async function moveItemToEdge(
	item: WatchlistItem,
	currentOrder: WatchlistItem[],
	edge: 'top' | 'bottom',
	deps: QueueActionDeps
): Promise<void> {
	const rest = currentOrder.filter((i) => i.id !== item.id);
	await reorderItems(edge === 'top' ? [item, ...rest] : [...rest, item], deps);
}

/** Same as moveItemToEdge, scoped to one list via reorderCollectionItems. */
export async function moveCollectionItemToEdge(
	item: WatchlistItem,
	currentOrder: WatchlistItem[],
	tag: string,
	edge: 'top' | 'bottom',
	deps: QueueActionDeps
): Promise<void> {
	const rest = currentOrder.filter((i) => i.id !== item.id);
	await reorderCollectionItems(edge === 'top' ? [item, ...rest] : [...rest, item], tag, deps);
}

/**
 * Personal-list assignment, genuinely multi-select (PR2) — an item can be
 * added to or removed from any number of lists independently, rather than
 * the old single-select "replace membership with exactly this one tag"
 * (setItemCollection, pre-PR2). `clearItemCollections` is the one remaining
 * case that still wants "replace with nothing" semantics — it's the direct
 * successor of picking "None" in the old dropdown, and setQueueTag(id, null)
 * is still exactly the right primitive for it.
 */
export async function addItemToCollection(
	item: WatchlistItem,
	tag: string,
	deps: QueueActionDeps
): Promise<void> {
	deps.setBusy(item.id, true);
	try {
		await addQueueTag(item.id, tag);
		if (!hasActiveTag(item, tag)) void recordActivity([titleEvent('tagged', item, { list: tag })]);
		await reloadQueue(deps);
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not add to that list.');
	} finally {
		deps.setBusy(item.id, false);
	}
}

export async function removeItemFromCollection(
	item: WatchlistItem,
	tag: string,
	deps: QueueActionDeps
): Promise<void> {
	deps.setBusy(item.id, true);
	try {
		await removeQueueTag(item.id, tag);
		if (hasActiveTag(item, tag)) void recordActivity([titleEvent('untagged', item, { list: tag })]);
		await reloadQueue(deps);
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not remove from that list.');
	} finally {
		deps.setBusy(item.id, false);
	}
}

export async function clearItemCollections(
	item: WatchlistItem,
	deps: QueueActionDeps
): Promise<void> {
	deps.setBusy(item.id, true);
	try {
		await setQueueTag(item.id, null);
		void recordActivity(
			activeQueueTags(item).map((list) => titleEvent('untagged', item, { list }))
		);
		await reloadQueue(deps);
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not clear lists.');
	} finally {
		deps.setBusy(item.id, false);
	}
}

export async function setItemNote(
	item: WatchlistItem,
	notes: string | null,
	deps: QueueActionDeps
): Promise<void> {
	deps.setBusy(item.id, true);
	try {
		await setNote(item.id, notes);
		await reloadQueue(deps);
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not save that note.');
	} finally {
		deps.setBusy(item.id, false);
	}
}

export async function setItemInLibrary(
	item: WatchlistItem,
	inLibrary: boolean,
	deps: QueueActionDeps
): Promise<void> {
	deps.setBusy(item.id, true);
	try {
		await setInLibrary(item.id, inLibrary);
		await reloadQueue(deps);
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not update media server status.');
	} finally {
		deps.setBusy(item.id, false);
	}
}

/**
 * Bulk versions of addItemToCollection/removeItemFromCollection/
 * toggleWatched/removeItem (#113) — same shape, applied to many items at
 * once from the queue's selection mode. Each writes sequentially (no
 * cross-item atomicity requirement: a failure partway through still leaves
 * every item that succeeded in its new state, which is what "3 of 5
 * assigned, one had an error" should look like), then reloads once at the
 * end rather than once per item.
 */
export async function bulkAddToCollection(
	items: WatchlistItem[],
	tag: string,
	deps: QueueActionDeps
): Promise<void> {
	const events: ActivityInput[] = [];
	try {
		for (const item of items) {
			deps.setBusy(item.id, true);
			await addQueueTag(item.id, tag);
			if (!hasActiveTag(item, tag)) events.push(titleEvent('tagged', item, { list: tag }));
		}
		await reloadQueue(deps);
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not add to that list.');
	} finally {
		void recordActivity(events);
		for (const item of items) deps.setBusy(item.id, false);
	}
}

export async function bulkRemoveFromCollection(
	items: WatchlistItem[],
	tag: string,
	deps: QueueActionDeps
): Promise<void> {
	const events: ActivityInput[] = [];
	try {
		for (const item of items) {
			deps.setBusy(item.id, true);
			await removeQueueTag(item.id, tag);
			if (hasActiveTag(item, tag)) events.push(titleEvent('untagged', item, { list: tag }));
		}
		await reloadQueue(deps);
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not remove from that list.');
	} finally {
		void recordActivity(events);
		for (const item of items) deps.setBusy(item.id, false);
	}
}

/** Removes every active list from every given item — the bulk successor of
 *  the old "Clear list" action, now that assignment is additive rather than
 *  "each item has at most one list" (so there's no longer a single list to
 *  target for a bulk clear; this clears all of them, per item). */
export async function bulkClearCollections(
	items: WatchlistItem[],
	deps: QueueActionDeps
): Promise<void> {
	const events: ActivityInput[] = [];
	try {
		for (const item of items) {
			deps.setBusy(item.id, true);
			await setQueueTag(item.id, null);
			for (const list of activeQueueTags(item)) events.push(titleEvent('untagged', item, { list }));
		}
		await reloadQueue(deps);
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not clear lists.');
	} finally {
		void recordActivity(events);
		for (const item of items) deps.setBusy(item.id, false);
	}
}

export async function bulkSetWatched(
	items: WatchlistItem[],
	watched: boolean,
	deps: QueueActionDeps
): Promise<void> {
	try {
		const targets = [];
		for (const item of items) {
			deps.setBusy(item.id, true);
			// A returning series is caught up rather than watched (#347).
			const change = watchedChange(item, item.watched_seasons ?? [], watched);
			await applyWatchedChange(item, change);
			targets.push(mirrorTarget(item, change));
		}
		await reloadQueue(deps);
		void mirrorWatchedEverywhere(targets);
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not update watched status.');
	} finally {
		for (const item of items) deps.setBusy(item.id, false);
	}
}

export async function bulkRemove(items: WatchlistItem[], deps: QueueActionDeps): Promise<void> {
	const events: ActivityInput[] = [];
	try {
		for (const item of items) {
			deps.setBusy(item.id, true);
			await removeItem(item.id);
			events.push(removedEvent(item));
		}
		await reloadQueue(deps);
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not remove items.');
	} finally {
		void recordActivity(events);
		for (const item of items) deps.setBusy(item.id, false);
	}
}

/**
 * Copies a shared-list item into the caller's own personal queue (#294-drag
 * Phase 3's "copy to my queue" drop action) — lands untagged in the flat
 * queue, the same primitive every existing add path already uses (addItem).
 * A CollectionItem isn't a differently-shaped type needing conversion — it's
 * WatchlistItem's own interface minus `id` (see types.ts's own doc comment
 * on why the collab-only fields live there instead of a separate type) — so
 * this just strips the collab-only/queue-specific fields that don't carry
 * across identities and adds the rest. Watched and season progress are the
 * list's own (#342), so the new queue row starts from them, with their stamps,
 * and agrees with the list from the moment it exists.
 */
export async function addCollectionItemToQueue(
	item: CollectionItem,
	deps: QueueActionDeps
): Promise<void> {
	try {
		const {
			watch: _watch,
			in_library: _inLibrary,
			in_library_at: _inLibraryAt,
			season_watch: _seasonWatch,
			shared_watch: _sharedWatch,
			shared_seasons: _sharedSeasons,
			shared_episode: _sharedEpisode,
			current_season: _currentSeason,
			current_episode: _currentEpisode,
			current_episode_at: _currentEpisodeAt,
			added_by_account_id: _addedBy,
			queue_tags: _tags,
			added_at: _addedAt,
			watched_at: _watchedAt,
			updated_at: _updatedAt,
			...rest
		} = item;
		const seasons = effectiveSharedSeasons(item);
		const payload = {
			...rest,
			watched_seasons: seasons ? [...seasons.seasons] : [],
			...(seasons ? { watched_seasons_at: seasons.at } : {}),
			...queueEpisodeFromShared(item)
		};
		let id: number | null = null;
		try {
			id = (await addItem(payload))?.id ?? null;
		} catch (e) {
			if (!isConstraintError(e)) throw e;
			// Same precedent as add-actions.ts's addAndPlace: identity is
			// global (#274, one row per title), so a collision here can mean
			// either "already in the queue somewhere" (satisfied, nothing more
			// to do) or "was in the queue, then removed" — a tombstoned row
			// still occupies the unique index slot, so that case needs a
			// revive rather than a silent no-op (see reviveItem in db.ts).
			const existing = await getItemByTmdbId(rest.tmdb_id, rest.media_type);
			if (existing?.deleted_at) {
				id = (await reviveItem(existing.id, payload))?.id ?? existing.id;
			}
		}
		// Carry the list's watched state across (#337, #342), with its stamp. A queue
		// row that looks unwatched while the list says watched would otherwise be
		// reconciled the wrong way round.
		const watched = effectiveSharedWatch(item);
		if (id !== null && watched?.watched) await setWatched(id, true, watched.at);
		if (id !== null)
			void recordActivity([{ kind: 'added', key: itemKey(item), title: item.title }]);
		await reloadQueue(deps);
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not add this title to your queue.');
	}
}
