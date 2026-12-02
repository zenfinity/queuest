<script lang="ts">
	// A shared list's presence in the Queue view (#189 follow-up) — collapsed
	// by default and only fetched/decrypted on first expand, so having several
	// shared lists doesn't cost a blob pull on every Queue load.
	//
	// Grid/list card markup below deliberately mirrors QueueGridView/ListView's
	// classes rather than importing those components: this list should look
	// the same as the personal queue's current view, but those components key
	// everything (busy-sets, selection, flip animation) off WatchlistItem's
	// numeric local `id`, and a CollectionItem's identity is `tmdb_id`+
	// `media_type` — retrofitting a second identity scheme into them is a
	// bigger, riskier change than duplicating the card shell here. Season-level
	// toggling and select-mode aren't offered — neither is wired up for shared
	// items yet.
	import { onMount, type Snippet } from 'svelte';
	import { dragHandleZone, dragHandle, TRIGGERS } from 'svelte-dnd-action';
	import { flip } from 'svelte/animate';
	import { itemKey } from '$lib/types';
	import { TMDB_IMG, formatRuntime } from '$lib/tmdb';
	import { remainingRuntime, releaseChip, DEFAULT_RUNTIME, hms } from '$lib/progress';
	import { queueControls, setSortBy } from '$lib/queue-controls.svelte';
	import { services } from '$lib/services.svelte';
	import { motion } from '$lib/motion.svelte';
	import {
		listMembers,
		loadCollectionItems,
		toggleCollectionWatched,
		setCollectionInLibrary,
		removeItemFromSharedCollection,
		setCollectionItemNote,
		setMyBallot,
		type SharedCollection,
		type CollectionMember
	} from '$lib/collection-actions';
	import { MAX_BALLOT_SIZE, type CollectionItem, type BallotEntry } from '$lib/collection-sync';
	import { bordaTally } from '$lib/ranking';
	import { memberColor } from '$lib/queue-colors';
	import { getSyncStatus } from '$lib/sync';
	import {
		mirrorWatchedEverywhere,
		setQueueWatched,
		WATCHED_MIRRORED_EVENT
	} from '$lib/watched-mirror';
	import { getLastViewed, markViewed, hasNewActivity } from '$lib/collection-activity';
	import { addCollectionItemToQueue, type QueueActionDeps } from '$lib/queue-actions';
	import {
		startDragSession,
		endDragSession,
		dragSession,
		type DragAction
	} from '$lib/drag-session.svelte';
	import DetailPanel from '$lib/components/DetailPanel.svelte';
	import RankingHint from '$lib/components/RankingHint.svelte';
	import DragHandle from '$lib/components/DragHandle.svelte';

	let {
		collection,
		color,
		budgetHours,
		inline = false,
		onStats,
		footerActions,
		isRenaming = false,
		nameSlot,
		newCount
	}: {
		collection: SharedCollection;
		color: string;
		budgetHours: number;
		// Renders without the collapsible header/border — used when a Queue
		// filter picks this one list to fill the main view (#205), as opposed
		// to its usual collapsed-by-default spot below the personal queue.
		inline?: boolean;
		// Called for `inline` whenever the visible count/remaining time
		// changes, so the caller's own summary line can report this list's
		// stats instead of duplicating one.
		onStats?: (stats: { count: number; remainingMins: number }) => void;
		// Extra content rendered in its own bordered strip at the bottom of the
		// card, only while `expanded` (never in `inline` mode) — lets a caller
		// (#273 follow-up) fold its own per-instance chrome (rename/invite/
		// info/color-picker) into the card without this component exposing any
		// of its internal state.
		footerActions?: Snippet;
		// Small "N new" activity badge shown next to the name in the header
		// (#273 follow-up) — purely presentational, caller-computed, so it
		// stays visible even while collapsed rather than hiding behind
		// footerActions like the rest of the caller's chrome.
		newCount?: number;
		// When true, the header renders `nameSlot` (typically a rename input +
		// Save/Cancel) instead of the plain name/count/chevron button — mirrors
		// how a caller-owned "list card" swaps its own header between a button
		// and a plain div while renaming, so an <input> never ends up nested
		// inside this component's own toggle <button> (invalid HTML).
		isRenaming?: boolean;
		nameSlot?: Snippet;
	} = $props();

	let expanded = $state(false);
	let loading = $state(false);
	let loaded = $state(false);
	let error = $state('');
	let items: CollectionItem[] = $state([]);
	let ballots: Record<string, BallotEntry> = $state({});
	let members: CollectionMember[] = $state([]);
	let myUserId = $state('');
	let togglingKey = $state('');
	let removingKey = $state('');
	let rankingBusy = $state(false);
	let showRankings = $state(false);
	// Two-tap confirm, same "arm, then a second click removes" pattern as the
	// bulk-remove/delete-list controls elsewhere in the app — this is
	// destructive for everyone in the list, not just the person clicking.
	let removeArmedKey: string | null = $state(null);
	let lastViewed: string | undefined = $state(undefined);
	let detailItem: CollectionItem | null = $state(null);

	// DetailPanel keys its internal UI state (busy, season-toggle chips, the
	// release popup) off `item.id`, which a CollectionItem doesn't have — its
	// identity is tmdb_id+media_type. This id only needs to be stable and
	// collision-free against real personal-queue ids (all positive), never
	// persisted, so a negative encoding of tmdb_id+media_type is enough.
	function syntheticId(item: CollectionItem): number {
		return -(item.tmdb_id * 2 + (item.media_type === 'tv' ? 1 : 0)) - 1;
	}

	const noop = { setBusy: () => {}, setError: (e: string) => (error = e) };

	function memberLabel(userId: string | null): string {
		if (!userId) return 'Someone';
		if (userId === myUserId) return 'You';
		return members.find((m) => m.userId === userId)?.email ?? 'A member';
	}

	// RankingHint's "Sam's stars combine with yours" copy names the real
	// collaborator when there's exactly one other member — the common case
	// for a shared list — and falls back to a plain "The group" for a solo
	// list (no one else to name yet) or 3+ members (naming just one would be
	// arbitrary and naming all of them would crowd out the actual point).
	let collaboratorLabel = $derived.by(() => {
		const others = members.filter((m) => m.userId !== myUserId);
		return others.length === 1 ? others[0].email : 'The group';
	});

	// Ported from the old /lists/[id] page (#243) — first-letter avatar for
	// the "who's watched this" stack, same lookup as memberLabel.
	function memberInitial(userId: string): string {
		if (userId === myUserId) return 'Y';
		return (members.find((m) => m.userId === userId)?.email ?? '?').charAt(0).toUpperCase();
	}

	// Per-item border color: who added it, not which list it's in (#236) —
	// the list's own `color` is used elsewhere (bounding border, progress
	// bars), not here. Falls back to the same neutral gray the list color
	// itself falls back to when there's no id to hash.
	function itemBorderColor(item: CollectionItem): string {
		return item.added_by_account_id ? memberColor(item.added_by_account_id) : '#9ca3af';
	}

	function watchedByMe(item: CollectionItem): boolean {
		return Boolean(myUserId && item.watch?.[myUserId]);
	}

	// remainingRuntime is typed for the full WatchlistItem but only reads
	// media_type/seasons/runtime_minutes/watched_seasons — all present on a
	// CollectionItem too (see the type comment on collection-sync.ts).
	function rt(item: CollectionItem): number {
		return remainingRuntime(item as unknown as Parameters<typeof remainingRuntime>[0]);
	}

	async function load() {
		if (loaded || loading) return;
		loading = true;
		const status = getSyncStatus();
		members = await listMembers(collection.id, noop);
		myUserId =
			members.find((m) => m.email === status.email)?.userId ??
			(collection.role === 'owner' ? collection.ownerUserId : '');
		lastViewed = await getLastViewed(collection.id);
		const state = await loadCollectionItems(collection, noop);
		items = state.items;
		ballots = state.ballots;
		loading = false;
		loaded = true;
		await markViewed(collection.id);
	}

	// Another list's toggle (or a reconcile) can have changed your mark on a title
	// that's in this list too (#337) — re-read quietly so it doesn't show stale.
	// Skipped while this list is mid-toggle: that path updates `items` itself.
	onMount(() => {
		const refresh = async () => {
			if (!loaded || loading || togglingKey) return;
			const state = await loadCollectionItems(collection, {
				setBusy: () => {},
				setError: () => {}
			});
			if (togglingKey) return;
			items = state.items;
			ballots = state.ballots;
		};
		window.addEventListener(WATCHED_MIRRORED_EVENT, refresh);
		return () => window.removeEventListener(WATCHED_MIRRORED_EVENT, refresh);
	});

	async function toggleOpen() {
		expanded = !expanded;
		if (expanded) await load();
	}

	async function toggleWatched(item: CollectionItem) {
		if (!myUserId) return;
		const key = itemKey(item);
		const currentlyWatched = watchedByMe(item);
		togglingKey = key;
		const target = {
			tmdb_id: item.tmdb_id,
			media_type: item.media_type,
			watched: !currentlyWatched
		};
		// Your mark on this title follows you everywhere (#337). The queue row goes
		// first, locally and instantly: it's the source of truth, so if the page
		// closes before the network write below lands, the next reconcile pushes
		// the queue's state to this list rather than undoing what you just did.
		await setQueueWatched(target);
		const result = await toggleCollectionWatched(
			collection,
			items,
			item,
			myUserId,
			!currentlyWatched,
			noop
		);
		if (result) {
			items = result;
			// ...and onto any other shared list that has the title. This list was
			// just written, so it's skipped.
			void mirrorWatchedEverywhere([target], { exceptCollectionId: collection.id });
		}
		togglingKey = '';
	}

	async function removeItemAction(item: CollectionItem) {
		const key = itemKey(item);
		if (removeArmedKey !== key) {
			removeArmedKey = key;
			return;
		}
		removingKey = key;
		const result = await removeItemFromSharedCollection(collection, items, item, noop);
		if (result) items = result;
		removingKey = '';
		removeArmedKey = null;
	}

	function inLibraryForMe(item: CollectionItem): string | null {
		return (myUserId && item.in_library?.[myUserId]) || null;
	}

	/** Badge rule: on anyone's server in this list counts, on the
	 * assumption that people sharing a list can use each other's library. */
	function inLibraryForAnyone(item: CollectionItem): boolean {
		return Object.keys(item.in_library ?? {}).length > 0;
	}

	/** Other members with this on their server, by email (or "a former list member" if
	 * they've since left the list). */
	function inLibraryElsewhere(item: CollectionItem): string[] {
		return Object.keys(item.in_library ?? {})
			.filter((id) => id !== myUserId)
			.map((id) => members.find((m) => m.userId === id)?.email ?? 'a former list member');
	}

	async function setInLibraryAction(item: CollectionItem, inLibrary: boolean) {
		if (!myUserId) return;
		const result = await setCollectionInLibrary(collection, items, item, myUserId, inLibrary, noop);
		if (result) {
			items = result;
			// The detail panel reads from detailItem, a snapshot; refresh it.
			if (detailItem && itemKey(detailItem) === itemKey(item)) {
				detailItem = result.find((i) => itemKey(i) === itemKey(item)) ?? detailItem;
			}
		}
	}

	async function setNoteAction(item: CollectionItem, notes: string | null) {
		const result = await setCollectionItemNote(collection, items, item, notes, noop);
		if (result) items = result;
	}

	// ── Ranked voting (#210) ──────────────────────────────────────────────
	// My ballot filtered down to keys that still match a current item — a
	// title an owner removed (#214) just stops rendering here rather than
	// leaving a ghost entry; the stored ballot itself is untouched, so it
	// comes back if the title is ever re-added.
	let myBallot = $derived(
		(ballots[myUserId]?.items ?? []).filter((key) => items.some((i) => itemKey(i) === key))
	);

	function rankOf(item: CollectionItem): number | null {
		const i = myBallot.indexOf(itemKey(item));
		return i === -1 ? null : i + 1;
	}

	async function pushBallot(next: string[]) {
		if (!myUserId) return;
		rankingBusy = true;
		const result = await setMyBallot(collection, ballots, myUserId, next, noop);
		if (result) ballots = result;
		rankingBusy = false;
	}

	async function toggleRank(item: CollectionItem) {
		const key = itemKey(item);
		const current = myBallot;
		const next = current.includes(key)
			? current.filter((k) => k !== key)
			: current.length >= MAX_BALLOT_SIZE
				? current
				: [...current, key];
		if (next === current) return;
		await pushBallot(next);
	}

	async function moveBallotEntry(index: number, direction: 'up' | 'down') {
		const swapIndex = direction === 'up' ? index - 1 : index + 1;
		if (swapIndex < 0 || swapIndex >= myBallot.length) return;
		const next = [...myBallot];
		[next[index], next[swapIndex]] = [next[swapIndex], next[index]];
		await pushBallot(next);
	}

	// Drag-and-drop for the ballot (#231) — svelte-dnd-action needs objects
	// with an `id`, so myBallot's keys (already unique) are wrapped rather
	// than reordering the derived string[] directly. A writable $derived —
	// see QueueGridView.svelte for why reassigning it during a drag doesn't
	// fight the resync once myBallot itself changes.
	let dndBallot = $derived(myBallot.map((key) => ({ id: key })));
	const flipDurationMs = $derived(motion.reduced ? 0 : 250);
	function handleBallotConsider(e: CustomEvent<{ items: { id: string }[] }>) {
		dndBallot = e.detail.items;
	}
	async function handleBallotFinalize(e: CustomEvent<{ items: { id: string }[] }>) {
		dndBallot = e.detail.items;
		await pushBallot(dndBallot.map((entry) => entry.id));
	}

	let tally = $derived(bordaTally(items, ballots));

	let visibleItems = $derived.by(() => {
		let list = items;
		if (queueControls.serviceFilter === 'subscribed') {
			list = list.filter((i) => i.providers.some((p) => services.ids.has(p.provider_id)));
		} else if (queueControls.serviceFilter === 'not-subscribed') {
			list = list.filter(
				(i) => i.providers.length > 0 && !i.providers.some((p) => services.ids.has(p.provider_id))
			);
		}
		if (!queueControls.watchedOn) {
			list = list.filter((i) => !watchedByMe(i));
		}
		const mul = queueControls.sortDir === 'asc' ? 1 : -1;
		if (queueControls.sortBy === 'rank') {
			// Group Ranking order (#229) — bordaTally is already sorted
			// highest-score-first, so its array index *is* the rank. Titles
			// nobody has ranked aren't in the tally at all; they sort after
			// every ranked title, in their own added_at order.
			const rankIndex = new Map(tally.map((row, i) => [itemKey(row.item), i]));
			return [...list].sort((a, b) => {
				const ra = rankIndex.get(itemKey(a)) ?? tally.length;
				const rb = rankIndex.get(itemKey(b)) ?? tally.length;
				if (ra !== rb) return (ra - rb) * mul;
				return a.added_at.localeCompare(b.added_at) * mul;
			});
		}
		// rt() walks the item's seasons, so compute it once per item (#246)
		// rather than ~2·N·log N times inside the comparator.
		const runtimeOf =
			queueControls.sortBy === 'runtime' ? new Map(list.map((item) => [item, rt(item)])) : null;
		return [...list].sort((a, b) => {
			if (queueControls.sortBy === 'title') return a.title.localeCompare(b.title) * mul;
			if (runtimeOf) return ((runtimeOf.get(a) ?? 0) - (runtimeOf.get(b) ?? 0)) * mul;
			return a.added_at.localeCompare(b.added_at) * mul;
		});
	});

	let remainingMins = $derived.by(() => visibleItems.reduce((s, i) => s + rt(i), 0));

	// ── Drag on the main grid/list view (#294-drag Phase 3) ─────────────────
	// There's no canonical shared order to reorder into here — the "Rank"
	// criterion is a read-only Borda tally across every member's ballot, not
	// a writable field a drag could stamp — so "drag to reorder" can only
	// coherently mean "edit my own ballot," reusing setMyBallot exactly like
	// the ☆-to-rank panel above already does. svelte-dnd-action needs objects
	// with an `id`; CollectionItem's is `itemKey`, not a bare field, so each
	// visible item is wrapped rather than reordering visibleItems directly.
	let draggableVisibleItems = $derived(
		visibleItems.map((item) => ({ ...item, id: itemKey(item) }))
	);
	// Frozen, not stamped — unlike the personal queue's snapshot-then-switch
	// fix, there's no field here to pre-seed that would make the post-switch
	// tally-sorted view equal the current one, since the tally is a pure
	// function of everyone's ballots, not this one drag. Freezing dndVisibleItems
	// to whatever was on screen the instant the drag started, and only
	// releasing it once the drag's own effect (a ballot commit) has actually
	// landed, keeps the switch to Rank sort from reflowing the view mid-gesture.
	let dragFrozenOrder: (CollectionItem & { id: string })[] | null = $state(null);
	let dndVisibleItems = $derived(dragFrozenOrder ?? draggableVisibleItems);

	// Deps for addCollectionItemToQueue (#294-drag Phase 3's "copy to my
	// queue" drop action) — this component has no view of the personal
	// queue's own item list to keep live, only this list's own `error`
	// banner to surface a failure into; whichever page shows the queue picks
	// the new item up on its own next load.
	const queueActionDeps: QueueActionDeps = {
		setItems: () => {},
		setBusy: () => {},
		setError: (e) => (error = e)
	};

	// Fires once, right as a drag gesture picks up in the main grid/list
	// view, with the id (itemKey) of the item that was picked up —
	// populates the drop-zone action bar with this item's ballot/queue
	// actions.
	function handleShareDragStart(key: string) {
		const item = items.find((i) => itemKey(i) === key);
		if (!item) return;
		const actions: DragAction[] = [
			{
				label: 'Copy to my queue',
				icon: '📥',
				run: () => addCollectionItemToQueue(item, queueActionDeps)
			},
			{
				label: 'Move to top of my ballot',
				icon: '⬆️',
				run: () => pushBallot([itemKey(item), ...myBallot.filter((k) => k !== itemKey(item))])
			}
		];
		if (myBallot.includes(itemKey(item))) {
			actions.push({
				label: 'Remove from my ballot',
				icon: '✕',
				run: () => toggleRank(item)
			});
		}
		startDragSession(actions);
	}

	function handleContentConsider(
		e: CustomEvent<{
			items: (CollectionItem & { id: string })[];
			info: { trigger: TRIGGERS; id: string };
		}>
	) {
		dragFrozenOrder = e.detail.items;
		if (e.detail.info.trigger === TRIGGERS.DRAG_STARTED) {
			handleShareDragStart(e.detail.info.id);
			if (queueControls.sortBy !== 'rank') setSortBy('rank');
		}
	}

	async function handleContentFinalize(
		e: CustomEvent<{ items: (CollectionItem & { id: string })[]; info: { trigger: TRIGGERS } }>
	) {
		const targetedAction = dragSession.actions.find((a) => a.label === dragSession.targetedLabel);
		endDragSession();
		if (targetedAction) {
			await targetedAction.run();
		} else {
			// No tile — the drop itself, wherever it landed in the frozen
			// order, becomes the new ballot (setMyBallot's own MAX_BALLOT_SIZE
			// truncation handles a longer list than 5 correctly).
			await pushBallot(e.detail.items.map((i) => i.id));
		}
		dragFrozenOrder = null;
	}

	$effect(() => {
		if (inline) load();
	});

	$effect(() => {
		if (inline) {
			onStats?.({ count: visibleItems.length, remainingMins });
		}
	});
</script>

{#snippet watcherAvatars(item: CollectionItem, ringClass: string, wrapClass: string = '')}
	{@const watcherIds = Object.keys(item.watch ?? {})}
	{#if watcherIds.length > 0}
		<div class="flex -space-x-1.5 {wrapClass}" title="Watched by">
			{#each watcherIds as w (w)}
				<span
					class="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-orange-200 text-[9px] font-semibold text-orange-800 {ringClass} dark:bg-orange-900/50 dark:text-orange-300"
				>
					{memberInitial(w)}
				</span>
			{/each}
		</div>
	{/if}
{/snippet}

{#snippet gridCard(item: CollectionItem)}
	{@const key = itemKey(item)}
	{@const myWatch = watchedByMe(item)}
	{@const isNew = hasNewActivity(item, lastViewed)}
	{@const pct = Math.min(100, (rt(item) / (budgetHours * 60)) * 100)}
	<div
		class="flex flex-col rounded-xl bg-white ring-1 ring-gray-200 dark:bg-gray-900 dark:ring-0 {isNew
			? '!ring-2 !ring-orange-400/70'
			: ''}"
		style="border-left: 3px solid {itemBorderColor(item)}"
		title="Added by {memberLabel(item.added_by_account_id ?? null)}"
	>
		<button
			class="relative aspect-[2/3] w-full cursor-pointer overflow-hidden rounded-t-xl bg-gray-200 dark:bg-gray-800"
			onclick={(e) => {
				e.stopPropagation();
				detailItem = item;
			}}
			data-detail-trigger
			aria-label="View details for {item.title}"
		>
			{#if item.poster_path}
				<img
					src="{TMDB_IMG}/w300{item.poster_path}"
					alt={item.title}
					loading="lazy"
					decoding="async"
					class="h-full w-full object-cover"
				/>
			{:else}
				<div
					class="flex h-full w-full items-center justify-center text-4xl text-gray-400 dark:text-gray-600"
				>
					🎬
				</div>
			{/if}
			{#if queueControls.watchedOn && myWatch}
				<span
					class="absolute top-2 left-2 rounded bg-teal-900/85 px-1.5 py-0.5 text-[10px] font-semibold text-teal-400"
					>✓ Watched</span
				>
			{/if}
			{#if isNew}
				<span
					class="absolute top-2 right-2 rounded-full bg-orange-500 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white"
					>New</span
				>
			{/if}
		</button>
		<div class="flex flex-1 flex-col gap-2 p-2.5 sm:p-3">
			<p class="line-clamp-2 text-sm font-medium leading-tight">{item.title}</p>
			<div class="flex items-center gap-2">
				<div class="relative flex-1">
					<div class="h-px w-full bg-gray-200 dark:bg-gray-800"></div>
					<div
						class="absolute top-0 left-0 h-px transition-all duration-300"
						style="width:{pct}%; background:{color}; opacity:0.75;"
					></div>
				</div>
				<span class="shrink-0 text-[10px] tabular-nums text-gray-500">
					{item.runtime_minutes
						? formatRuntime(rt(item), item.media_type)
						: `~${formatRuntime(DEFAULT_RUNTIME[item.media_type], item.media_type)}`}
				</span>
			</div>
			<div class="flex flex-wrap items-center gap-1">
				<span class="rounded bg-gray-100 px-1 py-0.5 text-[11px] dark:bg-gray-800">
					{item.media_type === 'movie' ? '🎬' : '📺'}
				</span>
				{#if item.notes}<span class="text-sm leading-none" title="Has a note">📝</span>{/if}
				{#if inLibraryForAnyone(item)}<span
						class="text-sm leading-none"
						title="On a list member's media server">📀</span
					>{/if}
				{#each item.providers.slice(0, 4) as p (p.provider_id)}
					<img
						src="{TMDB_IMG}/w92{p.logo_path}"
						alt={p.provider_name}
						title={p.provider_name}
						class="h-5 w-5 rounded"
					/>
				{/each}
				{#if item.providers.length > 4}<span class="text-xs text-gray-500"
						>+{item.providers.length - 4}</span
					>{/if}
				{#if !item.providers.length}
					{#if item.rentable}
						<span class="text-sm leading-none" title="Rent/Buy only">💲</span>
					{:else}
						<span class="text-sm leading-none" title="Not on streaming services">🚫</span>
					{/if}
				{/if}
				{@render watcherAvatars(item, 'ring-2 ring-white dark:ring-gray-900')}
			</div>
			{#if item.media_type === 'movie' && releaseChip(item.release)}
				<p class="text-xs leading-snug text-amber-600 dark:text-amber-400">
					{releaseChip(item.release)}
				</p>
			{/if}
			<div class="mt-auto flex gap-1.5 pt-1">
				<button
					class="shrink-0 rounded-md px-2 py-1 text-xs font-medium transition-colors disabled:opacity-40 {rankOf(
						item
					)
						? 'bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-400'
						: 'bg-gray-100 text-gray-500 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-400 dark:hover:bg-gray-700'}"
					disabled={rankingBusy || (!rankOf(item) && myBallot.length >= MAX_BALLOT_SIZE)}
					onclick={() => toggleRank(item)}
					aria-label={rankOf(item)
						? `Remove ${item.title} from your ranking`
						: `Rank ${item.title}`}
					title={rankOf(item)
						? `Ranked #${rankOf(item)} — tap to remove`
						: 'Add to your ranked picks'}
				>
					{rankOf(item) ? `★${rankOf(item)}` : '☆'}
				</button>
				<button
					class="flex-1 rounded-md bg-gray-100 py-1 text-xs font-medium transition-colors hover:bg-gray-200 disabled:opacity-40 dark:bg-gray-800 dark:hover:bg-gray-700"
					disabled={togglingKey === key}
					onclick={() => toggleWatched(item)}
				>
					{myWatch ? 'Unwatch' : '✓ Watched'}
				</button>
				{#if collection.role === 'owner'}
					<button
						class="shrink-0 rounded-md px-2 py-1 text-xs font-medium transition-colors disabled:opacity-40 {removeArmedKey ===
						key
							? 'bg-red-600 text-white hover:bg-red-700'
							: 'bg-gray-100 text-red-500 hover:bg-red-100 dark:bg-gray-800 dark:hover:bg-red-900/30'}"
						disabled={removingKey === key}
						onclick={() => removeItemAction(item)}
						aria-label="Remove {item.title} from this list"
					>
						{removeArmedKey === key ? 'Confirm' : '✕'}
					</button>
				{/if}
			</div>
		</div>
		<DragHandle variant="card" label={item.title} />
	</div>
{/snippet}

{#snippet listRow(item: CollectionItem)}
	{@const key = itemKey(item)}
	{@const myWatch = watchedByMe(item)}
	{@const isNew = hasNewActivity(item, lastViewed)}
	{@const pct = Math.min(100, (rt(item) / (budgetHours * 60)) * 100)}
	<div
		class="flex flex-col bg-white px-3 py-2.5 dark:bg-gray-900/40"
		style="border-left: 3px solid {itemBorderColor(item)}"
		title="Added by {memberLabel(item.added_by_account_id ?? null)}"
	>
		<div class="flex items-center gap-3">
			<DragHandle variant="row" label={item.title} />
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
				class="min-w-0 flex-1 truncate text-left text-sm font-medium leading-tight transition-colors hover:text-orange-500"
				onclick={() => (detailItem = item)}
				data-detail-trigger>{item.title}</button
			>
			{#if isNew}
				<span
					class="shrink-0 rounded-full bg-orange-500 px-1.5 py-0.5 text-[9px] font-semibold leading-none text-white"
					>New</span
				>
			{/if}
			{#if queueControls.watchedOn && myWatch}
				<span
					class="shrink-0 rounded bg-teal-100 px-1.5 py-0.5 text-[10px] font-semibold text-teal-700 dark:bg-teal-900/60 dark:text-teal-400"
					>✓</span
				>
			{/if}
			<button
				class="shrink-0 rounded px-1.5 py-1 text-[10px] font-medium transition-colors disabled:opacity-40 {rankOf(
					item
				)
					? 'bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-400'
					: 'bg-gray-100 text-gray-500 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-400 dark:hover:bg-gray-700'}"
				disabled={rankingBusy || (!rankOf(item) && myBallot.length >= MAX_BALLOT_SIZE)}
				onclick={() => toggleRank(item)}
				aria-label={rankOf(item) ? `Remove ${item.title} from your ranking` : `Rank ${item.title}`}
				title={rankOf(item)
					? `Ranked #${rankOf(item)} — tap to remove`
					: 'Add to your ranked picks'}
			>
				{rankOf(item) ? `★${rankOf(item)}` : '☆'}
			</button>
			<button
				class="shrink-0 rounded bg-gray-100 px-2 py-1 text-[10px] font-medium text-gray-700 transition-colors hover:bg-gray-200 disabled:opacity-40 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700"
				disabled={togglingKey === key}
				onclick={() => toggleWatched(item)}
			>
				{myWatch ? 'Unwatch' : '✓'}
			</button>
			{#if collection.role === 'owner'}
				<button
					class="shrink-0 rounded px-1.5 py-1 text-[10px] font-medium transition-colors disabled:opacity-40 {removeArmedKey ===
					key
						? 'bg-red-600 text-white hover:bg-red-700'
						: 'bg-gray-100 text-red-500 hover:bg-red-100 dark:bg-gray-800 dark:hover:bg-red-900/30'}"
					disabled={removingKey === key}
					onclick={() => removeItemAction(item)}
					aria-label="Remove {item.title} from this list"
				>
					{removeArmedKey === key ? 'Confirm' : '✕'}
				</button>
			{/if}
		</div>

		<div class="ml-11 mt-1.5 flex items-center gap-2">
			<span
				class="shrink-0 rounded bg-gray-100 px-1 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-gray-500 dark:bg-gray-800 dark:text-gray-400"
			>
				{item.media_type === 'movie' ? '🎬' : '📺'}
			</span>
			{#if item.notes}<span class="shrink-0 text-xs leading-none" title="Has a note">📝</span>{/if}
			{#if inLibraryForAnyone(item)}<span
					class="shrink-0 text-xs leading-none"
					title="On a list member's media server">📀</span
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
						<span class="text-[9px] text-gray-400 dark:text-gray-600"
							>+{item.providers.length - 3}</span
						>
					{/if}
				</div>
			{:else if item.rentable}
				<span class="shrink-0 text-xs leading-none" title="Rent/Buy only">💲</span>
			{:else}
				<span class="shrink-0 text-xs leading-none" title="Not on streaming services">🚫</span>
			{/if}
			{@render watcherAvatars(item, 'ring-2 ring-white dark:ring-gray-900')}
			<div class="relative min-w-0 flex-1">
				<div class="h-px w-full bg-gray-200 dark:bg-gray-800"></div>
				<div
					class="absolute top-0 left-0 h-px transition-all duration-300"
					style="width:{pct}%; background:{color}; opacity:0.7;"
				></div>
			</div>
			<span class="w-12 shrink-0 text-right text-[10px] tabular-nums text-gray-500">
				{#if item.runtime_minutes}
					{formatRuntime(rt(item), item.media_type)}
				{:else}
					<span class="italic"
						>~{formatRuntime(DEFAULT_RUNTIME[item.media_type], item.media_type)}</span
					>
				{/if}
			</span>
		</div>

		{#if item.media_type === 'movie' && releaseChip(item.release)}
			<p class="ml-11 mt-0.5 text-[10px] leading-snug text-amber-500 dark:text-amber-400">
				{releaseChip(item.release)}
			</p>
		{/if}
	</div>
{/snippet}

{#snippet compactCard(item: CollectionItem)}
	{@const key = itemKey(item)}
	{@const myWatch = watchedByMe(item)}
	{@const isNew = hasNewActivity(item, lastViewed)}
	<div
		class="flex gap-3 rounded-lg bg-gray-50 p-2.5 dark:bg-gray-800/60 {isNew
			? 'ring-1 ring-orange-400/60'
			: ''}"
		title="Added by {memberLabel(item.added_by_account_id ?? null)}"
	>
		{#if item.poster_path}
			<img
				src="{TMDB_IMG}/w92{item.poster_path}"
				alt=""
				loading="lazy"
				decoding="async"
				class="h-16 w-11 shrink-0 rounded object-cover bg-gray-200 dark:bg-gray-700"
			/>
		{:else}
			<div class="h-16 w-11 shrink-0 rounded bg-gray-200 dark:bg-gray-700"></div>
		{/if}
		<div class="min-w-0 flex-1">
			<button
				class="flex items-center gap-1.5 truncate text-left text-sm font-medium text-gray-900 transition-colors hover:text-orange-500 dark:text-gray-100"
				onclick={() => (detailItem = item)}
				data-detail-trigger
			>
				{item.title}
				{#if item.notes}<span class="shrink-0 text-xs leading-none" title="Has a note">📝</span
					>{/if}
				{#if inLibraryForAnyone(item)}<span
						class="shrink-0 text-xs leading-none"
						title="On a list member's media server">📀</span
					>{/if}
				{#if isNew}
					<span
						class="shrink-0 rounded-full bg-orange-500 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white"
					>
						New
					</span>
				{/if}
			</button>
			<p class="text-xs text-gray-500 dark:text-gray-400">
				{item.runtime_minutes ? formatRuntime(item.runtime_minutes, item.media_type) : '—'}
			</p>
			{@render watcherAvatars(item, 'ring-2 ring-gray-50 dark:ring-gray-800', 'mt-1')}
			<div class="mt-1.5 flex gap-1.5">
				<button
					disabled={rankingBusy || (!rankOf(item) && myBallot.length >= MAX_BALLOT_SIZE)}
					onclick={() => toggleRank(item)}
					aria-label={rankOf(item)
						? `Remove ${item.title} from your ranking`
						: `Rank ${item.title}`}
					title={rankOf(item)
						? `Ranked #${rankOf(item)} — tap to remove`
						: 'Add to your ranked picks'}
					class="rounded px-2 py-1 text-xs font-medium disabled:opacity-50 {rankOf(item)
						? 'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400'
						: 'bg-gray-200 text-gray-700 hover:bg-gray-300 dark:bg-gray-700 dark:text-gray-300 dark:hover:bg-gray-600'}"
				>
					{rankOf(item) ? `★ #${rankOf(item)}` : '☆ Rank'}
				</button>
				<button
					disabled={togglingKey === key}
					onclick={() => toggleWatched(item)}
					class="rounded px-2 py-1 text-xs font-medium disabled:opacity-50 {myWatch
						? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400'
						: 'bg-gray-200 text-gray-700 hover:bg-gray-300 dark:bg-gray-700 dark:text-gray-300 dark:hover:bg-gray-600'}"
				>
					{myWatch ? '✓ Watched' : 'Mark watched'}
				</button>
				{#if collection.role === 'owner'}
					<button
						disabled={removingKey === key}
						onclick={() => removeItemAction(item)}
						aria-label="Remove {item.title} from this list"
						class="rounded px-2 py-1 text-xs font-medium disabled:opacity-50 {removeArmedKey === key
							? 'bg-red-600 text-white hover:bg-red-700'
							: 'bg-gray-200 text-red-500 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-red-900/30'}"
					>
						{removeArmedKey === key ? 'Confirm' : '✕'}
					</button>
				{/if}
			</div>
		</div>
	</div>
{/snippet}

{#snippet rankingsPanel()}
	<div class="mt-2 space-y-3 rounded-lg bg-gray-50 p-3 dark:bg-gray-800/40">
		<div>
			<p class="mb-1.5 panel-label">Your ballot</p>
			{#if items.length >= 2 && myBallot.length === 0}
				<RankingHint collaborator={collaboratorLabel} maxSize={MAX_BALLOT_SIZE} />
			{/if}
			{#if myBallot.length === 0}
				<p class="text-xs text-gray-400 dark:text-gray-600">
					Tap ☆ on a title below to rank up to {MAX_BALLOT_SIZE}.
				</p>
			{:else}
				<ol
					class="space-y-1"
					use:dragHandleZone={{
						items: dndBallot,
						flipDurationMs,
						dragDisabled: rankingBusy,
						dropTargetStyle: {},
						dropFromOthersDisabled: true,
						delayTouchStart: true
					}}
					onconsider={handleBallotConsider}
					onfinalize={handleBallotFinalize}
				>
					{#each dndBallot as entry, i (entry.id)}
						{@const bItem = items.find((it) => itemKey(it) === entry.id)}
						<!-- myBallot (and so dndBallot, its mirror) is pre-filtered to keys
						     with a current matching item, so bItem is always present here —
						     the `?? ''`/guards below are only to satisfy bItem's optional
						     type, not a real fallback path. -->
						<li animate:flip={{ duration: flipDurationMs }} class="flex items-center gap-2 text-xs">
							<!-- svelte-dnd-action's dragHandle action makes this a real
							     role="button" tabindex="0" element unconditionally (it
							     has its own keyboard mode — pick up with space/enter,
							     move with arrow keys, drop with space/enter), so it's
							     given a proper label rather than hidden — the ↑/↓
							     buttons beside it remain a second, simpler accessible
							     path (#231). The role/tabindex/keydown handling the
							     linter wants are all supplied at runtime by the
							     action, invisible to static analysis. -->
							<!-- svelte-ignore a11y_click_events_have_key_events -->
							<!-- svelte-ignore a11y_no_static_element_interactions -->
							<div
								use:dragHandle
								aria-label="Drag to reorder {bItem?.title}"
								class="touch-none cursor-grab select-none active:cursor-grabbing"
								onclick={(e) => e.stopPropagation()}
							>
								⠿
							</div>
							<span class="w-4 shrink-0 text-right font-semibold text-orange-500">{i + 1}</span>
							<span class="min-w-0 flex-1 truncate">{bItem?.title ?? ''}</span>
							<button
								class="rounded bg-gray-200 px-1.5 py-0.5 text-gray-500 disabled:opacity-30 dark:bg-gray-700 dark:text-gray-400"
								disabled={rankingBusy || i === 0}
								onclick={() => moveBallotEntry(i, 'up')}
								aria-label="Move {bItem?.title} up">↑</button
							>
							<button
								class="rounded bg-gray-200 px-1.5 py-0.5 text-gray-500 disabled:opacity-30 dark:bg-gray-700 dark:text-gray-400"
								disabled={rankingBusy || i === dndBallot.length - 1}
								onclick={() => moveBallotEntry(i, 'down')}
								aria-label="Move {bItem?.title} down">↓</button
							>
							<button
								class="rounded bg-gray-200 px-1.5 py-0.5 text-red-500 disabled:opacity-30 dark:bg-gray-700"
								disabled={rankingBusy}
								onclick={() => bItem && toggleRank(bItem)}
								aria-label="Remove {bItem?.title} from your ranking">✕</button
							>
						</li>
					{/each}
				</ol>
			{/if}
		</div>
		<div>
			<p class="mb-1.5 panel-label">Group ranking</p>
			{#if tally.length === 0}
				<p class="text-xs text-gray-400 dark:text-gray-600">No one has ranked anything yet.</p>
			{:else}
				<ol class="space-y-1">
					{#each tally as row, i (itemKey(row.item))}
						<li class="flex items-center gap-2 text-xs">
							<span class="w-4 shrink-0 text-right font-semibold text-gray-400">{i + 1}</span>
							<span class="min-w-0 flex-1 truncate">{row.item.title}</span>
							<span class="shrink-0 text-gray-400 dark:text-gray-500"
								>{row.score} pt{row.score === 1 ? '' : 's'} · {row.voters} voter{row.voters === 1
									? ''
									: 's'}</span
							>
						</li>
					{/each}
				</ol>
			{/if}
		</div>
		<div>
			<p class="mb-1.5 panel-label">Added by</p>
			<ul class="space-y-1">
				{#each members as member (member.userId)}
					<li class="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-400">
						<span
							class="h-2.5 w-2.5 shrink-0 rounded-full"
							style="background:{memberColor(member.userId)}"
						></span>
						<span class="min-w-0 flex-1 truncate">{member.email}</span>
					</li>
				{/each}
			</ul>
		</div>
	</div>
{/snippet}

{#snippet content()}
	{#if loaded && items.length > 0}
		<div class="mb-3">
			<button
				onclick={() => (showRankings = !showRankings)}
				class="flex items-center gap-1.5 text-xs font-medium text-gray-500 transition-colors hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-300"
				aria-expanded={showRankings}
			>
				<span class="transition-transform {showRankings ? 'rotate-90' : ''}">▸</span>
				🏆 Rankings
				{#if tally.length > 0}
					<span class="text-gray-400 dark:text-gray-600">· {tally.length} ranked</span>
				{/if}
			</button>
			{#if showRankings}
				{@render rankingsPanel()}
			{/if}
		</div>
	{/if}
	{#if loading}
		<p class="text-sm text-gray-500 dark:text-gray-400">Loading…</p>
	{:else if error}
		<p class="text-sm text-red-600 dark:text-red-400">{error}</p>
	{:else if visibleItems.length === 0}
		<p class="text-sm text-gray-400 dark:text-gray-600">
			{items.length === 0 ? 'Nothing here yet.' : 'Nothing matches these filters.'}
		</p>
	{:else if queueControls.viewMode === 'grid'}
		<div
			class="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-5"
			use:dragHandleZone={{
				items: dndVisibleItems,
				flipDurationMs: 0,
				dragDisabled: rankingBusy,
				dropTargetStyle: {},
				dropFromOthersDisabled: true,
				delayTouchStart: true,
				useCursorForDetection: true
			}}
			onconsider={handleContentConsider}
			onfinalize={handleContentFinalize}
		>
			{#each dndVisibleItems as item (item.id)}
				<div animate:flip={{ duration: flipDurationMs }}>
					{@render gridCard(item)}
				</div>
			{/each}
		</div>
	{:else if queueControls.viewMode === 'list'}
		<div
			class="divide-y divide-gray-200 overflow-hidden rounded-xl dark:divide-gray-800/60"
			use:dragHandleZone={{
				items: dndVisibleItems,
				flipDurationMs: 0,
				dragDisabled: rankingBusy,
				dropTargetStyle: {},
				dropFromOthersDisabled: true,
				delayTouchStart: true,
				useCursorForDetection: true
			}}
			onconsider={handleContentConsider}
			onfinalize={handleContentFinalize}
		>
			{#each dndVisibleItems as item (item.id)}
				<div animate:flip={{ duration: flipDurationMs }}>
					{@render listRow(item)}
				</div>
			{/each}
		</div>
	{:else}
		<div class="space-y-2">
			{#each visibleItems as item (itemKey(item))}
				{@render compactCard(item)}
			{/each}
		</div>
	{/if}
{/snippet}

{#if inline}
	{@render content()}
{:else}
	<div class="rounded-xl border-2" style="border-color: {color}">
		{#if isRenaming && nameSlot}
			<div class="flex max-w-md items-center gap-2 px-3 py-2.5">
				{@render nameSlot()}
			</div>
		{:else}
			<button
				onclick={toggleOpen}
				class="flex w-full items-center gap-2 px-3 py-2.5 text-left"
				aria-expanded={expanded}
				aria-label="Toggle {collection.name}"
			>
				<span
					class="text-gray-400 transition-transform dark:text-gray-500 {expanded
						? 'rotate-90'
						: ''}">▸</span
				>
				<span class="min-w-0 flex-1 truncate text-sm font-medium text-gray-800 dark:text-gray-200">
					{collection.name}
				</span>
				{#if newCount}
					<span
						class="shrink-0 rounded-full bg-orange-500 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white"
					>
						{newCount} new
					</span>
				{/if}
				{#if loaded}
					<span class="shrink-0 text-xs text-gray-400 dark:text-gray-500">
						{visibleItems.length} title{visibleItems.length === 1 ? '' : 's'}{visibleItems.length >
						0
							? ` · ~${hms(remainingMins)}`
							: ''}
					</span>
				{/if}
			</button>
		{/if}

		{#if expanded}
			<div class="border-t border-gray-100 p-3 dark:border-gray-800/60">
				{@render content()}
			</div>
			{#if footerActions}
				<div
					class="border-t border-gray-100 px-3 py-2 dark:border-gray-800/60 flex flex-wrap items-center gap-1"
				>
					{@render footerActions()}
				</div>
			{/if}
		{/if}
	</div>
{/if}

{#if detailItem}
	{@const di = detailItem}
	<DetailPanel
		item={{
			...di,
			id: syntheticId(di),
			addedByEmail: di.added_by_account_id
				? (members.find((m) => m.userId === di.added_by_account_id)?.email ?? 'A member')
				: null,
			addedByColor: itemBorderColor(di),
			in_library_at: inLibraryForMe(di),
			inLibraryElsewhere: inLibraryElsewhere(di)
		}}
		{budgetHours}
		showSeasons={true}
		onClose={() => (detailItem = null)}
		onSetNote={collection.role === 'owner' ? (notes) => setNoteAction(di, notes) : undefined}
		onSetInLibrary={myUserId ? (inLibrary) => setInLibraryAction(di, inLibrary) : undefined}
	>
		{#snippet footer()}
			<button
				class="rounded-lg px-4 py-2 text-sm font-medium transition-colors disabled:opacity-40 {rankOf(
					di
				)
					? 'bg-orange-100 text-orange-700 hover:bg-orange-200 dark:bg-orange-900/40 dark:text-orange-400'
					: 'bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700'}"
				disabled={rankingBusy || (!rankOf(di) && myBallot.length >= MAX_BALLOT_SIZE)}
				onclick={() => toggleRank(di)}
				title={rankOf(di) ? `Ranked #${rankOf(di)} — tap to remove` : 'Add to your ranked picks'}
			>
				{rankOf(di) ? `★ #${rankOf(di)}` : '☆ Rank'}
			</button>
			<button
				class="flex-1 rounded-lg py-2 text-sm font-medium transition-colors
					{watchedByMe(di)
					? 'bg-teal-100 text-teal-700 hover:bg-teal-200 dark:bg-teal-900/40 dark:text-teal-400 dark:hover:bg-teal-900/60'
					: 'bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700'}"
				disabled={togglingKey === itemKey(di)}
				onclick={async () => {
					await toggleWatched(di);
					detailItem = items.find((i) => itemKey(i) === itemKey(di)) ?? null;
				}}
			>
				{watchedByMe(di) ? '↩ Unwatch' : '✓ Watched'}
			</button>
			{#if collection.role === 'owner'}
				{@const key = itemKey(di)}
				<button
					class="rounded-lg px-4 py-2 text-sm font-medium transition-colors disabled:opacity-40 {removeArmedKey ===
					key
						? 'bg-red-600 text-white hover:bg-red-700'
						: 'bg-gray-100 text-red-500 hover:bg-red-100 dark:bg-gray-800 dark:hover:bg-red-900/50'}"
					disabled={removingKey === key}
					onclick={async () => {
						const wasArmed = removeArmedKey === key;
						await removeItemAction(di);
						if (wasArmed) detailItem = null;
					}}
				>
					{removeArmedKey === key ? 'Confirm remove' : '✕ Remove'}
				</button>
			{/if}
		{/snippet}
	</DetailPanel>
{/if}
