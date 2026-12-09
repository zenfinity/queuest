<script lang="ts">
	// The detail panel for a title in your own queue — the same panel from the
	// queue page and from a personal list on the Lists page (#134 follow-up). Both
	// used to assemble it by hand, line for line: the live item, the season and
	// episode wiring, the media-server mark, the Watched button. Only what Remove
	// *does* differs, and the page says so through `onRemove`: take it off the
	// queue, or off the list the panel was opened from.
	import { itemKey, activeQueueTags, type WatchlistItem } from '$lib/types';
	import { watchState, watchButtonLabel, watchButtonTitle } from '$lib/caught-up';
	import {
		toggleSeasonProgress,
		stepEpisodeProgress,
		toggleWatched,
		setItemInLibrary,
		type QueueActionDeps
	} from '$lib/queue-actions';
	import DetailPanel from './DetailPanel.svelte';
	import DetailWatchedButton from './DetailWatchedButton.svelte';
	import DetailRemoveButton from './DetailRemoveButton.svelte';

	let {
		opened,
		items,
		deps,
		busy,
		budgetHours,
		queueColors,
		sharedCollections,
		sharedListColors,
		sharedMembership,
		onChooseLists,
		onRemove,
		onClose
	}: {
		/** The title the panel was opened on; only the fallback for one that has
		 * since left the queue (see `di`). */
		opened: WatchlistItem;
		items: WatchlistItem[];
		deps: QueueActionDeps;
		busy: { has(id: number): boolean };
		budgetHours: number;
		queueColors: Record<string, string>;
		sharedCollections: { id: string; name: string }[];
		sharedListColors: Record<string, string>;
		sharedMembership: Map<string, { id: string }[]>;
		onChooseLists: (item: WatchlistItem) => void;
		/** What Remove does on this page. Omit it and the panel has no Remove. The
		 * panel closes once it resolves. */
		onRemove?: (item: WatchlistItem) => Promise<void>;
		onClose: () => void;
	} = $props();

	// Follows the live queue rather than the copy taken when the panel opened, so a
	// season tick or an episode step shows in the panel as it happens (#134). The
	// opened copy is only the fallback for a title that has since left the queue.
	const di = $derived(items.find((i) => i.id === opened.id) ?? opened);
</script>

<DetailPanel
	item={{ ...di, activeQueueTags: activeQueueTags(di) }}
	{budgetHours}
	showSeasons={true}
	onToggleSeason={(seasonNum) => toggleSeasonProgress(di, seasonNum, deps)}
	onStepEpisode={(seasonNum, delta) => stepEpisodeProgress(di, seasonNum, delta, deps)}
	{onClose}
	{queueColors}
	onChooseLists={() => onChooseLists(di)}
	onSetInLibrary={(inLibrary) => setItemInLibrary(di, inLibrary, deps)}
	{sharedCollections}
	activeSharedCollectionIds={sharedMembership.get(itemKey(di))?.map((c) => c.id) ?? []}
	{sharedListColors}
>
	{#snippet footer(item)}
		<DetailWatchedButton
			active={watchState(item) !== 'none'}
			label={watchButtonLabel(item, 'detail')}
			title={watchButtonTitle(item)}
			disabled={busy.has(item.id)}
			onclick={() => toggleWatched(di, deps)}
		/>
		{#if onRemove}
			<DetailRemoveButton
				disabled={busy.has(item.id)}
				onclick={async () => {
					await onRemove(di);
					onClose();
				}}
			/>
		{/if}
	{/snippet}
</DetailPanel>
