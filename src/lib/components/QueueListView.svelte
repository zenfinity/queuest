<script lang="ts">
	import type { Snippet } from 'svelte';
	import { flip } from 'svelte/animate';
	import { dragHandleZone, TRIGGERS } from 'svelte-dnd-action';
	import type { WatchlistItem } from '$lib/types';
	import { TMDB_IMG, formatRuntime } from '$lib/tmdb';
	import { resolvedHue } from '$lib/colors';
	import { remainingRuntime, releaseChip, hms, DEFAULT_RUNTIME } from '$lib/progress';
	import { motion } from '$lib/motion.svelte';
	import { watchButtonLabel, watchButtonTitle, watchState } from '$lib/caught-up';
	import type { ItemChips } from '$lib/queue-actions';
	import { dragSession, endDragSession } from '$lib/drag-session.svelte';
	import { account } from '$lib/account.svelte';
	import { memberColor } from '$lib/queue-colors';
	import DragHandle from './DragHandle.svelte';

	let {
		items,
		budgetHours,
		busy,
		chipsByItemId = new Map<number, ItemChips>(),
		selectMode = false,
		selected = new Set<number>(),
		dragBusy = false,
		onToggle,
		onRemove,
		removeLabel = 'Remove',
		onOpenDetail,
		onToggleSelect,
		onReorder,
		onDragStart,
		seasonPicker,
		handleColor,
		handleTitle,
		badge,
		actionsBefore,
		removeAction,
		libraryTitle = 'On your media server'
	}: {
		items: WatchlistItem[];
		budgetHours: number;
		busy: Set<number>;
		/** Per-item list chips (personal stored + shared derived), keyed by
		 * item.id — precomputed by the caller once per visible-items recompute
		 * rather than re-derived per row (#274 PR2). */
		chipsByItemId?: Map<number, ItemChips>;
		selectMode?: boolean;
		selected?: Set<number>;
		/** True while the caller is persisting a reorder — pauses the drag
		 * zone so a second gesture can't start mid-write. Drag itself is
		 * otherwise always available (handles are persistent, not gated to
		 * any particular sort mode — picking one up switches to Rank). */
		dragBusy?: boolean;
		onToggle: (item: WatchlistItem) => Promise<void>;
		onRemove: (item: WatchlistItem) => Promise<void>;
		/** What the ✕ button is called for assistive tech and the tooltip — a list
		 * page passes "Remove from {list}" since there ✕ only unlists (#330). */
		removeLabel?: string;
		onOpenDetail: (item: WatchlistItem) => void;
		onToggleSelect?: (item: WatchlistItem) => void;
		/** Fires once a drag gesture settles, with the full new order. */
		onReorder?: (newOrder: WatchlistItem[]) => void;
		/** Fires once, at the very start of a drag gesture, before any
		 * reorder tracking, with the id of the item that was picked up — the
		 * caller's chance to snapshot the current visual order into place and
		 * switch sort to Rank without a jump (see queue-actions.ts's
		 * snapshotSortOrderLocally), and to populate the drop-zone action bar
		 * (drag-session.svelte.ts) with actions bound to this item. */
		onDragStart?: (id: number) => void;
		/** The season chips row; surfaces without season progress omit it. */
		seasonPicker?: Snippet<[WatchlistItem]>;
		/** Extras a surface can add without forking the card (#334). All optional;
		 * the queue and personal lists pass none of them. The shared-list page
		 * uses them for what only a shared list has: the member-color edge and
		 * "Added by" tooltip, the New badge, watcher avatars, the ☆ ranking
		 * button, and an owner-only two-tap ✕. */
		/** Whose card this is, as the color of its drag handle (#338). Defaults to
		 * your own member color; a shared list passes the member who added the title. */
		handleColor?: (item: WatchlistItem) => string | null;
		/** Tooltip for the drag handle, e.g. "Added by …". */
		handleTitle?: (item: WatchlistItem) => string | undefined;
		/** A small badge: over the poster's corner in the grid, beside the title in the list. */
		badge?: Snippet<[WatchlistItem, 'grid' | 'row']>;
		/** Buttons placed before Watched in the action row. */
		actionsBefore?: Snippet<[WatchlistItem]>;
		/** Replaces the ✕ button entirely (it can render nothing). */
		removeAction?: Snippet<[WatchlistItem]>;
		/** Tooltip for the 📀 icon; defaults to "On your media server". */
		libraryTitle?: string;
	} = $props();

	let libraryPopupId: number | null = $state(null);
	// Your own member color, for handles with no other owner (the queue, personal
	// lists). Null with sync off, so the handle stays plain gray.
	let ownColor = $derived(account.id ? memberColor(account.id) : null);

	// See QueueGridView.svelte for why this is a writable $derived rather
	// than plain $state.
	let dndItems = $derived(items);
	const flipDurationMs = $derived(motion.reduced ? 0 : 250);
	function handleDndConsider(
		e: CustomEvent<{ items: WatchlistItem[]; info: { trigger: TRIGGERS; id: string } }>
	) {
		if (e.detail.info.trigger === TRIGGERS.DRAG_STARTED) onDragStart?.(Number(e.detail.info.id));
		dndItems = e.detail.items;
	}
	function handleDndFinalize(
		e: CustomEvent<{ items: WatchlistItem[]; info: { trigger: TRIGGERS } }>
	) {
		// See QueueGridView.svelte's identical branch — the drop-target tile,
		// if any, is decided by real elementsFromPoint hit-testing, not by
		// svelte-dnd-action's own cross-zone matching.
		const targetedAction = dragSession.actions.find((a) => a.label === dragSession.targetedLabel);
		endDragSession();
		if (targetedAction) {
			dndItems = items;
			targetedAction.run();
			return;
		}
		dndItems = e.detail.items;
		onReorder?.(dndItems);
	}
</script>

<svelte:document
	onclick={(e) => {
		const t = e.target as Element;
		if (!t.closest('[data-library-popup]')) libraryPopupId = null;
	}}
/>

{#snippet rowContent(item: WatchlistItem)}
	{@const chips = chipsByItemId.get(item.id)}
	{@const rt = remainingRuntime(item)}
	{@const pct = Math.min(100, (rt / (budgetHours * 60)) * 100)}
	{@const hue = resolvedHue(item.providers[0]?.provider_id ?? null)}
	{@const lineColor = hue !== null ? `hsl(${hue} 60% 52%)` : '#9ca3af'}
	{@const dotColor = hue !== null ? `hsl(${hue} 70% 62%)` : '#6b7280'}
	<!-- Row 1: poster · title · actions -->
	{@const isSelected = selected.has(item.id)}
	<div class="flex items-center gap-3">
		{#if !selectMode}
			<DragHandle
				variant="row"
				label={item.title}
				color={handleColor ? handleColor(item) : ownColor}
				title={handleTitle?.(item)}
			/>
		{/if}
		{#if selectMode}
			<span
				class="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 text-xs font-bold {isSelected
					? 'border-orange-500 bg-orange-500 text-white'
					: 'border-gray-300 text-transparent dark:border-gray-600'}"
			>
				✓
			</span>
		{/if}
		<div class="relative h-12 w-8 shrink-0 overflow-hidden rounded bg-gray-200 dark:bg-gray-800">
			{#if item.poster_path}
				<img
					src="{TMDB_IMG}/w92{item.poster_path}"
					alt={item.title}
					loading="lazy"
					decoding="async"
					class="h-full w-full object-cover"
				/>
			{:else}
				<div
					class="flex h-full w-full items-center justify-center text-sm text-gray-400 dark:text-gray-600"
				>
					🎬
				</div>
			{/if}
		</div>
		<button
			class="min-w-0 flex-1 text-left text-sm font-medium leading-tight hover:text-orange-500 transition-colors"
			onclick={(e) => {
				e.stopPropagation();
				if (selectMode) onToggleSelect?.(item);
				else onOpenDetail(item);
			}}
			data-detail-trigger>{item.title}</button
		>
		{#if badge}{@render badge(item, 'row')}{/if}
		{#if watchState(item) === 'watched'}
			<span
				class="shrink-0 rounded bg-teal-100 px-1.5 py-0.5 text-[10px] font-semibold text-teal-700 dark:bg-teal-900/60 dark:text-teal-400"
				>✓</span
			>
		{:else if watchState(item) === 'caught-up'}
			<span
				class="shrink-0 rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700 dark:bg-blue-900/60 dark:text-blue-300"
				>Caught up</span
			>
		{/if}
		{#if !selectMode}
			<div class="flex shrink-0 gap-1">
				{#if actionsBefore}{@render actionsBefore(item)}{/if}
				<button
					class="rounded bg-gray-100 px-2 py-1 text-[10px] font-medium text-gray-700 transition-colors hover:bg-gray-200 disabled:opacity-40 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700"
					disabled={busy.has(item.id)}
					title={watchButtonTitle(item)}
					onclick={(e) => {
						e.stopPropagation();
						onToggle(item);
					}}
				>
					{watchButtonLabel(item, 'row')}
				</button>
				{#if removeAction}
					{@render removeAction(item)}
				{:else}
					<button
						class="rounded bg-gray-100 px-1.5 py-1 text-[10px] text-gray-500 transition-colors hover:bg-red-100 hover:text-red-600 disabled:opacity-40 dark:bg-gray-800 dark:text-gray-400 dark:hover:bg-red-900/50 dark:hover:text-red-400"
						disabled={busy.has(item.id)}
						onclick={(e) => {
							e.stopPropagation();
							onRemove(item);
						}}
						aria-label={removeLabel}
						title={removeLabel}>✕</button
					>
				{/if}
			</div>
		{/if}
	</div>

	<!-- Row 2: type chip · provider icons · sparkline · runtime -->
	<div class="ml-11 mt-1.5 flex items-center gap-2">
		<span
			class="shrink-0 rounded bg-gray-100 px-1 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-gray-500 dark:bg-gray-800 dark:text-gray-400"
		>
			{item.media_type === 'movie' ? '🎬' : '📺'}
		</span>
		{#if item.notes}<span class="shrink-0 text-xs leading-none" title="Has a note">📝</span>{/if}
		{#if item.in_library_at}<span class="shrink-0 text-xs leading-none" title={libraryTitle}
				>📀</span
			>{/if}
		{#if item.providers.length > 0}
			<div class="flex shrink-0 gap-0.5">
				{#each item.providers.slice(0, 3) as p (p.provider_id)}
					<img
						src="{TMDB_IMG}/w92{p.logo_path}"
						alt={p.provider_name}
						title={p.provider_name}
						class="h-3.5 w-3.5 rounded"
					/>
				{/each}
				{#if item.providers.length > 3}
					<span class="text-[9px] text-gray-500 dark:text-gray-400"
						>+{item.providers.length - 3}</span
					>
				{/if}
			</div>
		{:else if item.rentable}
			<span class="shrink-0 text-xs leading-none" title="Rent/Buy only">💲</span>
		{:else}
			{@const isOpen = libraryPopupId === item.id}
			<div class="relative shrink-0" data-library-popup>
				<button
					class="text-xs leading-none transition-opacity hover:opacity-60"
					onclick={(e) => {
						e.stopPropagation();
						libraryPopupId = isOpen ? null : item.id;
					}}
					title="Not on streaming services">🚫</button
				>
				{#if isOpen}
					<div
						class="absolute top-full left-0 z-20 mt-1 w-max rounded-lg bg-white px-3 py-2 shadow-lg ring-1 ring-gray-200 dark:bg-gray-900 dark:ring-gray-700"
					>
						<p class="mb-1.5 text-[10px] font-semibold text-gray-500 dark:text-gray-400">
							Check your library
						</p>
						<div class="flex flex-col gap-1">
							<a
								href="https://www.kanopy.com/en/search?query={encodeURIComponent(item.title)}"
								target="_blank"
								rel="noopener noreferrer"
								class="text-[11px] text-gray-600 hover:text-orange-500 dark:text-gray-400 dark:hover:text-orange-400"
								>Kanopy →</a
							>
							<a
								href="https://www.hoopladigital.com/search?q={encodeURIComponent(item.title)}"
								target="_blank"
								rel="noopener noreferrer"
								class="text-[11px] text-gray-600 hover:text-orange-500 dark:text-gray-400 dark:hover:text-orange-400"
								>Hoopla →</a
							>
						</div>
					</div>
				{/if}
			</div>
		{/if}
		<div class="relative min-w-0 flex-1">
			<div class="h-px w-full bg-gray-200 dark:bg-gray-800"></div>
			<div
				class="absolute top-0 left-0 h-px transition-all duration-300"
				style="width:{pct}%; background:{lineColor}; opacity:0.7;"
			></div>
			<div
				class="absolute top-1/2 -translate-y-1/2 h-1.5 w-1.5 rounded-full transition-all duration-300"
				style="left:{pct}%; margin-left:-3px; background:{dotColor};"
			></div>
		</div>
		<span class="shrink-0 w-12 text-right text-[10px] tabular-nums text-gray-500">
			{#if item.runtime_minutes}
				{formatRuntime(remainingRuntime(item), item.media_type)}
			{:else}
				<span class="italic">~{hms(DEFAULT_RUNTIME[item.media_type])}</span>
			{/if}
		</span>
	</div>

	<!-- Row 3: release chip (movies only; TV shows it in the season chip row) -->
	{#if item.media_type === 'movie' && releaseChip(item.release)}
		<p class="ml-11 mt-0.5 text-[10px] leading-snug text-amber-500 dark:text-amber-400">
			{releaseChip(item.release)}
		</p>
	{/if}

	<!-- Row 4: season picker -->
	{#if seasonPicker && item.media_type === 'tv' && (item.seasons?.length || releaseChip(item.release))}
		<div class="ml-11 mt-1">
			{@render seasonPicker(item)}
		</div>
	{/if}

	<!-- Row 5: list chips (#274 PR2) — personal (filled) and shared-derived
	     (outlined) as visually distinct clusters, since a promoted personal
	     list and its same-named shared counterpart can both be active on one
	     item at once and would otherwise look like an accidental duplicate. -->
	{#if chips && (chips.personal.length || chips.shared.length)}
		<div class="ml-11 mt-1 flex flex-col gap-1">
			{#if chips.personal.length}
				<div class="flex flex-wrap gap-1">
					{#each chips.personal as chip (chip.name)}
						<span
							class="rounded-full px-1.5 py-0.5 text-[9px] font-medium text-white"
							style="background:{chip.color}"
						>
							{chip.name}
						</span>
					{/each}
				</div>
			{/if}
			{#if chips.shared.length}
				<div class="flex flex-wrap gap-1">
					{#each chips.shared as chip (chip.name)}
						<span
							class="rounded-full border px-1.5 py-0.5 text-[9px] font-medium"
							style="border-color:{chip.color}; color:{chip.color}"
						>
							{chip.name}
						</span>
					{/each}
				</div>
			{/if}
		</div>
	{/if}
{/snippet}

<div
	class="divide-y divide-gray-200 overflow-hidden rounded-xl dark:divide-gray-800/60"
	use:dragHandleZone={{
		items: dndItems,
		// See QueueGridView.svelte's identical option — deliberately not the
		// same flipDurationMs passed to animate:flip below, kept fast for a
		// responsive live reorder preview.
		flipDurationMs: 0,
		dragDisabled: dragBusy,
		dropTargetStyle: {},
		dropFromOthersDisabled: true,
		delayTouchStart: true,
		// See QueueGridView.svelte's identical option — the handle sits at
		// the row's leading edge, not its center, so hit-testing needs the
		// real cursor position to reliably reach the drop-zone action bar.
		useCursorForDetection: true
	}}
	onconsider={handleDndConsider}
	onfinalize={handleDndFinalize}
>
	{#each dndItems as item (item.id)}
		<!-- Row click is a convenience only — the title button inside rowContent
		     (data-detail-trigger) is the real, keyboard-reachable trigger for the same
		     action, so this div is deliberately not a second, nested interactive element. -->
		<!-- svelte-ignore a11y_click_events_have_key_events -->
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div
			animate:flip={{ duration: flipDurationMs }}
			class="flex flex-col bg-white px-3 py-2.5 transition-colors hover:bg-gray-50 dark:bg-gray-900/40 dark:hover:bg-gray-900/80 cursor-pointer {selectMode &&
			selected.has(item.id)
				? '!bg-orange-50 dark:!bg-orange-950/30'
				: ''}"
			onclick={(e) => {
				e.stopPropagation();
				if (selectMode) onToggleSelect?.(item);
				else onOpenDetail(item);
			}}
		>
			{@render rowContent(item)}
		</div>
	{/each}
</div>
