// What a view's filters are keeping off screen (#346). The watched switch and
// the service filter both drop titles without a word, so a list can look like
// it's missing something that a chip elsewhere says is in it. These are the
// counts and the wording for saying so; the counting itself lives next to the
// filters it mirrors (`hiddenInScope` in queue-actions.ts, and the shared
// list's own pipeline) so a count can never disagree with what's shown.

/** How many titles each filter is hiding. Watched is attributed first, then the
 *  service filter, the same order the views apply them in — so a watched title
 *  that the service filter would also drop counts once, as watched. */
export interface HiddenCounts {
	watched: number;
	service: number;
}

export const NONE_HIDDEN: HiddenCounts = { watched: 0, service: 0 };

export function hiddenTotal(counts: HiddenCounts): number {
	return counts.watched + counts.service;
}

export function watchedHiddenLabel(count: number): string {
	return `${count} watched hidden`;
}

export function serviceHiddenLabel(count: number): string {
	return `${count} hidden by service filter`;
}
