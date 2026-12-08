<script lang="ts">
	import { LIBRARY_MARKED_EVENT } from '$lib/jellyfin';
	import { WATCHED_MIRRORED_EVENT, reconcileWatched } from '$lib/watched-mirror';
	import { onMount } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { resolve } from '$app/paths';
	import { activeQueueTags, itemKey, type WatchlistItem } from '$lib/types';
	import {
		reloadQueue,
		buildItemChips,
		toggleWatched,
		removeQueueItem,
		toggleSeasonProgress,
		stepEpisodeProgress,
		listCollections,
		sortByField,
		filterByService,
		hiddenInScope,
		addItemToCollection,
		removeItemFromCollection,
		clearItemCollections,
		bulkAddToCollection,
		bulkClearCollections,
		setItemNote,
		setItemInLibrary,
		reorderItems,
		snapshotSortOrderLocally,
		moveItemToEdge,
		bulkSetWatched,
		bulkRemove,
		type QueueActionDeps,
		type ItemChips
	} from '$lib/queue-actions';
	import { hiddenByState, watchButtonLabel, watchButtonTitle, watchState } from '$lib/caught-up';
	import { refreshCaughtUpReleases } from '$lib/release-refresh';
	import { startDragSession, type DragAction } from '$lib/drag-session.svelte';
	import { TMDB_IMG, formatRuntime } from '$lib/tmdb';
	import {
		remainingRuntime,
		totalRemainingRuntime,
		cancelCandidates,
		aggregateByProvider,
		hms,
		saveBudgetPrefs,
		DEFAULT_BUDGET_HOURS
	} from '$lib/progress';
	import { getQueueColors, sharedListColor } from '$lib/queue-colors';
	import {
		listCollections as listSharedCollections,
		addItemsToSharedCollection,
		loadCollectionItems,
		type SharedCollection,
		type CollectionActionDeps
	} from '$lib/collection-actions';
	import type { CollectionItem } from '$lib/collection-sync';
	import { isSyncEnabled } from '$lib/sync';
	import { services, ensureSubscribedLoaded } from '$lib/services.svelte';
	import { queueControls, SORT_DEFAULT_DIR, setSortBy } from '$lib/queue-controls.svelte';
	import type { SortKey, ViewKey } from '$lib/queue-controls.svelte';
	import { readNumber, readRecord, readBoolean } from '$lib/storage';
	import type { HintState } from '$lib/app-state';
	import DetailPanel from '$lib/components/DetailPanel.svelte';
	import SeasonChips from '$lib/components/SeasonChips.svelte';
	import ChooseListDialog from '$lib/components/ChooseListDialog.svelte';
	import HiddenTitlesNote from '$lib/components/HiddenTitlesNote.svelte';
	import { hiddenTotal } from '$lib/hidden-titles';
	import QueueGanttView from '$lib/components/QueueGanttView.svelte';
	import QueueListView from '$lib/components/QueueListView.svelte';
	import QueueGridView from '$lib/components/QueueGridView.svelte';
	import SyncHint from '$lib/components/SyncHint.svelte';
	import GanttHint from '$lib/components/GanttHint.svelte';
	import SuggestHint from '$lib/components/SuggestHint.svelte';
	import BackupNudge from '$lib/components/BackupNudge.svelte';
	import { getLastExport, backupNudgeDue } from '$lib/backup-status';
	import Button from '$lib/components/Button.svelte';

	// ── Persisted prefs ───────────────────────────────────────────────────────
	function loadPref<T extends string>(key: string, fallback: T): T {
		try {
			return (localStorage.getItem(key) as T) ?? fallback;
		} catch {
			return fallback;
		}
	}
	// ── Core state ────────────────────────────────────────────────────────────
	let items = $state<WatchlistItem[]>([]);
	let loaded = $state(false);
	let queueColors = $state<Record<string, string>>({});
	let busy = new SvelteSet<number>();
	let sharedCollections = $state<SharedCollection[]>([]);
	let sharedListColors = $state<Record<string, string>>({});
	// Per-title shared-collection membership (#274 PR2), keyed by itemKey —
	// derived by pulling each shared collection's own items, independent of
	// the personal queue_tags map (promotion is additive, see
	// collection-actions.ts's promoteCollection). Used only for display
	// (chips) and DetailPanel's active/inactive shared state.
	let sharedMembership = $state<Map<string, { id: string; name: string; color: string }[]>>(
		new Map()
	);
	let syncEnabled = $state(false);

	// ── Bulk selection (#113) ────────────────────────────────────────────────
	let selectMode = $state(false);
	let selectedIds = new SvelteSet<number>();
	// Multi-select bulk assignment (#274 PR2) — staged personal-list names and
	// shared-collection ids, committed together on "Assign" rather than the
	// old single-target picker. Mirrors DetailPanel's own chip-toggle idiom.
	let stagedTags = new SvelteSet<string>();
	let stagedSharedIds = new SvelteSet<string>();
	let bulkNewTagInput = $state('');
	let bulkRemoveArmed = $state(false);
	let bulkBusy = $state(false);

	function exitSelectMode() {
		selectMode = false;
		selectedIds.clear();
		stagedTags.clear();
		stagedSharedIds.clear();
		bulkNewTagInput = '';
		bulkRemoveArmed = false;
	}

	function toggleSelected(item: WatchlistItem) {
		if (selectedIds.has(item.id)) selectedIds.delete(item.id);
		else selectedIds.add(item.id);
		bulkRemoveArmed = false;
	}

	function selectedItems(): WatchlistItem[] {
		return items.filter((i) => selectedIds.has(i.id));
	}

	function toggleStagedTag(tag: string) {
		if (stagedTags.has(tag)) stagedTags.delete(tag);
		else stagedTags.add(tag);
	}

	function toggleStagedShared(id: string) {
		if (stagedSharedIds.has(id)) stagedSharedIds.delete(id);
		else stagedSharedIds.add(id);
	}

	// Typed-but-not-yet-staged text still counts as intent to assign — folded
	// into the staged set right before committing so a click on "Assign"
	// without pressing Enter first doesn't silently drop it.
	function stageTypedTag() {
		const trimmed = bulkNewTagInput.trim();
		if (!trimmed) return;
		stagedTags.add(trimmed);
		bulkNewTagInput = '';
	}

	async function bulkAssign() {
		stageTypedTag();
		bulkBusy = true;
		try {
			const targets = selectedItems();
			for (const tag of stagedTags) {
				await bulkAddToCollection(targets, tag, actionDeps);
			}
			for (const id of stagedSharedIds) {
				const coll = sharedCollections.find((c) => c.id === id);
				if (coll) await addItemsToSharedCollection(coll, targets, collectionActionDeps);
			}
			if (stagedSharedIds.size > 0) await loadSharedMembership();
		} finally {
			bulkBusy = false;
		}
		exitSelectMode();
	}

	async function bulkClearCollection() {
		bulkBusy = true;
		try {
			await bulkClearCollections(selectedItems(), actionDeps);
		} finally {
			bulkBusy = false;
		}
		exitSelectMode();
	}

	async function bulkMarkWatched(watched: boolean) {
		bulkBusy = true;
		try {
			await bulkSetWatched(selectedItems(), watched, actionDeps);
		} finally {
			bulkBusy = false;
		}
		exitSelectMode();
	}

	async function bulkRemoveSelected() {
		if (!bulkRemoveArmed) {
			bulkRemoveArmed = true;
			return;
		}
		bulkBusy = true;
		try {
			await bulkRemove(selectedItems(), actionDeps);
		} finally {
			bulkBusy = false;
		}
		exitSelectMode();
	}

	// Leaving Grid/List (the only views selection is wired into) drops selection
	// rather than leaving it silently active somewhere it can't be seen or acted on.
	$effect(() => {
		if (queueControls.viewMode === 'lanes' && selectMode) exitSelectMode();
	});

	let detailItem: WatchlistItem | null = $state(null);
	// Separate from detailItem — the Choose List dialog (ChooseListDialog.svelte,
	// #294-drag) can be open on its own (from the drag action bar's "Add to
	// list" tile) or stacked on top of an already-open DetailPanel (from its
	// own "Choose lists →" button), so it needs its own visibility state.
	let chooseListItem: WatchlistItem | null = $state(null);

	let budgetHours = $state(DEFAULT_BUDGET_HOURS); // user-adjustable month budget

	// ── Budget callout (first visit) ─────────────────────────────────────────
	let showBudgetCallout = $state(false);
	let calloutHoursPerWeek = $state(10);
	let calloutWeeksPerMonth = $state(4);

	function saveBudgetCallout() {
		saveBudgetPrefs(calloutHoursPerWeek, calloutWeeksPerMonth);
		budgetHours = calloutHoursPerWeek * calloutWeeksPerMonth;
		showBudgetCallout = false;
	}

	function dismissBudgetCallout() {
		try {
			localStorage.setItem('sq:budget-callout-dismissed', 'true');
		} catch {
			// Best-effort localStorage write; callout dismissal always hides UI regardless
		}
		showBudgetCallout = false;
	}

	// ── Cancellation alerts ───────────────────────────────────────────────────
	let cancelAlertsEnabled = $state(false);
	let dismissedAlerts = $state<Record<string, string>>({});

	function dismissAlert(providerId: number) {
		const updated = {
			...dismissedAlerts,
			[String(providerId)]: new Date().toISOString().slice(0, 10)
		};
		dismissedAlerts = updated;
		try {
			localStorage.setItem('sq:dismiss-cancel', JSON.stringify(updated));
		} catch {
			// Best-effort localStorage write; dismissed alerts persist in memory regardless
		}
	}

	let cancelAlert = $derived.by(() => {
		if (!loaded || !cancelAlertsEnabled) return null;
		const candidates = cancelCandidates(queued, budgetHours, dismissedAlerts, services.ids);
		return candidates[0] ?? null;
	});

	// ── Discovery hints (#289/#291) ───────────────────────────────────────────
	// Gantt and Suggest have no discovery path anywhere in the app today — this
	// nudges toward each once its own value proposition is concretely true for
	// this user's data (queue outgrowing budget; an unsubscribed provider
	// already holding a month-plus of unwatched weight), not on a usage
	// counter or elapsed time. Dismiss/re-arm/retire state lives in sq:hints
	// (synced — see app-state.ts) rather than the zero-interaction shape
	// ListHint/SyncHint use, since both of these conditions can stay true
	// forever and a permanent nudge would just be the #242 nag problem back
	// in in-flow clothes.
	let hints = $state<Record<string, HintState>>({});

	function readHints(): Record<string, HintState> {
		try {
			const raw = localStorage.getItem('sq:hints');
			if (!raw) return {};
			const parsed = JSON.parse(raw);
			return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
		} catch {
			return {};
		}
	}

	function writeHints(next: Record<string, HintState>) {
		hints = next;
		try {
			localStorage.setItem('sq:hints', JSON.stringify(next));
		} catch {
			// Best-effort localStorage write; worst case the hint re-shows next visit
		}
	}

	function dismissHint(id: string) {
		const current = hints[id] ?? {};
		writeHints({
			...hints,
			[id]: {
				...current,
				dismissedAt: new Date().toISOString(),
				showCount: (current.showCount ?? 0) + 1
			}
		});
	}

	function markHintUsed(id: string) {
		if (hints[id]?.usedAt) return;
		writeHints({ ...hints, [id]: { ...hints[id], usedAt: new Date().toISOString() } });
	}

	const HINT_RE_ARM_DAYS = 30;
	const HINT_MAX_SHOWS = 3;

	function hintAvailable(id: string): boolean {
		const state = hints[id];
		if (!state) return true;
		if (state.usedAt) return false;
		if (!state.dismissedAt) return true;
		if ((state.showCount ?? 0) >= HINT_MAX_SHOWS) return false;
		const dismissedTime = new Date(state.dismissedAt).getTime();
		if (isNaN(dismissedTime)) return true; // fail open, matches cancelCandidates' convention
		return (Date.now() - dismissedTime) / 86400000 > HINT_RE_ARM_DAYS;
	}

	let totalRemainingMins = $derived.by(() => totalRemainingRuntime(queued));

	let ganttHintEligible = $derived(
		budgetHours > 0 && totalRemainingMins >= budgetHours * 60 && queueControls.viewMode !== 'lanes'
	);

	let topSuggestCandidate = $derived.by(() => {
		const candidates = aggregateByProvider(queued)
			.filter((s) => services.ids.size === 0 || !services.ids.has(s.provider_id))
			.sort((a, b) => b.totalMins - a.totalMins);
		return candidates[0] ?? null;
	});
	let suggestHintEligible = $derived(
		budgetHours > 0 && (topSuggestCandidate?.totalMins ?? 0) >= budgetHours * 60
	);

	let ganttHintShow = $derived(ganttHintEligible && hintAvailable('gantt'));
	let suggestHintShow = $derived(suggestHintEligible && hintAvailable('suggest'));

	// #291 — priority arbitration: at most one of these three renders at once.
	// Sync > Suggest > Gantt: data-loss-adjacent > money-adjacent >
	// viewing-convenience. SyncHint stays outside the sq:hints dismiss system
	// entirely (deliberate — see #289/#291's own discussion: giving it a
	// dismiss path would cut against it being the highest-priority one here).
	let activeDiscoveryHint = $derived.by((): 'sync' | 'suggest' | 'gantt' | null => {
		if (!loaded) return null;
		if (!syncEnabled && items.length > 0) return 'sync';
		if (suggestHintShow) return 'suggest';
		if (ganttHintShow) return 'gantt';
		return null;
	});

	$effect(() => {
		if (queueControls.viewMode === 'lanes') markHintUsed('gantt');
	});

	// ── Backup nudge (#258) ───────────────────────────────────────────────────
	// One time, once the queue holds real investment and this device has never
	// downloaded a backup. It is retired for good by dismissing it, and making a
	// backup removes its reason (the last-export record is read on load). It
	// waits its turn behind the other banners rather than stacking with them.
	let lastExport = $state<string | null>(null);
	// The copy depends on whether sync is on, which is looked up on its own, so the
	// nudge waits to know rather than flash the wrong one.
	let syncKnown = $state(false);
	let backupNudgeShow = $derived(
		loaded &&
			syncKnown &&
			!showBudgetCallout &&
			!cancelAlert &&
			backupNudgeDue({ items, lastExport }) &&
			hintAvailable('backup')
	);

	// ── Derived lists ─────────────────────────────────────────────────────────
	// "queued" always means there's something left to watch, independent of the
	// Watched and Caught up controls — used for cancel alerts and the budget. A
	// title you're caught up on has nothing left to watch yet (#347).
	let queued = $derived(items.filter((i) => watchState(i) === 'none'));

	// Existing collections in the queue for the detail panel picker — includes
	// collections created empty in Settings (Object.keys(queueColors)), which
	// have no items tagged yet so listCollections(items) alone would miss them.
	let existingCollections = $derived(listCollections(items, Object.keys(queueColors)));

	// The Watched switch is inclusive: off hides watched titles, on mixes them in.
	// The Caught up control (#347) does the same for titles you're caught up on, and
	// can also narrow the queue to just them.
	let baseItems = $derived(
		items.filter(
			(i) =>
				hiddenByState(watchState(i), {
					showWatched: queueControls.watchedOn,
					caughtUp: queueControls.caughtUp
				}) === null
		)
	);

	// The flat personal queue, unfiltered by list (#273 — list browsing/
	// filtering moved to /lists; this page is just the queue now).
	let visibleItems = $derived(
		filterByService(baseItems, queueControls.serviceFilter, services.ids)
	);

	// What the Watched switch, the Caught up control and the service filter are
	// keeping off the page, by cause, for the summary line (#346, #347).
	let hiddenTitles = $derived(
		hiddenInScope(items, {
			showWatched: queueControls.watchedOn,
			caughtUp: queueControls.caughtUp,
			serviceFilter: queueControls.serviceFilter,
			subscribedIds: services.ids
		})
	);

	function sorted(list: WatchlistItem[]): WatchlistItem[] {
		if (queueControls.sortBy === 'rank') {
			const mul = queueControls.sortDir === 'asc' ? 1 : -1;
			return [...list].sort((a, b) => ((a.sort_order ?? 0) - (b.sort_order ?? 0)) * mul);
		}
		return sortByField(list, queueControls.sortBy, queueControls.sortDir);
	}

	let flatItems = $derived(sorted(visibleItems));

	// Per-item list chips (#274 PR2) — personal (from this item's own
	// queue_tags) plus shared-derived (from sharedMembership) — precomputed
	// once here rather than re-derived per card/row in the Grid/List views.
	let chipsByItemId = $derived.by(
		() =>
			new Map<number, ItemChips>(
				visibleItems.map((item) => [
					item.id,
					buildItemChips(item, sharedMembership.get(itemKey(item)) ?? [], queueColors)
				])
			)
	);

	// ── Lifecycle ─────────────────────────────────────────────────────────────
	let dbError = $state('');
	// True only while an in-flight reorder write is settling — pauses the
	// drag zone so a second gesture can't start mid-write (#294-drag).
	let reordering = $state(false);

	const actionDeps: QueueActionDeps = {
		setItems: (next) => {
			items = next;
		},
		setBusy: (id, isBusy) => {
			if (isBusy) busy.add(id);
			else busy.delete(id);
		},
		setError: (message) => {
			dbError = message;
		}
	};

	async function reload() {
		await reloadQueue(actionDeps);
	}

	async function reorderRankedItems(newOrder: WatchlistItem[]) {
		reordering = true;
		try {
			await reorderItems(newOrder, actionDeps);
		} finally {
			reordering = false;
		}
	}

	// Fires once, right as a drag gesture picks up, with the id of the item
	// that was picked up. Snapshots the current visual order into place and
	// switches to Rank sort without a jump (see snapshotSortOrderLocally's
	// own doc comment), then populates the drop-zone action bar with actions
	// bound to this specific item. "Add to list" opens the focused Choose
	// List dialog rather than listing every personal/shared list as its own
	// tile — a wall of small same-sized targets read as visually
	// indistinguishable and were unreliable to aim for — and rather than the
	// full detail panel, which is heavier than this one job needs (#294-drag
	// Choose List dialog).
	function handleDragStart(id: number) {
		if (queueControls.sortBy !== 'rank') {
			snapshotSortOrderLocally(items, flatItems, actionDeps);
			setSortBy('rank');
		}
		const item = items.find((i) => i.id === id);
		if (!item) return;

		const actions: DragAction[] = [
			{
				label: 'Move to top',
				icon: '⬆️',
				run: () => moveItemToEdge(item, flatItems, 'top', actionDeps)
			},
			{
				label: 'Move to bottom',
				icon: '⬇️',
				run: () => moveItemToEdge(item, flatItems, 'bottom', actionDeps)
			},
			{
				label: 'Add to list',
				icon: '📁',
				run: async () => {
					chooseListItem = item;
				}
			}
		];
		startDragSession(actions);
	}

	const collectionActionDeps: CollectionActionDeps = {
		setBusy: () => {},
		setError: (message) => {
			dbError = message;
		}
	};

	async function loadSharedCollections() {
		sharedCollections = await listSharedCollections({ setBusy: () => {}, setError: () => {} });
		const updated: Record<string, string> = {};
		for (const coll of sharedCollections) updated[coll.id] = sharedListColor(coll);
		sharedListColors = updated;
		// Listing can turn an owner-deleted shared list into a plain list,
		// adding its titles to the queue; reload so they show.
		await reload();
	}

	// Best-effort background enhancement (chip display only) — silent-error
	// deps so one stale-key/transient decrypt failure never surfaces a scary
	// banner on the whole Queue page, matching lists/+page.svelte's
	// loadActivityCount precedent.
	async function loadSharedMembership() {
		const grouped: Record<string, { id: string; name: string; color: string }[]> = {};
		const loaded: { collection: SharedCollection; items: CollectionItem[] }[] = [];
		for (const coll of sharedCollections) {
			let failed = false;
			const { items: collItems } = await loadCollectionItems(coll, {
				setBusy: () => {},
				setError: (e) => {
					if (e) failed = true;
				}
			});
			if (!failed) loaded.push({ collection: coll, items: collItems });
			const color = sharedListColors[coll.id] ?? sharedListColor(coll);
			for (const ci of collItems) {
				const key = itemKey(ci);
				(grouped[key] ??= []).push({ id: coll.id, name: coll.name, color });
			}
		}
		sharedMembership = new Map(Object.entries(grouped));
		// Every list is in hand: make each title's watched state and seasons agree
		// with whichever holder, queue or list, changed them last (#337, #342). It
		// announces on WATCHED_MIRRORED_EVENT if it changed the queue, which
		// reloads below.
		void reconcileWatched(loaded);
	}

	onMount(() => {
		queueControls.sortBy = loadPref<SortKey>('sq:sort', 'added');
		queueControls.sortDir = loadPref<'asc' | 'desc'>(
			'sq:sortDir',
			SORT_DEFAULT_DIR[queueControls.sortBy]
		);
		queueControls.viewMode = loadPref<ViewKey>('sq:view', 'grid');
		queueControls.ready = true;
		budgetHours = readNumber('sq:budget', DEFAULT_BUDGET_HOURS);
		queueColors = getQueueColors();
		cancelAlertsEnabled = readBoolean('sq:cancel-alerts', false);
		dismissedAlerts = readRecord('sq:dismiss-cancel', {});
		hints = readHints();
		lastExport = getLastExport();

		const hasBudget = localStorage.getItem('sq:budget:weekly') !== null;
		const wasDismissed = localStorage.getItem('sq:budget-callout-dismissed') === 'true';
		if (!hasBudget && !wasDismissed) showBudgetCallout = true;

		// "Save before leaving" — browser native dialog when navigating away from the site
		function onBeforeUnload(e: BeforeUnloadEvent) {
			if (items.length > 0) e.preventDefault();
		}
		window.addEventListener('beforeunload', onBeforeUnload);
		// A background Jellyfin check (see +layout.svelte) can mark titles
		// after this page has loaded; reload so their badges show.
		window.addEventListener(LIBRARY_MARKED_EVENT, reload);
		// A watched mark made on a shared list can change this queue (#337).
		window.addEventListener(WATCHED_MIRRORED_EVENT, reload);

		Promise.all([reload(), ensureSubscribedLoaded()]).then(() => {
			loaded = true;
			// A series you're caught up on comes back when a new season airs, which only
			// shows once its release info is re-fetched (#347). Quiet, and at most every
			// few hours.
			void refreshCaughtUpReleases(items).then((changed) => {
				if (changed) void reload();
			});
		});

		isSyncEnabled().then((enabled) => {
			syncEnabled = enabled;
			syncKnown = true;
			if (enabled) loadSharedCollections().then(loadSharedMembership);
		});

		return () => {
			window.removeEventListener('beforeunload', onBeforeUnload);
			window.removeEventListener(LIBRARY_MARKED_EVENT, reload);
			window.removeEventListener(WATCHED_MIRRORED_EVENT, reload);
			// Avoids a one-frame stale-dock window when navigating to /lists,
			// which sets these independently on its own mount (#273) — queueControls
			// is a module-level singleton that outlives this page's own lifecycle.
			queueControls.ready = false;
			queueControls.hasItems = false;
		};
	});

	$effect(() => {
		try {
			localStorage.setItem('sq:sort', queueControls.sortBy);
			localStorage.setItem('sq:sortDir', queueControls.sortDir);
			localStorage.setItem('sq:view', queueControls.viewMode);
			localStorage.setItem('sq:budget', JSON.stringify(budgetHours));
		} catch {
			// Best-effort localStorage write; app works fine without persisted preferences
		}
	});

	// "Subscribed" filter is meaningless with zero subscribed services — fall back to "All".
	$effect(() => {
		if (queueControls.serviceFilter === 'subscribed' && services.ids.size === 0)
			queueControls.serviceFilter = 'all';
	});

	// Mirrors collection names into shared state so QueueDock (rendered from the
	// layout, without direct access to `items`) can list them in its popover —
	// still needed here even though this page no longer filters by list (#273),
	// since the Gantt view's "Group lanes by: List" toggle reads it too.
	$effect(() => {
		queueControls.collectionNames = existingCollections;
	});

	// Lets the nav know whether the dock has anything to show, for the lg+ inline
	// placement. Personal items only (#273) — this page no longer renders
	// anything shared-list-related, so shared-only accounts get no dock here.
	$effect(() => {
		queueControls.hasItems = loaded && items.length > 0;
	});

	// ── Actions ───────────────────────────────────────────────────────────────
	async function toggle(item: WatchlistItem, onSuccess?: () => void) {
		await toggleWatched(item, actionDeps, onSuccess);
	}
	async function remove(item: WatchlistItem, onSuccess?: () => void) {
		await removeQueueItem(item, actionDeps, onSuccess);
	}

	// ── Season progress ───────────────────────────────────────────────────────
	async function toggleSeason(item: WatchlistItem, seasonNum: number) {
		await toggleSeasonProgress(item, seasonNum, actionDeps);
	}

	async function stepEpisode(item: WatchlistItem, seasonNum: number, delta: 1 | -1) {
		await stepEpisodeProgress(item, seasonNum, delta, actionDeps);
	}
</script>

<svelte:head><title>Queuest — My Queue</title></svelte:head>

{#snippet seasonPicker(item: WatchlistItem)}
	<SeasonChips {item} onToggle={(n) => toggleSeason(item, n)} />
{/snippet}

<h1 class="sr-only">My Queue</h1>

<div class="space-y-4 xs:space-y-6 {loaded && items.length > 0 ? 'pb-24 lg:pb-0' : ''}">
	<!-- Storage error -->
	{#if dbError}
		<div
			class="flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 dark:border-red-800/40 dark:bg-red-950/20"
		>
			<p class="min-w-0 flex-1 text-sm text-red-700 dark:text-red-400">{dbError}</p>
			<button
				onclick={() => (dbError = '')}
				aria-label="Dismiss"
				class="shrink-0 text-red-400 transition-colors hover:text-red-600 dark:hover:text-red-200"
			>
				<svg
					class="h-4 w-4"
					fill="none"
					stroke="currentColor"
					viewBox="0 0 24 24"
					aria-hidden="true"
				>
					<path
						stroke-linecap="round"
						stroke-linejoin="round"
						stroke-width="2"
						d="M6 18L18 6M6 6l12 12"
					/>
				</svg>
			</button>
		</div>
	{/if}

	<!-- Cancellation alert -->
	{#if cancelAlert}
		{@const a = cancelAlert}
		<div
			class="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 dark:border-amber-700/40 dark:bg-amber-950/20"
		>
			<img
				src="{TMDB_IMG}/w45{a.logo}"
				alt={a.name}
				class="mt-0.5 h-6 w-6 shrink-0 rounded object-contain"
			/>
			<p class="min-w-0 flex-1 text-sm text-amber-800 dark:text-amber-300">
				<span class="font-semibold">{a.name}</span> — {formatRuntime(a.totalMins, 'tv')} left in your
				queue. You could finish it this month and pause your subscription.
			</p>
			<button
				onclick={() => dismissAlert(a.providerId)}
				aria-label="Dismiss"
				class="shrink-0 text-amber-400 transition-colors hover:text-amber-600 dark:hover:text-amber-200"
			>
				<svg
					class="h-4 w-4"
					fill="none"
					stroke="currentColor"
					viewBox="0 0 24 24"
					aria-hidden="true"
				>
					<path
						stroke-linecap="round"
						stroke-linejoin="round"
						stroke-width="2"
						d="M6 18L18 6M6 6l12 12"
					/>
				</svg>
			</button>
		</div>
	{/if}

	<!-- Budget callout (first visit, no budget set) -->
	{#if showBudgetCallout}
		<div
			class="flex flex-wrap items-center gap-3 rounded-xl border border-orange-200 bg-orange-50 px-4 py-3 dark:border-orange-700/40 dark:bg-orange-950/20"
		>
			<p class="text-sm font-medium text-orange-800 dark:text-orange-300">
				Set your monthly viewing budget to calibrate bar widths.
			</p>
			<div class="flex flex-wrap items-center gap-2 text-sm">
				<input
					type="number"
					aria-label="Hours per week"
					min="1"
					max="24"
					step="0.5"
					bind:value={calloutHoursPerWeek}
					class="w-14 rounded-lg bg-white px-2 py-1.5 text-center text-base sm:text-sm font-medium text-gray-900 outline-none ring-1 ring-orange-300 focus:ring-orange-500 dark:bg-gray-900 dark:text-white dark:ring-orange-700 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
				/>
				<span class="text-orange-700 dark:text-orange-400">hrs ×</span>
				<input
					type="number"
					aria-label="Weeks per month"
					min="1"
					max="6"
					step="0.5"
					bind:value={calloutWeeksPerMonth}
					class="w-14 rounded-lg bg-white px-2 py-1.5 text-center text-base sm:text-sm font-medium text-gray-900 outline-none ring-1 ring-orange-300 focus:ring-orange-500 dark:bg-gray-900 dark:text-white dark:ring-orange-700 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
				/>
				<span class="text-orange-700 dark:text-orange-400">weeks/mo</span>
			</div>
			<div class="ml-auto flex gap-2">
				<button
					onclick={dismissBudgetCallout}
					class="text-xs text-orange-400 hover:text-orange-600 dark:hover:text-orange-200"
					>Skip</button
				>
				<Button onclick={saveBudgetCallout} class="px-3 py-1.5 text-xs">Save</Button>
			</div>
		</div>
	{/if}

	<!-- Backup nudge (#258) -->
	<BackupNudge
		show={backupNudgeShow}
		count={items.length}
		{syncEnabled}
		onDismiss={() => markHintUsed('backup')}
	/>

	<!-- Summary line -->
	{#if loaded && items.length > 0}
		<div class="flex items-center justify-between gap-2">
			<p class="text-xs text-gray-500 dark:text-gray-500">
				{visibleItems.length} title{visibleItems.length === 1 ? '' : 's'} · ~{hms(
					visibleItems.reduce((s, i) => s + remainingRuntime(i), 0)
				)} remaining{queueControls.watchedOn ? ' · showing watched' : ''}{queueControls.caughtUp ===
				'include'
					? ' · showing caught up'
					: queueControls.caughtUp === 'only'
						? ' · only caught up'
						: ''}{#if hiddenTotal(hiddenTitles) > 0}&nbsp;·&nbsp;<HiddenTitlesNote
						counts={hiddenTitles}
					/>{/if}
			</p>
			{#if queueControls.viewMode !== 'lanes'}
				<button
					onclick={() => (selectMode ? exitSelectMode() : (selectMode = true))}
					class="shrink-0 text-xs font-medium {selectMode
						? 'text-orange-500'
						: 'text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200'}"
				>
					{selectMode ? 'Cancel' : 'Select'}
				</button>
			{/if}
		</div>
	{/if}

	<!-- Bulk action bar (#113) -->
	{#if selectMode}
		<div
			class="flex flex-wrap items-center gap-2 rounded-xl border border-orange-200 bg-orange-50 px-3 py-2.5 text-sm dark:border-orange-700/40 dark:bg-orange-950/20"
		>
			<span class="font-medium text-orange-800 dark:text-orange-300">
				{selectedIds.size} selected
			</span>
			<!-- Multi-select assignment picker (#274 PR2) — chips toggle staged
			     targets, committed together on "Assign". -->
			<div class="flex w-full flex-wrap items-center gap-1.5">
				{#each existingCollections as collection (collection)}
					{@const staged = stagedTags.has(collection)}
					<button
						type="button"
						disabled={bulkBusy || selectedIds.size === 0}
						aria-pressed={staged}
						onclick={() => toggleStagedTag(collection)}
						class="rounded-full px-2 py-0.5 text-[10px] font-medium transition-colors disabled:opacity-50 {staged
							? 'text-white'
							: 'bg-white text-gray-600 ring-1 ring-gray-200 hover:bg-gray-50 dark:bg-gray-900 dark:text-gray-300 dark:ring-gray-700'}"
						style={staged ? `background:${queueColors[collection] ?? '#f97316'}` : ''}
					>
						{collection}
					</button>
				{/each}
				{#each sharedCollections as coll (coll.id)}
					{@const staged = stagedSharedIds.has(coll.id)}
					{@const color = sharedListColors[coll.id] ?? '#9ca3af'}
					<button
						type="button"
						disabled={bulkBusy || selectedIds.size === 0}
						aria-pressed={staged}
						onclick={() => toggleStagedShared(coll.id)}
						class="rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors disabled:opacity-50 {staged
							? 'text-white'
							: 'hover:bg-gray-50 dark:hover:bg-gray-800'}"
						style={staged
							? `background:${color}; border-color:${color};`
							: `border-color:${color}; color:${color};`}
					>
						{coll.name}
					</button>
				{/each}
				<input
					type="text"
					placeholder="new list…"
					bind:value={bulkNewTagInput}
					disabled={bulkBusy || selectedIds.size === 0}
					onkeydown={(e) => {
						if (e.key === 'Enter') {
							e.preventDefault();
							stageTypedTag();
						}
					}}
					class="w-20 rounded border border-gray-200 bg-white px-1.5 py-1 text-xs text-gray-700 disabled:opacity-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200 focus:outline-none focus:ring-1 focus:ring-orange-500"
				/>
			</div>
			<div class="ml-auto flex flex-wrap items-center gap-1.5">
				<button
					disabled={bulkBusy ||
						selectedIds.size === 0 ||
						(stagedTags.size === 0 && stagedSharedIds.size === 0 && !bulkNewTagInput.trim())}
					onclick={bulkAssign}
					class="rounded bg-orange-500 px-2 py-1 text-xs font-medium text-white hover:bg-orange-400 disabled:opacity-40"
				>
					Assign{stagedTags.size + stagedSharedIds.size > 0
						? ` (${stagedTags.size + stagedSharedIds.size})`
						: ''}
				</button>
				<button
					disabled={bulkBusy || selectedIds.size === 0}
					onclick={bulkClearCollection}
					class="rounded bg-gray-100 px-2 py-1 text-xs text-gray-600 hover:bg-gray-200 disabled:opacity-40 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700"
				>
					Clear list
				</button>
				<button
					disabled={bulkBusy || selectedIds.size === 0}
					onclick={() => bulkMarkWatched(true)}
					class="rounded bg-gray-100 px-2 py-1 text-xs text-gray-600 hover:bg-gray-200 disabled:opacity-40 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700"
				>
					Mark watched
				</button>
				<button
					disabled={bulkBusy || selectedIds.size === 0}
					onclick={() => bulkMarkWatched(false)}
					class="rounded bg-gray-100 px-2 py-1 text-xs text-gray-600 hover:bg-gray-200 disabled:opacity-40 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700"
				>
					Mark unwatched
				</button>
				<button
					disabled={bulkBusy || selectedIds.size === 0}
					onclick={bulkRemoveSelected}
					class="rounded px-2 py-1 text-xs font-medium disabled:opacity-40 {bulkRemoveArmed
						? 'bg-red-600 text-white hover:bg-red-700'
						: 'bg-gray-100 text-red-500 hover:bg-red-100 dark:bg-gray-800 dark:hover:bg-red-900/30'}"
				>
					{bulkRemoveArmed ? 'Confirm remove' : 'Remove'}
				</button>
			</div>
		</div>
	{/if}

	<!-- Loading -->
	{#if !loaded}
		<div class="grid grid-cols-2 gap-3 sm:gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
			{#each { length: 5 } as _, i (i)}<div
					class="aspect-[2/3] animate-pulse rounded-xl bg-gray-200 dark:bg-gray-800"
				></div>{/each}
		</div>

		<!-- Empty: no items in queue at all. Routes into the same setup screen
		     Flow A's landing CTA does (#242) — reached this way by anyone who
		     skipped it entirely, most notably an invite-flow signup landing
		     here with nothing queued yet. Deliberately a CTA, not an
		     auto-redirect: someone who emptied an existing queue on purpose
		     should still be able to just look at an empty queue. -->
	{:else if items.length === 0}
		<div class="flex flex-col items-center justify-center py-12 text-center xs:py-24">
			<p class="mb-3 text-4xl xs:mb-4 xs:text-5xl">🎬</p>
			<p class="text-base font-medium text-gray-700 xs:text-lg dark:text-gray-300">
				Your queue is empty
			</p>
			<p class="mt-1 text-sm text-gray-500">Add a few titles and set your budget to get started.</p>
			<Button href={resolve('/add?onboarding=1')} class="mt-4 px-5 py-2.5 text-sm">
				Get started →
			</Button>
		</div>

		<!-- Empty: items exist but none match the current filters -->
	{:else if visibleItems.length === 0}
		<div class="flex flex-col items-center justify-center py-12 text-center xs:py-24">
			<p class="text-sm text-gray-500">Nothing matches these filters.</p>
		</div>

		<!-- ── GRID ──────────────────────────────────────────────────────────────── -->
	{:else if queueControls.viewMode === 'grid'}
		<QueueGridView
			items={flatItems}
			{budgetHours}
			{busy}
			{chipsByItemId}
			{selectMode}
			selected={selectedIds}
			dragBusy={reordering}
			onToggle={toggle}
			onRemove={remove}
			onOpenDetail={(item) => (detailItem = item)}
			onToggleSelect={toggleSelected}
			onReorder={reorderRankedItems}
			onDragStart={handleDragStart}
			{seasonPicker}
		/>

		<!-- ── LIST ─────────────────────────────────────────────────────────────── -->
	{:else if queueControls.viewMode === 'list'}
		<QueueListView
			items={flatItems}
			{budgetHours}
			{busy}
			{chipsByItemId}
			{selectMode}
			selected={selectedIds}
			dragBusy={reordering}
			onToggle={toggle}
			onRemove={remove}
			onOpenDetail={(item) => (detailItem = item)}
			onToggleSelect={toggleSelected}
			onReorder={reorderRankedItems}
			onDragStart={handleDragStart}
			{seasonPicker}
		/>

		<!-- ── GANTT LANES ────────────────────────────────────────────────────────── -->
	{:else}
		<QueueGanttView
			items={flatItems}
			{budgetHours}
			{busy}
			onToggle={toggle}
			onRemove={remove}
			{seasonPicker}
			{queueColors}
		/>
	{/if}
</div>

<SyncHint show={activeDiscoveryHint === 'sync'} count={items.length} />
<SuggestHint show={activeDiscoveryHint === 'suggest'} onDismiss={() => dismissHint('suggest')} />
<GanttHint show={activeDiscoveryHint === 'gantt'} onDismiss={() => dismissHint('gantt')} />

<!-- ── Detail panel ───────────────────────────────────────────────────────── -->
{#if detailItem}
	<!-- Follows the live queue rather than the copy taken when the panel opened, so a
	     season tick or an episode step shows in the panel as it happens (#134). The
	     opened copy is only the fallback for a title that has since left the queue. -->
	{@const opened = detailItem}
	{@const di = items.find((i) => i.id === opened.id) ?? opened}
	<DetailPanel
		item={{ ...di, activeQueueTags: activeQueueTags(di) }}
		{budgetHours}
		showSeasons={true}
		onToggleSeason={(seasonNum) => toggleSeason(di, seasonNum)}
		onStepEpisode={(seasonNum, delta) => stepEpisode(di, seasonNum, delta)}
		onClose={() => (detailItem = null)}
		{queueColors}
		onChooseLists={() => (chooseListItem = di)}
		onSetNote={async (notes) => {
			await setItemNote(di, notes, actionDeps);
			detailItem = items.find((i) => i.id === di.id) ?? null;
		}}
		onSetInLibrary={async (inLibrary) => {
			await setItemInLibrary(di, inLibrary, actionDeps);
			detailItem = items.find((i) => i.id === di.id) ?? null;
		}}
		{sharedCollections}
		activeSharedCollectionIds={sharedMembership.get(itemKey(di))?.map((c) => c.id) ?? []}
		{sharedListColors}
	>
		{#snippet footer(item)}
			<button
				class="flex-1 rounded-lg py-2 text-sm font-medium transition-colors
					{watchState(item) !== 'none'
					? 'bg-teal-100 text-teal-700 hover:bg-teal-200 dark:bg-teal-900/40 dark:text-teal-400 dark:hover:bg-teal-900/60'
					: 'bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700'}"
				disabled={busy.has(item.id)}
				title={watchButtonTitle(item)}
				onclick={async () => {
					await toggle(di);
					detailItem = items.find((i) => i.id === item.id) ?? null;
				}}>{watchButtonLabel(item, 'detail')}</button
			>
			<button
				class="rounded-lg bg-gray-100 px-4 py-2 text-sm text-gray-500 transition-colors hover:bg-red-100 hover:text-red-600 disabled:opacity-40 dark:bg-gray-800 dark:text-gray-400 dark:hover:bg-red-900/50 dark:hover:text-red-400"
				disabled={busy.has(item.id)}
				onclick={async () => {
					await remove(di);
					detailItem = null;
				}}>✕ Remove</button
			>
		{/snippet}
	</DetailPanel>
{/if}

<!-- ── Choose List dialog (#294-drag) ────────────────────────────────────────
     Separate from detailItem/DetailPanel above — can be open on its own
     (from the drag action bar's "Add to list" tile) or stacked on top of an
     already-open DetailPanel (from its own "Choose lists →" button), so
     each mutation refreshes both when they reference the same item. -->
{#if chooseListItem}
	{@const cli = chooseListItem}
	<ChooseListDialog
		item={{ ...cli, activeQueueTags: activeQueueTags(cli) }}
		{existingCollections}
		{queueColors}
		onAddTag={async (tag) => {
			await addItemToCollection(cli, tag, actionDeps);
			const fresh = items.find((i) => i.id === cli.id) ?? null;
			chooseListItem = fresh;
			if (detailItem?.id === cli.id) detailItem = fresh;
		}}
		onRemoveTag={async (tag) => {
			await removeItemFromCollection(cli, tag, actionDeps);
			const fresh = items.find((i) => i.id === cli.id) ?? null;
			chooseListItem = fresh;
			if (detailItem?.id === cli.id) detailItem = fresh;
		}}
		onClearTags={async () => {
			await clearItemCollections(cli, actionDeps);
			const fresh = items.find((i) => i.id === cli.id) ?? null;
			chooseListItem = fresh;
			if (detailItem?.id === cli.id) detailItem = fresh;
		}}
		{sharedCollections}
		activeSharedCollectionIds={sharedMembership.get(itemKey(cli))?.map((c) => c.id) ?? []}
		{sharedListColors}
		onAssignShared={async (collectionId) => {
			const coll = sharedCollections.find((c) => c.id === collectionId);
			if (!coll) return;
			const ok = await addItemsToSharedCollection(coll, [cli], collectionActionDeps);
			if (ok) await loadSharedMembership();
		}}
		onClose={() => (chooseListItem = null)}
	/>
{/if}

<!-- Filter dock now lives in src/routes/+layout.svelte (shared between the
     nav-inline lg+ placement and the fixed floating placement below lg). -->
