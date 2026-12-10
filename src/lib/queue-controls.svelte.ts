import type { StateMode } from './caught-up';

// Shared queue filter/view state — read by both the layout (nav-inline dock at lg+)
// and the queue page (fixed floating dock below lg, and applying filters/sort).
// 'rank' (#216) is custom manual order, backed by WatchlistItem.sort_order —
// distinct from the others, which all derive from an existing field.
export type SortKey = 'added' | 'title' | 'runtime' | 'rank';
export type ViewKey = 'grid' | 'list' | 'lanes';
export type ServiceFilterKey = 'all' | 'subscribed' | 'not-subscribed';
export type GanttGroupKey = 'provider' | 'collection';

export const SORT_DEFAULT_DIR: Record<SortKey, 'asc' | 'desc'> = {
	added: 'desc',
	title: 'asc',
	runtime: 'asc',
	rank: 'asc'
};

// Sentinel for "items with no collection assigned" — distinct from `null`,
// which means "no collection filter applied" (i.e. show everything).
export const UNCATEGORIZED = '__uncategorized__';

export const queueControls = $state({
	sortBy: 'added' as SortKey,
	sortDir: 'desc' as 'asc' | 'desc',
	viewMode: 'grid' as ViewKey,
	serviceFilter: 'all' as ServiceFilterKey,
	// Gantt lane grouping axis — provider lanes are the default (what the budget
	// feature is built around); collection is an alternative axis, not a
	// replacement.
	ganttGroupBy: 'provider' as GanttGroupKey,
	// Mirrors the queue's current collection names so QueueDock — rendered from
	// the layout, without direct access to queue items — can list them (for
	// Gantt's "Group lanes by: List" toggle). Kept in sync by the queue page
	// via an $effect. List *browsing/filtering* itself lives on /lists now as
	// per-list accordions, not dock-driven (#273 follow-up).
	collectionNames: [] as string[],
	// What to do with titles you've watched: hidden by default, mixed in, or the
	// only thing shown. A session setting rather than a saved preference.
	watched: 'hide' as StateMode,
	// The same for titles you're caught up on (#347). Separate from Watched — a
	// series you're waiting on isn't one you've finished.
	caughtUp: 'hide' as StateMode,
	filterOpen: false,
	ready: false, // true once the queue page has hydrated sort/view prefs from localStorage
	hasItems: false // true once the queue page has loaded and has at least one item — gates dock visibility
});

export function setSortBy(key: SortKey) {
	queueControls.sortBy = key;
	queueControls.sortDir = SORT_DEFAULT_DIR[key];
}
export function toggleSortDir() {
	queueControls.sortDir = queueControls.sortDir === 'asc' ? 'desc' : 'asc';
}
export function clearSort() {
	queueControls.sortBy = 'added';
	queueControls.sortDir = SORT_DEFAULT_DIR.added;
}

export function hasActiveFilters(): boolean {
	return (
		queueControls.sortBy !== 'added' ||
		queueControls.sortDir !== SORT_DEFAULT_DIR[queueControls.sortBy] ||
		queueControls.serviceFilter !== 'all'
	);
}
