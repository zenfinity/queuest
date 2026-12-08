<script lang="ts">
	// The season chips row (S1 / ✓S2, plus the next-season release chip) shared by
	// every surface that shows a TV title's progress: the queue, personal lists
	// and, since #329, shared lists. It was three copies of the same markup.
	// What a tap does is the caller's: the queue writes your own progress, a
	// shared list writes it to your entry on that list.
	import { episodeProgress, releaseChip } from '$lib/progress';
	import type { WatchlistItem } from '$lib/types';

	let {
		item,
		onToggle
	}: {
		item: Pick<
			WatchlistItem,
			| 'media_type'
			| 'seasons'
			| 'release'
			| 'watched_seasons'
			| 'current_season'
			| 'current_episode'
		>;
		onToggle: (seasonNumber: number) => void;
	} = $props();

	const chip = $derived(releaseChip(item.release));
	// The season you're partway through, if any (#134): its chip says which episode.
	const progress = $derived(episodeProgress(item));
	let popupOpen = $state(false);
	let popupButton: HTMLButtonElement | undefined = $state();

	// Closes on any click outside this chip. Listens only while open, so a page of
	// cards doesn't carry a document listener per card.
	$effect(() => {
		if (!popupOpen) return;
		const close = (e: MouseEvent) => {
			if (!popupButton?.contains(e.target as Node)) popupOpen = false;
		};
		document.addEventListener('click', close);
		return () => document.removeEventListener('click', close);
	});
</script>

{#if item.media_type === 'tv' && (item.seasons?.length || chip)}
	<div class="flex flex-wrap gap-0.5 pt-0.5">
		{#each (item.seasons ?? []).filter((s) => s.episode_count > 0 && (!chip || item.release?.next_season == null || s.season_number < item.release.next_season)) as season (season.season_number)}
			{@const watched = (item.watched_seasons ?? []).includes(season.season_number)}
			{@const here = progress?.season === season.season_number ? progress : null}
			<button
				class="inline-flex items-center rounded px-1.5 py-0.5 text-[9px] font-semibold leading-none transition-colors
					{watched
					? 'bg-teal-100 text-teal-700 dark:bg-teal-900/60 dark:text-teal-400'
					: here
						? 'bg-orange-100 text-orange-700 hover:text-orange-800 dark:bg-orange-950/40 dark:text-orange-300 dark:hover:text-orange-200'
						: 'bg-gray-100 text-gray-500 hover:text-gray-700 dark:bg-gray-800 dark:text-gray-500 dark:hover:text-gray-300'}"
				onclick={(e) => {
					e.stopPropagation();
					onToggle(season.season_number);
				}}
				title={here
					? `${season.name} · episode ${here.episode} of ${season.episode_count}`
					: `${season.name} · ${season.episode_count} eps`}
			>
				{watched ? '✓' : 'S'}{season.season_number}{here ? ` E${here.episode}` : ''}
			</button>
		{/each}
		{#if chip}
			<button
				bind:this={popupButton}
				class="relative inline-flex items-center rounded px-1.5 py-0.5 text-[9px] font-semibold leading-none ring-1 transition-colors
					{popupOpen
					? 'bg-orange-100 text-orange-700 ring-orange-400 dark:bg-orange-950/40 dark:text-orange-300 dark:ring-orange-500'
					: 'text-orange-600 ring-orange-300 hover:bg-orange-50 dark:text-orange-500 dark:ring-orange-700 dark:hover:bg-orange-950/30'}"
				onclick={(e) => {
					e.stopPropagation();
					popupOpen = !popupOpen;
				}}
			>
				{item.release?.next_season != null ? `S${item.release.next_season}` : 'Next'}
				{#if popupOpen}
					<div
						class="absolute top-full left-0 z-20 mt-1 w-max max-w-[14rem] rounded-lg bg-white px-2.5 py-1.5 text-[10px] leading-snug text-gray-700 shadow-lg ring-1 ring-gray-200 dark:bg-gray-900 dark:text-gray-300 dark:ring-gray-700"
					>
						{chip}
					</div>
				{/if}
			</button>
		{/if}
	</div>
{/if}
