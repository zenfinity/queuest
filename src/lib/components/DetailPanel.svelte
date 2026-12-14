<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { CastMember, Provider, ReleaseInfo, SeasonSummary } from '$lib/types';
	import { TMDB_IMG, formatRuntime } from '$lib/tmdb';
	import { episodeProgress, releaseChip, remainingRuntime } from '$lib/progress';
	import { providerHue } from '$lib/colors';
	import { trapFocus } from '$lib/focus-trap';
	import { copyText } from '$lib/clipboard';
	import { titleIds } from '$lib/title-ids';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';

	// Structural subset shared by WatchlistItem (queue) and SearchResult (add) —
	// both satisfy this without adapting, since Svelte/TS typing is structural.
	// `added_at`/`year` are mutually exclusive in practice (only one type has
	// each); whichever is present decides what displays as the item's year.
	export interface DetailPanelItem {
		id: number;
		// TMDB's id for the title, shown (and copyable) in the IDs section. Not `id`:
		// that is a queue row's own number, or a stand-in for a shared item, and is
		// only TMDB's on a search result, whose caller passes it here.
		tmdb_id?: number;
		title: string;
		poster_path: string | null;
		overview: string | null;
		media_type: 'movie' | 'tv';
		runtime_minutes: number | null;
		director?: string | null;
		director_id?: number | null;
		creator?: string | null;
		genres?: string[];
		cast?: CastMember[];
		imdb_id?: string | null;
		backdrop_path?: string | null;
		providers: Provider[];
		rentable?: boolean;
		release?: ReleaseInfo | null;
		seasons?: SeasonSummary[];
		watched_seasons?: number[];
		// Where you are inside a season (#134), "S3 E4": a queue show's own place,
		// or a shared item's list-wide one, which the caller resolves for it
		// (sharedEpisodeView) rather than this panel reading shared_episode.
		current_season?: number | null;
		current_episode?: number | null;
		added_at?: string;
		year?: string | null;
		watched_at?: string | null;
		/** This item's currently active personal list names (#274 PR2) —
		 * caller-precomputed via activeQueueTags(item), same convention as
		 * addedByEmail/addedByColor below. */
		activeQueueTags?: string[];
		in_library_at?: string | null;
		/** Shared lists only: other members who have this on their media
		 * server (display names, e.g. emails), so everyone on the list can
		 * see it's available even if it isn't on their own server. */
		inLibraryElsewhere?: string[];
		// Shared-list attribution (#236) — who added this title, resolved to a
		// display email + the same color used for its border in the list view.
		// Left unset for personal-queue items, where there's no one to attribute to.
		addedByEmail?: string | null;
		addedByColor?: string | null;
	}

	let {
		item,
		budgetHours,
		showSeasons,
		onToggleSeason,
		onStepEpisode,
		onClose,
		footer,
		notice,
		queueColors = {},
		sharedCollections = [],
		activeSharedCollectionIds = [],
		sharedListColors = {},
		onChooseLists,
		onSetInLibrary
	}: {
		item: DetailPanelItem;
		budgetHours: number;
		showSeasons: boolean;
		onToggleSeason?: (seasonNumber: number) => void;
		// #134: + (watched another episode) or − (take one back) on a season. Omitted
		// where there is no signed-in user to step for (the add page; a shared list
		// viewed signed out), so those season rows have no stepper.
		onStepEpisode?: (seasonNumber: number, delta: 1 | -1) => void;
		onClose: () => void;
		footer: Snippet<[DetailPanelItem]>;
		// A line, or a few, pinned just above the footer where a tap on a footer
		// button needs saying what it will do (a shared list's removal request,
		// #376). The caller supplies its own wrapper, so a snippet that has nothing
		// to say leaves no empty strip behind.
		notice?: Snippet<[DetailPanelItem]>;
		/** Colors for the personal-list chips below, keyed by list name. */
		queueColors?: Record<string, string>;
		sharedCollections?: { id: string; name: string }[];
		/** Which of `sharedCollections` this item is already a member of. */
		activeSharedCollectionIds?: string[];
		/** Colors for the shared-list chips below, keyed by collection id. */
		sharedListColors?: Record<string, string>;
		// Opens the focused Choose List dialog (ChooseListDialog.svelte) for
		// this item — this panel only displays current membership, it
		// doesn't mutate it directly. Rendering the List section at all is
		// gated on this being provided — add/+page.svelte's DetailPanel usage
		// passes neither this nor the display props, so its List section
		// doesn't render. The queue, the Lists page and shared lists pass them
		// (a shared list only when it was opened with a list context)
		// (#274 PR2 / #294-drag Choose List dialog).
		onChooseLists?: () => void;
		// Marks the title as on the user's own media server. Omitted (section
		// hidden) for add-page items; a shared list passes it for a signed-in member.
		onSetInLibrary?: (inLibrary: boolean) => Promise<void>;
	} = $props();

	// Where you are inside the one season you're partway through, or null (#134).
	const progress = $derived(
		item.media_type === 'tv'
			? episodeProgress({
					media_type: 'tv',
					seasons: item.seasons ?? [],
					watched_seasons: item.watched_seasons ?? [],
					current_season: item.current_season,
					current_episode: item.current_episode
				})
			: null
	);

	let overviewExpanded = $state(false);
	let posterExpanded = $state(false);
	let releasePopupOpen = $state(false);
	let libraryBusy = $state(false);

	// The IDs section's copy buttons: which id was just copied (or couldn't be), so
	// its button can say so for a moment. The id itself is `select-all` text, so a
	// copy that is refused still leaves a way to get it.
	const ids = $derived(titleIds(item));
	let copyResult = $state<{ key: string; ok: boolean } | null>(null);
	let copyTimer: ReturnType<typeof setTimeout> | undefined;

	async function copyId(key: string, value: string) {
		const ok = await copyText(value);
		copyResult = { key, ok };
		clearTimeout(copyTimer);
		copyTimer = setTimeout(() => (copyResult = null), 2000);
	}

	$effect(() => () => clearTimeout(copyTimer));

	async function toggleInLibrary(e: Event) {
		if (!onSetInLibrary) return;
		const checked = (e.currentTarget as HTMLInputElement).checked;
		libraryBusy = true;
		try {
			await onSetInLibrary(checked);
		} finally {
			libraryBusy = false;
		}
	}

	// IMDb person links (#180) — lazy-resolved on click, not batch-fetched for
	// every cast member up front (same amplification concern as #66/#73: most
	// of a title's ~9 cast+director names will never be clicked). One
	// in-flight resolve at a time is enough and keeps a flurry of taps from
	// opening several tabs at once.
	let resolvingPersonId: number | null = $state(null);

	async function openImdbPerson(personId: number) {
		if (resolvingPersonId !== null) return;
		resolvingPersonId = personId;
		try {
			const res = await fetch(`/api/person-external-id?id=${personId}`);
			if (res.ok) {
				const { imdb_id } = (await res.json()) as { imdb_id: string | null };
				if (imdb_id) {
					window.open(`https://www.imdb.com/name/${imdb_id}/`, '_blank', 'noopener,noreferrer');
				}
			}
		} catch {
			// Best-effort — same as any other cast member with no id to resolve
		} finally {
			resolvingPersonId = null;
		}
	}

	// A caller can switch `item` directly (e.g. clicking a different poster
	// while the panel is already open) without the panel ever closing, so this
	// component — not just `close()` — has to clear per-item UI state itself.
	//
	// #171: reset only when `item.id`'s *value* actually changes, not merely
	// when `item` is a new object with the same id — a caller can (and does,
	// e.g. app/+page.svelte's onSetCollection callback) reassign `item` to a
	// fresh object reference for the same title after a reload. Reading
	// `item.id` alone doesn't protect against that: Svelte reruns this effect
	// whenever the `item` prop itself is reassigned, regardless of whether
	// the id it reads back out is unchanged, so a naive version could still
	// stomp `collectionOpen` back to false immediately after Change… sets it.
	let lastItemId: number | undefined;
	$effect(() => {
		if (item.id === lastItemId) return;
		lastItemId = item.id;
		overviewExpanded = false;
		posterExpanded = false;
		releasePopupOpen = false;
		copyResult = null;
	});

	function close() {
		onClose();
		overviewExpanded = false;
		posterExpanded = false;
	}

	let displayYear = $derived(item.year ?? null);
	let hue = $derived(item.providers[0] ? providerHue(item.providers[0].provider_id) : null);
	// remainingRuntime is typed for the full WatchlistItem, but only reads
	// media_type/seasons/runtime_minutes/watched_seasons — all present here
	// (watched_seasons defaults to [] internally when absent, as it is for a
	// SearchResult that hasn't been added to the queue yet).
	let runtimeMins = $derived(
		remainingRuntime(item as unknown as Parameters<typeof remainingRuntime>[0])
	);
	let runtimePct = $derived(Math.min(100, (runtimeMins / (budgetHours * 60)) * 100));
	let lineColor = $derived(hue !== null ? `hsl(${hue} 60% 52%)` : '#374151');
	let dotColor = $derived(hue !== null ? `hsl(${hue} 70% 62%)` : '#4b5563');
	let chip = $derived(releaseChip(item.release ?? null));
</script>

<svelte:document
	onclick={(e) => {
		const t = e.target as Element;
		if (!t.closest('[data-detail-panel]') && !t.closest('[data-detail-trigger]')) close();
	}}
/>

<!-- Scrim — click-to-dismiss is a convenience only; the panel itself is
     already keyboard-reachable via the Close button (aria-label="Close",
     below) and via Escape (trapFocus's onEscape on the panel div), so this
     backdrop is deliberately not a second, nested interactive element. -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm" onclick={close}></div>

<!-- Panel: bottom sheet on mobile, right drawer on sm+ -->
<div
	class="fixed bottom-0 inset-x-0 z-50 flex max-h-[90vh] flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl dark:bg-gray-900 sm:inset-y-0 sm:right-0 sm:left-auto sm:w-[22rem] sm:max-h-none sm:rounded-t-none sm:rounded-l-2xl"
	data-detail-panel
	role="dialog"
	aria-modal="true"
	aria-labelledby="detail-panel-title"
	tabindex="-1"
	use:trapFocus={{ onEscape: close }}
>
	<!-- Title bar -->
	<div
		class="shrink-0 flex items-center justify-between border-b border-gray-100 px-4 py-3 dark:border-gray-800"
	>
		<h2
			id="detail-panel-title"
			class="truncate pr-2 text-sm font-semibold text-gray-900 dark:text-white"
		>
			{item.title}
		</h2>
		<button
			onclick={close}
			class="shrink-0 rounded-full p-1 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 transition-colors"
			aria-label="Close"
		>
			<svg class="h-4 w-4" viewBox="0 0 20 20" fill="currentColor"
				><path
					d="M6.28 5.22a.75.75 0 00-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 101.06 1.06L10 11.06l3.72 3.72a.75.75 0 101.06-1.06L11.06 10l3.72-3.72a.75.75 0 00-1.06-1.06L10 8.94 6.28 5.22z"
				/></svg
			>
		</button>
	</div>

	<!-- Scrollable content -->
	<div class="flex-1 overflow-y-auto">
		<!-- Backdrop hero (#133) — desktop-only (the drawer, not the mobile bottom
		     sheet, which is what a past attempt at this ate the vertical space
		     of; see CHANGELOG v0.4.0). Gated on the same sm: breakpoint the panel
		     itself switches layout at just above, not a separate one. w780 is
		     plenty sharp at the drawer's 22rem width without w1280's extra
		     weight. Fades into the panel's own background color at the bottom,
		     same colors as the panel's own bg-white/dark:bg-gray-900. -->
		{#if item.backdrop_path}
			<div class="relative hidden h-[200px] w-full overflow-hidden sm:block">
				<img src="{TMDB_IMG}/w780{item.backdrop_path}" alt="" class="h-full w-full object-cover" />
				<div
					class="absolute inset-0 bg-gradient-to-b from-transparent to-white dark:to-gray-900"
				></div>
			</div>
		{/if}
		<!-- Hero: poster + meta -->
		<div class="flex gap-3 px-4 pt-4 pb-3">
			{#if item.poster_path}
				<button
					class="w-20 shrink-0 self-start rounded-lg shadow-md overflow-hidden cursor-zoom-in"
					onclick={() => (posterExpanded = true)}
					aria-label="Expand poster"
				>
					<img
						src="{TMDB_IMG}/w185{item.poster_path}"
						alt={item.title}
						class="w-full h-full object-cover"
					/>
				</button>
			{/if}
			<div class="min-w-0">
				<div
					class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-gray-500 dark:text-gray-400"
				>
					{#if displayYear}<span>{displayYear}</span>{/if}
					<span class="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] font-medium dark:bg-gray-800"
						>{item.media_type === 'movie' ? '🎬 Movie' : '📺 TV'}</span
					>
					{#if item.director}
						{#if item.director_id}
							<button
								type="button"
								onclick={() => openImdbPerson(item.director_id!)}
								disabled={resolvingPersonId === item.director_id}
								class="hover:text-orange-500 hover:underline disabled:opacity-60"
							>
								Dir. {item.director}{resolvingPersonId === item.director_id ? '…' : ''}
							</button>
						{:else}
							<span>Dir. {item.director}</span>
						{/if}
					{/if}
					{#if item.creator}<span>Created by {item.creator}</span>{/if}
					{#if item.addedByEmail}
						<span class="inline-flex items-center gap-1">
							<span
								class="h-2 w-2 shrink-0 rounded-full"
								style="background:{item.addedByColor ?? '#9ca3af'}"
							></span>
							Added by {item.addedByEmail}
						</span>
					{/if}
					{#if item.imdb_id}
						<a
							href="https://www.imdb.com/title/{item.imdb_id}/"
							target="_blank"
							rel="noopener noreferrer"
							class="text-orange-500 hover:text-orange-400"
						>
							IMDb ↗
						</a>
					{/if}
				</div>
				{#if item.genres?.length}
					<div class="mt-1.5 flex flex-wrap gap-1">
						{#each item.genres as g (g)}
							<span
								class="rounded-full bg-gray-100 px-2 py-0.5 text-[10px] text-gray-500 dark:bg-gray-800 dark:text-gray-400"
								>{g}</span
							>
						{/each}
					</div>
				{/if}
			</div>
		</div>

		<div class="space-y-4 px-4 pb-4">
			<!-- List (#274 PR2's chip-toggle picker moved to ChooseListDialog.svelte
			     — this panel only displays current membership now and hands off
			     to that focused dialog for changes, #294-drag Choose List. -->
			{#if onChooseLists}
				{@const active = item.activeQueueTags ?? []}
				{@const activeShared = sharedCollections.filter((c) =>
					activeSharedCollectionIds.includes(c.id)
				)}
				<div>
					<span
						class="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400"
						>List</span
					>
					{#if active.length > 0 || activeShared.length > 0}
						<div class="mt-1.5 flex flex-wrap gap-1">
							{#each active as name (name)}
								<span
									class="rounded-full px-2 py-0.5 text-[10px] font-medium text-white"
									style="background:{queueColors[name] ?? '#f97316'}"
								>
									{name}
								</span>
							{/each}
							{#each activeShared as coll (coll.id)}
								{@const sharedColor = sharedListColors[coll.id] ?? '#9ca3af'}
								<span
									class="rounded-full border px-2 py-0.5 text-[10px] font-medium"
									style="border-color:{sharedColor}; color:{sharedColor}"
								>
									{coll.name}
								</span>
							{/each}
						</div>
					{:else}
						<p class="mt-1.5 text-xs text-gray-400 dark:text-gray-600">Not in any list yet.</p>
					{/if}
					<div class="mt-2 flex items-center gap-3">
						<button
							type="button"
							onclick={onChooseLists}
							class="text-[10px] font-medium text-orange-500 hover:text-orange-400"
						>
							Choose lists →
						</button>
						<button
							type="button"
							onclick={() => goto(resolve('/lists'))}
							class="text-[10px] font-medium text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
						>
							Manage lists →
						</button>
					</div>
				</div>
			{/if}

			<!-- Media server — manual "I have this on Jellyfin/Plex" mark. -->
			{#if onSetInLibrary}
				<label
					class="flex cursor-pointer items-center gap-2 text-xs text-gray-700 dark:text-gray-300"
				>
					<input
						type="checkbox"
						checked={Boolean(item.in_library_at)}
						onchange={toggleInLibrary}
						disabled={libraryBusy}
						class="h-4 w-4 rounded border-gray-300 accent-orange-500 disabled:opacity-50 dark:border-gray-600"
					/>
					<span>On my media server</span>
					{#if item.in_library_at}
						<span class="text-[10px] text-gray-400 dark:text-gray-500">
							since {new Date(item.in_library_at).toLocaleDateString()}
						</span>
					{/if}
				</label>
			{/if}
			{#if item.inLibraryElsewhere?.length}
				<p class="-mt-2 text-xs text-gray-600 dark:text-gray-400">
					<span aria-hidden="true">📀</span>
					On {item.inLibraryElsewhere.join(', ')}'s media server
				</p>
			{/if}

			<!-- Overview -->
			{#if item.overview}
				<div>
					<p
						class="text-xs leading-relaxed text-gray-600 dark:text-gray-400
						{overviewExpanded ? '' : 'line-clamp-4'}"
					>
						{item.overview}
					</p>
					{#if item.overview.length > 200}
						<button
							onclick={() => (overviewExpanded = !overviewExpanded)}
							class="mt-1 text-[10px] font-medium text-orange-500 hover:text-orange-400"
							>{overviewExpanded ? 'Less' : 'More'}</button
						>
					{/if}
				</div>
			{/if}

			<!-- Runtime lollipop, relative to the monthly budget -->
			<div class="flex items-center gap-2">
				<div class="relative flex-1">
					<div class="h-px w-full bg-gray-200 dark:bg-gray-800"></div>
					<div
						class="absolute top-0 left-0 h-px transition-all duration-300"
						style="width:{runtimePct}%; background:{lineColor}; opacity:0.75;"
					></div>
					<div
						class="absolute top-1/2 -translate-y-1/2 h-1.5 w-1.5 rounded-full transition-all duration-300"
						style="left:{runtimePct}%; margin-left:-3px; background:{dotColor};"
					></div>
				</div>
				<span class="shrink-0 text-[10px] tabular-nums text-gray-500">
					{formatRuntime(runtimeMins, item.media_type)}
					{#if item.runtime_minutes && item.media_type === 'tv'}<span
							class="text-gray-500 dark:text-gray-400"
						>
							/ {formatRuntime(item.runtime_minutes, item.media_type)}</span
						>{/if}
				</span>
			</div>

			<!-- Cast -->
			{#if item.cast?.length}
				<div>
					<p class="mb-2 panel-label">Cast</p>
					<div class="flex gap-2 overflow-x-auto pb-1">
						{#each item.cast as c (c.name)}
							<div class="flex shrink-0 flex-col items-center gap-1 w-14">
								<div class="h-12 w-12 overflow-hidden rounded-full bg-gray-200 dark:bg-gray-800">
									{#if c.profile_path}
										<img
											src="{TMDB_IMG}/w185{c.profile_path}"
											alt={c.name}
											class="h-full w-full object-cover"
										/>
									{:else}
										<div
											class="flex h-full w-full items-center justify-center text-lg text-gray-400"
										>
											👤
										</div>
									{/if}
								</div>
								{#if c.id}
									<button
										type="button"
										onclick={() => openImdbPerson(c.id!)}
										disabled={resolvingPersonId === c.id}
										class="text-center text-[9px] font-medium leading-tight text-gray-700 line-clamp-2 hover:text-orange-500 hover:underline disabled:opacity-60 dark:text-gray-300"
									>
										{c.name}{resolvingPersonId === c.id ? '…' : ''}
									</button>
								{:else}
									<p
										class="text-center text-[9px] font-medium leading-tight text-gray-700 dark:text-gray-300 line-clamp-2"
									>
										{c.name}
									</p>
								{/if}
								<p
									class="text-center text-[9px] leading-tight text-gray-500 dark:text-gray-400 line-clamp-1"
								>
									{c.character}
								</p>
							</div>
						{/each}
					</div>
				</div>
			{:else if !item.cast}
				<p class="text-[10px] text-gray-500 dark:text-gray-400">
					Run <strong>Settings → Refresh Data</strong> to load cast info.
				</p>
			{/if}

			<!-- Where to watch -->
			<div>
				<p class="mb-2 panel-label">Where to watch</p>
				{#if item.providers.length}
					<div class="flex flex-wrap gap-2">
						{#each item.providers as p (p.provider_id)}
							<div class="flex items-center gap-1.5">
								<img
									src="{TMDB_IMG}/w92{p.logo_path}"
									alt={p.provider_name}
									class="h-6 w-6 rounded-lg"
								/>
								<span class="text-xs text-gray-600 dark:text-gray-400">{p.provider_name}</span>
							</div>
						{/each}
					</div>
				{:else if item.rentable}
					<p class="text-xs text-gray-500">💲 Available to rent or buy</p>
				{:else}
					<div class="space-y-1">
						<p class="text-xs text-gray-500">🚫 Not on streaming services</p>
						<div class="flex gap-3">
							<a
								href="https://www.kanopy.com/en/search?query={encodeURIComponent(item.title)}"
								target="_blank"
								rel="noopener noreferrer"
								class="text-xs text-orange-500 hover:text-orange-400">Kanopy →</a
							>
							<a
								href="https://www.hoopladigital.com/search?q={encodeURIComponent(item.title)}"
								target="_blank"
								rel="noopener noreferrer"
								class="text-xs text-orange-500 hover:text-orange-400">Hoopla →</a
							>
						</div>
					</div>
				{/if}
			</div>

			{#if showSeasons}
				<!-- Seasons with episode counts -->
				{#if item.media_type === 'tv' && (item.seasons?.length || chip)}
					<div>
						<p class="mb-2 panel-label">Seasons</p>
						<div class="space-y-1">
							{#each (item.seasons ?? []).filter((s) => s.episode_count > 0 && (!chip || item.release?.next_season == null || s.season_number < item.release.next_season)) as season (season.season_number)}
								{@const watched = (item.watched_seasons ?? []).includes(season.season_number)}
								{@const here = progress?.season === season.season_number ? progress : null}
								<div class="flex items-center gap-2">
									<button
										class="inline-flex items-center rounded px-1.5 py-0.5 text-[9px] font-semibold leading-none transition-colors
											{watched
											? 'bg-teal-100 text-teal-700 dark:bg-teal-900/60 dark:text-teal-400'
											: 'bg-gray-100 text-gray-500 hover:text-gray-700 dark:bg-gray-800 dark:text-gray-500 dark:hover:text-gray-300'}"
										onclick={() => onToggleSeason?.(season.season_number)}
									>
										{watched ? '✓' : 'S'}{season.season_number}
									</button>
									<span
										class="text-xs {here
											? 'font-medium text-gray-700 dark:text-gray-200'
											: 'text-gray-500 dark:text-gray-400'}"
										>{here
											? `E${here.episode} of ${season.episode_count}`
											: `${season.episode_count} eps`}</span
									>
									{#if onStepEpisode && !watched}
										<span class="ml-auto inline-flex items-center gap-1">
											{#if here}
												<button
													type="button"
													class="h-7 w-7 rounded bg-gray-100 text-sm leading-none text-gray-600 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700"
													aria-label="One episode back in season {season.season_number}"
													onclick={() => onStepEpisode(season.season_number, -1)}>−</button
												>
											{/if}
											<button
												type="button"
												class="h-7 w-7 rounded bg-gray-100 text-sm leading-none text-gray-600 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700"
												aria-label="Watched another episode of season {season.season_number}"
												title={here ? 'Watched another episode' : 'Watched the first episode'}
												onclick={() => onStepEpisode(season.season_number, 1)}>+</button
											>
										</span>
									{/if}
								</div>
							{/each}
							{#if chip}
								{@const nextSeasonData = (item.seasons ?? []).find(
									(s) => s.season_number === item.release?.next_season
								)}
								<div class="flex items-center gap-2">
									<button
										class="relative inline-flex items-center rounded px-1.5 py-0.5 text-[9px] font-semibold leading-none ring-1 transition-colors
											{releasePopupOpen
											? 'bg-orange-100 text-orange-700 ring-orange-400 dark:bg-orange-950/40 dark:text-orange-300 dark:ring-orange-500'
											: 'text-orange-600 ring-orange-300 hover:bg-orange-50 dark:text-orange-500 dark:ring-orange-700 dark:hover:bg-orange-950/30'}"
										onclick={() => (releasePopupOpen = !releasePopupOpen)}
										data-release-popup
									>
										{item.release?.next_season != null ? `S${item.release.next_season}` : 'Next'}
										{#if releasePopupOpen}
											<div
												class="absolute top-full left-0 z-20 mt-1 w-max max-w-[14rem] rounded-lg bg-white px-2.5 py-1.5 text-[10px] leading-snug text-gray-700 shadow-lg ring-1 ring-gray-200 dark:bg-gray-900 dark:text-gray-300 dark:ring-gray-700"
											>
												{chip}
											</div>
										{/if}
									</button>
									{#if nextSeasonData?.episode_count}
										<span class="text-xs text-gray-500 dark:text-gray-400"
											>{nextSeasonData.episode_count} eps</span
										>
									{/if}
									<span class="text-xs text-orange-500 dark:text-orange-400">{chip}</span>
								</div>
							{/if}
						</div>
					</div>
				{/if}
			{:else if chip}
				<!-- Simpler release-info line for panels with no season-tracking UI -->
				<p class="text-xs text-amber-600 dark:text-amber-400">{chip}</p>
			{/if}

			<!-- IDs — the title's TMDB and IMDb ids, to paste into another tool. The
			     same on every surface that shows the panel; a row is left out when the
			     title has no such id (an older title may have no IMDb one yet). -->
			{#if ids.length}
				<div>
					<p class="mb-1.5 panel-label">IDs</p>
					<dl class="space-y-1.5">
						{#each ids as id (id.key)}
							{@const result = copyResult?.key === id.key ? copyResult : null}
							<div class="flex items-center gap-2 text-xs">
								<dt class="w-20 shrink-0 text-gray-500 dark:text-gray-400">{id.label}</dt>
								<dd
									class="min-w-0 flex-1 truncate font-mono text-gray-700 select-all dark:text-gray-300"
								>
									{id.value}
								</dd>
								<button
									type="button"
									onclick={() => copyId(id.key, id.value)}
									aria-label="Copy {id.label} ID {id.value}"
									class="shrink-0 rounded px-2 py-1 text-[10px] font-medium transition-colors
										{result?.ok
										? 'bg-teal-100 text-teal-700 dark:bg-teal-900/60 dark:text-teal-400'
										: result
											? 'bg-red-100 text-red-600 dark:bg-red-900/40 dark:text-red-400'
											: 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700'}"
								>
									{result ? (result.ok ? 'Copied ✓' : 'Couldn’t copy') : 'Copy'}
								</button>
							</div>
						{/each}
					</dl>
				</div>
			{/if}
		</div>
	</div>

	{#if notice}{@render notice(item)}{/if}

	<!-- Sticky footer actions (caller-supplied — differs per page) -->
	<div class="shrink-0 border-t border-gray-100 px-4 py-3 dark:border-gray-800 flex gap-2">
		{@render footer(item)}
	</div>
</div>

<!-- Poster lightbox — click-anywhere-to-dismiss doesn't need its own
     key handler since the element already has a real role/tabindex and a
     working keyboard dismissal path (Escape, via trapFocus's onEscape);
     a11y_no_static_element_interactions doesn't fire here at all because
     role="dialog" makes this a non-static element already. -->
{#if posterExpanded && item.poster_path}
	<!-- svelte-ignore a11y_click_events_have_key_events -->
	<div
		class="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-6 backdrop-blur-sm cursor-zoom-out"
		onclick={() => (posterExpanded = false)}
		role="dialog"
		aria-modal="true"
		aria-label="{item.title} poster, enlarged"
		tabindex="-1"
		use:trapFocus={{ onEscape: () => (posterExpanded = false) }}
	>
		<img
			src="{TMDB_IMG}/w500{item.poster_path}"
			alt={item.title}
			class="max-h-full max-w-full rounded-xl shadow-2xl"
		/>
	</div>
{/if}
