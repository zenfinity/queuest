// "Caught up" (#347): you've watched every season of a series that has aired,
// and it's still returning. Nothing is stored for it — it is derived from the
// title's release info, its seasons, and which of them are ticked, so there is
// no field to sync and nothing to migrate. When a new season airs the title
// stops being caught up by itself, and shows up in the queue again.
//
// A title is in exactly one of three states: caught up, watched, or neither
// ('none': something is left to watch). Caught up wins over watched when both
// hold, so a title never counts twice in a filter or a hidden-titles count.
//
// This module is pure and knows nothing about where the state lives: a queue
// row keeps it in `watched_at` / `watched_seasons`, a shared list's item in the
// list-wide `shared_watch` / `shared_seasons` (#342), and both reach here as a
// subject plus those two values. The views that need a WatchlistItem-shaped
// view of a shared item already build one (`toViewItem`), so they use
// `watchState(item)` the same way the queue does.
import type { ReleaseInfo, SeasonSummary, WatchlistItem } from './types';

/** What a dock control (Watched, Caught up) does with the titles in its state:
 *  hide them, mix them in with the rest, or show nothing but them. */
export type StateMode = 'hide' | 'include' | 'only';
export type WatchState = 'watched' | 'caught-up' | 'none';

/** The slice of a title that decides whether it can be caught up. */
export interface WatchSubject {
	media_type: 'movie' | 'tv';
	release?: ReleaseInfo | null;
	seasons?: SeasonSummary[];
}

/** A subject together with its watched values: a WatchlistItem, a shared
 *  item's view of one, or the detail panel's item. */
export type WatchView = WatchSubject & {
	watched_at?: string | null;
	watched_seasons?: number[];
};

/** Today as an ISO date, the way TMDB's air dates are written. */
export function todayIso(now: Date = new Date()): string {
	return now.toISOString().slice(0, 10);
}

/** A series TMDB says is coming back. Ended and canceled series carry no
 *  release info (see tvReleaseInfo in tmdb.ts), so they are never "returning". */
export function isReturning(subject: WatchSubject): boolean {
	return subject.media_type === 'tv' && subject.release?.status === 'Returning Series';
}

/**
 * The seasons you could have watched by now: ones with episodes, up to the
 * season that is next to air. That season counts too once its date has passed —
 * a title whose release info has gone stale (a shared list's copy is only
 * refreshed when someone re-adds it) stops being caught up rather than hiding a
 * season that has since aired. Specials (season 0) are left out when the
 * seasons are fetched, so they never stand in the way.
 */
export function airedSeasonNumbers(subject: WatchSubject, today: string = todayIso()): number[] {
	const next = subject.release?.next_season ?? null;
	const nextDate = subject.release?.next_season_date ?? null;
	const nextHasAired = next != null && nextDate != null && nextDate <= today;
	return (subject.seasons ?? [])
		.filter((s) => s.episode_count > 0 && (next == null || s.season_number < next || nextHasAired))
		.map((s) => s.season_number);
}

/** Whether "caught up" can apply to this title at all: a returning series whose
 *  seasons we know. Without season data there is nothing to tick off, so
 *  marking it watched stays the old, all-or-nothing watched. */
export function canCatchUp(subject: WatchSubject, today: string = todayIso()): boolean {
	return isReturning(subject) && airedSeasonNumbers(subject, today).length > 0;
}

export function watchStateOf(
	subject: WatchSubject,
	watched: boolean,
	watchedSeasons: readonly number[],
	today: string = todayIso()
): WatchState {
	if (isReturning(subject)) {
		const aired = airedSeasonNumbers(subject, today);
		if (aired.length > 0) {
			const have = new Set(watchedSeasons);
			if (aired.every((n) => have.has(n))) return 'caught-up';
		}
	}
	return watched ? 'watched' : 'none';
}

export function watchState(item: WatchView, today?: string): WatchState {
	return watchStateOf(item, Boolean(item.watched_at), item.watched_seasons ?? [], today);
}

/** A series that has finished and has every season ticked: what a caught-up
 *  title becomes when it ends, so it can be marked watched for good. */
export function isFinishedSeries(item: WatchlistItem): boolean {
	if (item.media_type !== 'tv' || isReturning(item)) return false;
	const seasons = (item.seasons ?? []).filter((s) => s.episode_count > 0);
	if (seasons.length === 0) return false;
	const have = new Set(item.watched_seasons ?? []);
	return seasons.every((s) => have.has(s.season_number));
}

/** What marking a title watched (or not) writes: the watched flag, and the
 *  season ticks when they change too (null = leave them alone). */
export interface WatchedChange {
	watched: boolean;
	seasons: number[] | null;
}

/**
 * The write for "✓ Watched" (`on`) or its undo. A returning series isn't
 * watched, it's caught up: its aired seasons get ticked and `watched_at` stays
 * empty, so it keeps its place in the queue and comes back when a season airs.
 * Undoing that clears the aired seasons' ticks. Anything else is a plain
 * watched flag.
 */
export function watchedChange(
	subject: WatchSubject,
	watchedSeasons: readonly number[],
	on: boolean,
	today: string = todayIso()
): WatchedChange {
	if (on) {
		if (canCatchUp(subject, today)) {
			const seasons = [...new Set([...watchedSeasons, ...airedSeasonNumbers(subject, today)])];
			return { watched: false, seasons: seasons.sort((a, b) => a - b) };
		}
		return { watched: true, seasons: null };
	}
	if (watchStateOf(subject, false, watchedSeasons, today) === 'caught-up') {
		const aired = new Set(airedSeasonNumbers(subject, today));
		return { watched: false, seasons: watchedSeasons.filter((n) => !aired.has(n)) };
	}
	return { watched: false, seasons: null };
}

/** The write for pressing a title's watched button: whatever it isn't now. */
export function toggledChange(item: WatchView, today?: string): WatchedChange {
	return watchedChange(item, item.watched_seasons ?? [], watchState(item, today) === 'none', today);
}

/** The controls that decide which watch states a view shows. */
export interface StateFilterView {
	watched: StateMode;
	caughtUp: StateMode;
}

/**
 * Which filter, if either, keeps a title with this state off screen.
 *
 * With neither control on Only, each decides its own state: Hide keeps those
 * titles off, Include mixes them in, and a title that is neither watched nor
 * caught up is always shown.
 *
 * An Only mode narrows the view to the states whose control is on Only (both on
 * Only: either one), so everything else is hidden — the other control's Include
 * doesn't bring it back, and unwatched titles go too. Those titles are hidden
 * because of the mode, so they are counted under the Only control, the watched
 * one when both are on Only.
 */
export function hiddenByState(
	state: WatchState,
	view: StateFilterView
): 'watched' | 'caught-up' | null {
	const onlyWatched = view.watched === 'only';
	const onlyCaughtUp = view.caughtUp === 'only';
	if (onlyWatched || onlyCaughtUp) {
		if (state === 'watched' && onlyWatched) return null;
		if (state === 'caught-up' && onlyCaughtUp) return null;
		return onlyWatched ? 'watched' : 'caught-up';
	}
	if (state === 'watched') return view.watched === 'include' ? null : 'watched';
	if (state === 'caught-up') return view.caughtUp === 'include' ? null : 'caught-up';
	return null;
}

/** The text of the dock's Caught up control for each mode. */
export const CAUGHT_UP_LABEL: Record<StateMode, string> = {
	hide: 'Caught up',
	include: '✓ Caught up',
	only: 'Only caught up'
};

/** The text of the dock's Watched control for each mode. */
export const WATCHED_LABEL: Record<StateMode, string> = {
	hide: 'Watched',
	include: '✓ Watched',
	only: 'Only watched'
};

/** What the summary line says the two controls are letting in (nothing when both
 *  are on Hide), each part led by a middle dot so it can follow the runtime. */
export function stateFilterSummary(view: StateFilterView): string {
	const parts: string[] = [];
	if (view.watched === 'include') parts.push('showing watched');
	if (view.watched === 'only') parts.push('only watched');
	if (view.caughtUp === 'include') parts.push('showing caught up');
	if (view.caughtUp === 'only') parts.push('only caught up');
	return parts.map((part) => ` · ${part}`).join('');
}

/** What tapping a dock control does: hide → include → only → hide. */
export function nextStateMode(mode: StateMode): StateMode {
	return mode === 'hide' ? 'include' : mode === 'include' ? 'only' : 'hide';
}

/** The words on a title's watched button, by where it sits. */
export function watchButtonLabel(
	item: WatchView,
	variant: 'card' | 'row' | 'detail',
	today?: string
): string {
	const state = watchState(item, today);
	// A row has room for a word at most, so it says "Unwatch" for both undos and
	// a bare tick for the mark; the title attribute (watchButtonTitle) says more.
	if (variant === 'row') return state === 'none' ? '✓' : 'Unwatch';
	const arrow = variant === 'detail' ? '↩ ' : '';
	if (state === 'watched') return `${arrow}Unwatch`;
	if (state === 'caught-up') return `${arrow}Not caught up`;
	return canCatchUp(item, today) ? '✓ Caught up' : '✓ Watched';
}

/** What pressing the watched button does, for its tooltip. */
export function watchButtonTitle(item: WatchView, today?: string): string {
	const state = watchState(item, today);
	if (state === 'watched') return 'Mark as not watched';
	if (state === 'caught-up') return 'Not caught up: untick every season that has aired';
	return canCatchUp(item, today)
		? 'Caught up: tick every season that has aired. It comes back when a new one does'
		: 'Mark as watched';
}
