// What a view's filters are keeping off screen (#346). The Watched and Caught up
// controls (#347) and the service filter all drop titles without a word, so a list can look like
// it's missing something that a chip elsewhere says is in it. These are the
// counts and the wording for saying so; the counting itself lives next to the
// filters it mirrors (`hiddenInScope` in queue-actions.ts, and the shared
// list's own pipeline) so a count can never disagree with what's shown.

import type { StateMode } from './caught-up';

/** How many titles each filter is hiding. On a shared list, the titles you asked
 *  the owner to remove (#376) come first, since that is something you did to a
 *  title rather than a filter you set; then the watch-state filters, then the
 *  service filter, the same order the views apply them in — so a watched title
 *  that the service filter would also drop counts once, as watched. A title is
 *  watched or caught up, never both. Always 0 outside a shared list. */
export interface HiddenCounts {
	requested: number;
	watched: number;
	caughtUp: number;
	service: number;
}

export const NONE_HIDDEN: HiddenCounts = { requested: 0, watched: 0, caughtUp: 0, service: 0 };

export function hiddenTotal(counts: HiddenCounts): number {
	return counts.requested + counts.watched + counts.caughtUp + counts.service;
}

/** Titles you asked the owner to remove from a shared list (#376): hidden for you. */
export function requestedHiddenLabel(count: number): string {
	return `${count} you asked to remove`;
}

/** In Only mode what's hidden is everything that isn't watched, so say that. */
export function watchedHiddenLabel(count: number, mode: StateMode): string {
	return mode === 'only' ? `${count} not watched hidden` : `${count} watched hidden`;
}

/** In Only mode what's hidden is everything that isn't caught up, so say that. */
export function caughtUpHiddenLabel(count: number, mode: StateMode): string {
	return mode === 'only' ? `${count} not caught up hidden` : `${count} caught up hidden`;
}

export function serviceHiddenLabel(count: number): string {
	return `${count} hidden by service filter`;
}
