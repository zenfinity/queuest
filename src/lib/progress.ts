import type { Provider, ReleaseInfo, WatchlistItem } from './types';
import { readNumber } from './storage';

// ── Release chip ──────────────────────────────────────────────────────────────

function fmtDate(iso: string): string {
	const d = new Date(iso + 'T00:00:00Z');
	const opts: Intl.DateTimeFormatOptions = {
		month: 'short',
		day: 'numeric',
		year: 'numeric',
		timeZone: 'UTC'
	};
	return d.toLocaleDateString('en-US', opts);
}

function isFuture(iso: string): boolean {
	return iso > new Date().toISOString().slice(0, 10);
}

/**
 * Returns a short human-readable release status chip, or null if nothing
 * noteworthy to surface (i.e. already released and on streaming).
 *
 * Examples:
 *   "Theaters May 22, 2026 · Est. streaming ~Jul 2026"
 *   "Streaming Jun 15, 2026"
 *   "S4 premieres Aug 4, 2026"
 *   "S2 returning — no date yet"
 */
export function releaseChip(r: ReleaseInfo | null | undefined): string | null {
	if (!r) return null;

	// ── TV ──────────────────────────────────────────────────────────────────
	if (r.next_season_date) {
		const label = r.next_season != null ? `S${r.next_season}` : 'Next season';
		const dateStr = fmtDate(r.next_season_date);
		if (r.currently_airing) {
			return isFuture(r.next_season_date)
				? `${label} new episode ${dateStr}`
				: `${label} airing now`;
		}
		const prefix = isFuture(r.next_season_date) ? 'premieres' : 'premiered';
		return `${label} ${prefix} ${dateStr}`;
	}
	if (r.status === 'Returning Series') {
		const season = r.next_season != null ? `S${r.next_season}` : 'Next season';
		return `${season} returning — no date yet`;
	}

	// ── Movie ────────────────────────────────────────────────────────────────
	if (r.digital_date && isFuture(r.digital_date)) {
		return `Streaming ${fmtDate(r.digital_date)}`;
	}
	if (r.theatrical_date || r.streaming_estimate) {
		const parts: string[] = [];
		if (r.theatrical_date && isFuture(r.theatrical_date)) {
			parts.push(`Theaters ${fmtDate(r.theatrical_date)}`);
		}
		if (r.streaming_estimate) {
			// Show month + year only for estimates
			const d = new Date(r.streaming_estimate + 'T00:00:00Z');
			const est = d.toLocaleDateString('en-US', {
				month: 'short',
				year: 'numeric',
				timeZone: 'UTC'
			});
			parts.push(`Est. streaming ~${est}`);
		}
		return parts.join(' · ') || null;
	}

	return null;
}

export const DEFAULT_RUNTIME: Record<'movie' | 'tv', number> = { movie: 90, tv: 45 };

/**
 * Monthly viewing budget assumed before the user sets one. Shared so the
 * landing page's product mock can't advertise a different number than the
 * app actually defaults to — it was hardcoded in both places independently
 * (see #131), which would have silently made the marketing wrong the first
 * time this changed.
 */
export const DEFAULT_BUDGET_HOURS = 40;

/** Formats a duration in minutes as e.g. "2h 30m" or "45m", exact (no "~"). */
export function hms(mins: number): string {
	const h = Math.floor(mins / 60),
		m = mins % 60;
	return h ? `${h}h${m ? ' ' + m + 'm' : ''}` : `${m}m`;
}

/**
 * Frames a runtime as "how many months of my viewing budget is this worth" —
 * e.g. "1.5 months" — rather than a raw hour/minute count. `budgetHoursPerMonth`
 * is the same `hoursPerWeek * weeksPerMonth` derivation already used on the
 * Budget page. Returns '' when there's no budget to divide by (caller should
 * skip rendering rather than show a nonsense "of your budget" line).
 */
export function formatMonthsEquivalent(
	runtimeMinutes: number,
	budgetHoursPerMonth: number
): string {
	if (budgetHoursPerMonth <= 0) return '';
	const months = runtimeMinutes / 60 / budgetHoursPerMonth;
	if (months < 0.1) return '<0.1 months';
	const rounded = Math.round(months * 10) / 10;
	const label = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
	return `${label} month${rounded === 1 ? '' : 's'}`;
}

/** Where you are inside the one season you're partway through (#134). */
export interface EpisodeProgress {
	season: number;
	/** Episodes of that season you've watched: 1 up to total - 1. */
	episode: number;
	total: number;
}

/**
 * The episode position of a show, or null when there isn't a usable one. It is only
 * usable while the season exists, isn't already ticked as watched, and the episode
 * is strictly inside it (a season you've watched every episode of is ticked, not
 * "E10 of 10"). Everything else reads as "no progress", which is what makes the
 * stored value safe to leave stale: a season ticked on another device, or from a
 * shared list, or a season list that has since changed, can't leave a ghost
 * position behind.
 */
export function episodeProgress(
	item: Pick<
		WatchlistItem,
		'media_type' | 'seasons' | 'watched_seasons' | 'current_season' | 'current_episode'
	>
): EpisodeProgress | null {
	if (item.media_type !== 'tv') return null;
	const { current_season: s, current_episode: e } = item;
	if (typeof s !== 'number' || typeof e !== 'number') return null;
	if (!Number.isInteger(s) || !Number.isInteger(e)) return null;
	if ((item.watched_seasons ?? []).includes(s)) return null;
	const season = item.seasons?.find((x) => x.season_number === s);
	if (!season || e < 1 || e >= season.episode_count) return null;
	return { season: s, episode: e, total: season.episode_count };
}

/** What a tap on a season's − or + does (#134). */
export type EpisodeStep =
	/** Set the position to this episode. */
	| { kind: 'progress'; season: number; episode: number }
	/** Back below episode 1: no position. */
	| { kind: 'clear' }
	/** That was the last episode: the season is done, so it gets ticked. */
	| { kind: 'complete'; season: number };

/**
 * One tap of + (watched another episode) or − (take one back) on a season. Returns
 * null when it does nothing: the season is unknown, is already ticked, or is
 * already at no progress and you pressed −. Only one season holds a position at a
 * time, so stepping a different season moves it there.
 */
export function stepEpisode(
	item: Pick<
		WatchlistItem,
		'media_type' | 'seasons' | 'watched_seasons' | 'current_season' | 'current_episode'
	>,
	seasonNumber: number,
	delta: 1 | -1
): EpisodeStep | null {
	if (item.media_type !== 'tv') return null;
	const season = item.seasons?.find((x) => x.season_number === seasonNumber);
	if (!season || season.episode_count < 1) return null;
	if ((item.watched_seasons ?? []).includes(seasonNumber)) return null;
	const progress = episodeProgress(item);
	const at = progress?.season === seasonNumber ? progress.episode : 0;
	const next = at + delta;
	if (next < 1) return at === 0 ? null : { kind: 'clear' };
	if (next >= season.episode_count) return { kind: 'complete', season: seasonNumber };
	return { kind: 'progress', season: seasonNumber, episode: next };
}

/**
 * Returns the remaining watch time for an item in minutes.
 *
 * For movies: always returns total runtime (or default).
 * For TV with season data: subtracts fully-watched seasons and the episodes
 * already watched in the season you're partway through (#134), prorated from that
 * season's runtime.
 * For TV without season data (pre-feature items): returns total runtime.
 */
export function remainingRuntime(item: WatchlistItem): number {
	if (item.media_type === 'movie' || !item.seasons?.length) {
		return item.runtime_minutes ?? DEFAULT_RUNTIME[item.media_type];
	}

	const watched = new Set(item.watched_seasons ?? []);
	const progress = episodeProgress(item);
	let remaining = 0;

	for (const season of item.seasons) {
		if (watched.has(season.season_number)) continue;
		if (progress && progress.season === season.season_number) {
			const perEpisode = season.runtime_minutes / progress.total;
			remaining += perEpisode * (progress.total - progress.episode);
			continue;
		}
		remaining += season.runtime_minutes;
	}

	// If everything is marked watched, remaining is 0 — that's correct.
	return Math.round(remaining);
}

/** Sums remainingRuntime across every item — the queue-wide total the Gantt
 *  discovery hint's trigger (#289) compares against the monthly budget. */
export function totalRemainingRuntime(items: WatchlistItem[]): number {
	return items.reduce((sum, item) => sum + remainingRuntime(item), 0);
}

export interface CancelCandidate {
	providerId: number;
	name: string;
	logo: string;
	totalMins: number;
}

/**
 * Returns providers whose unwatched queue fits within the monthly budget,
 * sorted by ascending remaining time. Used to surface "consider pausing"
 * alerts. A candidate dismissed within the last 30 days is excluded.
 *
 * `subscribedIds` (#242) narrows candidates to providers the user has
 * actually marked as subscribed on the Budget/setup screen — without it, a
 * provider just happens to have a thin *queue* under budget, which isn't the
 * same thing as "you're paying for it" (someone could queue a title without
 * subscribing anywhere yet). Optional and defaults to the old queue-only
 * inference: a user who's never touched the Subscribed Services chips has no
 * subscription data to narrow by, so falling back is the only option that
 * doesn't just turn cancellation alerts off for them.
 */
export function cancelCandidates(
	unwatched: WatchlistItem[],
	budgetHours: number,
	dismissed: Record<string, string>,
	subscribedIds: Set<number> = new Set()
): CancelCandidate[] {
	const budgetMins = budgetHours * 60;
	if (budgetMins <= 0) return [];

	const now = Date.now();
	return aggregateByProvider(unwatched, { firstProviderOnly: true })
		.map((agg): CancelCandidate => ({
			providerId: agg.provider_id,
			name: agg.provider_name,
			logo: agg.logo_path,
			totalMins: agg.totalMins
		}))
		.filter(({ providerId, totalMins }) => {
			if (totalMins <= 0 || totalMins > budgetMins) return false;
			if (subscribedIds.size > 0 && !subscribedIds.has(providerId)) return false;
			const d = dismissed[String(providerId)];
			if (!d) return true; // not dismissed
			const dismissedTime = new Date(d).getTime();
			// Malformed date is treated as "not dismissed" (fail open)
			if (isNaN(dismissedTime)) return true;
			return (now - dismissedTime) / 86400000 > 30;
		})
		.sort((a, b) => a.totalMins - b.totalMins);
}

/**
 * Reads the saved viewing budget back as the weekly-hours/weeks-per-month pair
 * the Settings inputs edit. The new pair wins when both values are valid; a
 * budget saved before the pair existed is a single monthly figure, read as that
 * many hours over four weeks; anything missing or garbled falls back to 10 h
 * over 4 weeks.
 */
export function loadBudgetPrefs(): { hoursPerWeek: number; weeksPerMonth: number } {
	const hoursPerWeek = readNumber('sq:budget:weekly', -1);
	const weeksPerMonth = readNumber('sq:budget:weeks', -1);
	if (hoursPerWeek > 0 && weeksPerMonth > 0) return { hoursPerWeek, weeksPerMonth };

	const legacy = readNumber('sq:budget', -1);
	if (legacy > 0) return { hoursPerWeek: Math.round(legacy / 4), weeksPerMonth: 4 };

	return { hoursPerWeek: 10, weeksPerMonth: 4 };
}

/**
 * Persists the monthly viewing budget as the weekly-hours/weeks-per-month
 * pair plus their derived product — the three localStorage keys every
 * budget-editing surface (the Queue's first-visit callout, Settings, the
 * onboarding step on /add, backup restore) must keep in sync with each other.
 */
export function saveBudgetPrefs(hoursPerWeek: number, weeksPerMonth: number): void {
	try {
		localStorage.setItem('sq:budget:weekly', JSON.stringify(hoursPerWeek));
		localStorage.setItem('sq:budget:weeks', JSON.stringify(weeksPerMonth));
		localStorage.setItem('sq:budget', JSON.stringify(hoursPerWeek * weeksPerMonth));
	} catch {
		// Best-effort localStorage write; app uses default budget if save fails
	}
}

export interface ProviderAggregate {
	provider_id: number;
	provider_name: string;
	logo_path: string;
	count: number;
	totalMins: number;
}

/**
 * Groups items by provider, keyed by provider_id (not name — two providers
 * can share a name prefix, or get renamed upstream, and would otherwise
 * silently merge or split depending on which screen renders them).
 *
 * By default walks every provider on every item. Pass `firstProviderOnly`
 * to instead treat each item as belonging to just its primary provider
 * (used where "which service is this queued against" should be singular).
 */
export function aggregateByProvider(
	items: WatchlistItem[],
	opts: { firstProviderOnly?: boolean } = {}
): ProviderAggregate[] {
	const map = new Map<number, ProviderAggregate>();
	for (const item of items) {
		const providers: Provider[] = opts.firstProviderOnly
			? item.providers.slice(0, 1)
			: item.providers;
		for (const p of providers) {
			if (!map.has(p.provider_id)) {
				map.set(p.provider_id, {
					provider_id: p.provider_id,
					provider_name: p.provider_name,
					logo_path: p.logo_path,
					count: 0,
					totalMins: 0
				});
			}
			const agg = map.get(p.provider_id)!;
			agg.count++;
			agg.totalMins += remainingRuntime(item);
		}
	}
	return [...map.values()];
}
