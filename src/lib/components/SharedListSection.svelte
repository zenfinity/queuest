<script lang="ts">
	// A shared list's presence on the Lists page (#189 follow-up) — collapsed
	// by default and only fetched/decrypted on first expand, so having several
	// shared lists doesn't cost a blob pull on every page load.
	//
	// Cards and rows are the queue's own QueueGridView/QueueListView (#334): a
	// shared item is adapted to a WatchlistItem-shaped view item (`toViewItem`)
	// whose `watched_at` is the list's watched state (#342) and whose numeric
	// `id` is a stable stand-in for its tmdb_id+media_type identity, and what only a shared list
	// has — the member-color edge and "Added by" tooltip, the New badge, the
	// ☆ ranking button, and the owner-only two-tap ✕ — is passed in
	// through the views' slots. Before this the card markup was a forked copy
	// that drifted from the queue's.
	import { onMount, tick, type Snippet } from 'svelte';
	import { resolve } from '$app/paths';
	import { dragHandleZone, dragHandle } from 'svelte-dnd-action';
	import { flip } from 'svelte/animate';
	import { itemKey, type WatchlistItem } from '$lib/types';
	import { remainingRuntime, hms, stepEpisode } from '$lib/progress';
	import {
		hiddenByState,
		toggledChange,
		watchButtonLabel,
		watchButtonTitle,
		watchedChange,
		watchStateOf
	} from '$lib/caught-up';
	import { queueControls, setSortBy } from '$lib/queue-controls.svelte';
	import { services } from '$lib/services.svelte';
	import { motion } from '$lib/motion.svelte';
	import {
		listMembers,
		loadCollectionItems,
		setCollectionWatchState,
		removeItemsFromSharedCollection,
		setCollectionSeasons,
		setCollectionEpisode,
		setCollectionInLibrary,
		removeItemFromSharedCollection,
		requestRemoval,
		withdrawRemovalRequest,
		keepRequestedTitle,
		setMyBallot,
		type SharedCollection,
		type CollectionMember
	} from '$lib/collection-actions';
	import {
		MAX_BALLOT_SIZE,
		isSharedWatched,
		sharedSeasonList,
		type CollectionItem,
		type BallotEntry
	} from '$lib/collection-sync';
	import { sharedViewId, sharedAsQueueItem } from '$lib/shared-view';
	import {
		isHiddenForMe,
		pendingRequesters,
		removalEntryOf,
		titlesWithRequests
	} from '$lib/removal-requests';
	import DetailWatchedButton from './DetailWatchedButton.svelte';
	import DetailRemoveButton from './DetailRemoveButton.svelte';
	import { bordaTally } from '$lib/ranking';
	import { memberColor } from '$lib/queue-colors';
	import { getSyncStatus } from '$lib/sync';
	import {
		mirrorWatchedEverywhere,
		setQueueProgress,
		WATCHED_MIRRORED_EVENT
	} from '$lib/watched-mirror';
	import { getLastViewed, markViewed, hasNewActivity } from '$lib/collection-activity';
	import {
		addCollectionItemToQueue,
		type ItemChips,
		type QueueActionDeps
	} from '$lib/queue-actions';
	import { startDragSession, type DragAction } from '$lib/drag-session.svelte';
	import DetailPanel from '$lib/components/DetailPanel.svelte';
	import RankingHint from '$lib/components/RankingHint.svelte';
	import type { SharedListContext } from '$lib/shared-list-context';
	import QueueGridView from '$lib/components/QueueGridView.svelte';
	import SeasonChips from '$lib/components/SeasonChips.svelte';
	import ListSelectBar from '$lib/components/ListSelectBar.svelte';
	import HiddenTitlesNote from '$lib/components/HiddenTitlesNote.svelte';
	import MemberLabel from '$lib/components/MemberLabel.svelte';
	import { hiddenTotal, type HiddenCounts } from '$lib/hidden-titles';
	import { SvelteSet } from 'svelte/reactivity';
	import QueueListView from '$lib/components/QueueListView.svelte';

	let {
		collection,
		color,
		budgetHours,
		footerActions,
		chipsFor,
		listContext,
		onCollapse,
		newCount,
		requestCount,
		addPath,
		initiallyOpen = false
	}: {
		collection: SharedCollection;
		color: string;
		budgetHours: number;
		// Extra content rendered in its own bordered strip at the bottom of the
		// card, only while `expanded` — lets a caller
		// (#273 follow-up) fold its own per-instance chrome (rename/invite/
		// info/color-picker) into the card without this component exposing any
		// of its internal state.
		footerActions?: Snippet;
		// The list chips for a title (#333): the other lists it's in, personal and
		// shared. Supplied by the Lists page, which is what knows your queue and
		// your other shared lists; without it, cards show no chips.
		chipsFor?: (item: CollectionItem) => ItemChips;
		// Lets the detail panel show and change which lists a title is in, and adds
		// "Add to list" to the drag bar (#332), as in the queue. Supplied by the
		// Lists page; without it the panel has no List section.
		listContext?: SharedListContext;
		// Small "N new" activity badge shown next to the name in the header
		// (#273 follow-up) — purely presentational, caller-computed, so it
		// stays visible even while collapsed rather than hiding behind
		// footerActions like the rest of the caller's chrome.
		newCount?: number;
		// How many titles have a removal request waiting on the owner (#376), for the
		// header while the list hasn't been opened yet (its titles aren't loaded until
		// it is). Once they are, the list counts its own. Owner's lists only.
		requestCount?: number;
		// Called when the list is collapsed (#350), so the caller can drop whatever it
		// had armed or open for it: a delete or leave waiting for its confirm, the
		// Info panel. Those controls only exist while expanded, and one left armed
		// behind a collapse would sit one click from firing with none of the context
		// of having just clicked it.
		onCollapse?: () => void;
		// Where "+ Add" in the pane goes (#340, moved from the header in #357): /add
		// aimed at this list, as an unresolved path. Without it the pane has no such link.
		addPath?: `/add?shared=${string}`;
		// Open on arrival and scroll into view (#340), for coming back from /add to
		// the list a title was just added to.
		initiallyOpen?: boolean;
	} = $props();

	let expanded = $state(false);
	let rootEl: HTMLDivElement | undefined = $state();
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
	// Whether this list shows the titles you asked the owner to remove (#376). They
	// are hidden for you by default, which is the point of asking; this is how you
	// get to one to bring it back. Per list, and only until you look away.
	let showRequested = $state(false);
	let showRankings = $state(false);
	// Two-tap confirm, same "arm, then a second click removes" pattern as the
	// bulk-remove/delete-list controls elsewhere in the app — this is
	// destructive for everyone in the list, not just the person clicking.
	let removeArmedKey: string | null = $state(null);
	let lastViewed: string | undefined = $state(undefined);
	let detailItem: CollectionItem | null = $state(null);

	const noop = { setBusy: () => {}, setError: (e: string) => (error = e) };

	function memberLabel(userId: string | null): string {
		if (!userId) return 'Someone';
		if (userId === myUserId) return 'You';
		return members.find((m) => m.userId === userId)?.email ?? 'A member';
	}

	// Who asked, for the owner's list of removal requests (#376). A member who has
	// since left the list still has their request on the title.
	function requesterLabel(userId: string): string {
		if (userId === myUserId) return 'You';
		return members.find((m) => m.userId === userId)?.email ?? 'A former list member';
	}
	let ownerLabel = $derived(
		members.find((m) => m.userId === collection.ownerUserId)?.email ?? 'the list owner'
	);

	// RankingHint's "Sam's stars combine with yours" copy names the real
	// collaborator when there's exactly one other member — the common case
	// for a shared list — and falls back to a plain "The group" for a solo
	// list (no one else to name yet) or 3+ members (naming just one would be
	// arbitrary and naming all of them would crowd out the actual point).
	let collaboratorLabel = $derived.by(() => {
		const others = members.filter((m) => m.userId !== myUserId);
		return others.length === 1 ? others[0].email : 'The group';
	});

	// Who added it, as a color, not which list it's in (#236) — the list's own
	// `color` is used elsewhere (its border), not here. The detail panel's "Added
	// by" dot uses this; the cards show the same color on the drag handle (#338).
	// Falls back to the same neutral gray the list color itself falls back to when
	// there's no id to hash.
	function addedByColor(item: CollectionItem): string {
		return item.added_by_account_id ? memberColor(item.added_by_account_id) : '#9ca3af';
	}

	// Watched and season progress are the list's own (#342): one state per title,
	// the same for every member, so the chips, the remaining runtime, the
	// ✓ Watched button and "hide watched" all read it, and nobody's initial is
	// shown against it.
	function isWatched(item: CollectionItem): boolean {
		return isSharedWatched(item);
	}
	function listSeasons(item: CollectionItem): number[] {
		return sharedSeasonList(item);
	}
	// The item as the watched helpers read a title (caught-up.ts) and the runtime
	// sums read a row: its details, with the list's watched state, seasons and
	// place in place of a queue row's own (shared-view.ts).
	function watchView(item: CollectionItem) {
		return sharedAsQueueItem(item);
	}
	function rt(item: CollectionItem): number {
		return remainingRuntime(sharedAsQueueItem(item));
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
		else onCollapse?.();
	}

	onMount(() => {
		if (!initiallyOpen) return;
		(async () => {
			expanded = true;
			await load();
			await tick();
			rootEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
		})();
	});

	async function toggleWatched(item: CollectionItem) {
		if (!myUserId) return;
		const key = itemKey(item);
		togglingKey = key;
		// A returning series is caught up rather than watched (#347): the change
		// carries its season ticks too, and nothing is marked watched.
		const change = toggledChange(watchView(item));
		const target = {
			tmdb_id: item.tmdb_id,
			media_type: item.media_type,
			watched: change.watched,
			...(change.seasons ? { seasons: change.seasons } : {})
		};
		// The change follows the title everywhere (#337, #342). Your queue row goes
		// first, locally and instantly, stamped now: if the page closes before the
		// network write below lands, the next reconcile sees the queue's newer
		// state and pushes it to this list rather than undoing what you just did.
		await setQueueProgress(target);
		const result = await setCollectionWatchState(collection, items, [{ item, change }], noop);
		if (result) {
			items = result;
			// ...and onto any other shared list that has the title. This list was
			// just written, so it's skipped.
			void mirrorWatchedEverywhere([target], { exceptCollectionId: collection.id });
		}
		togglingKey = '';
	}

	// Toggles one season of the list's progress (#329, #342). Like watched
	// (#337), your queue row goes first when the title is there, then this list,
	// then any other shared list with the title.
	async function toggleSeason(item: CollectionItem, seasonNumber: number) {
		if (!myUserId) return;
		const current = listSeasons(item);
		const next = (
			current.includes(seasonNumber)
				? current.filter((n) => n !== seasonNumber)
				: [...current, seasonNumber]
		).sort((a, b) => a - b);
		const target = { tmdb_id: item.tmdb_id, media_type: item.media_type, seasons: next };
		togglingKey = itemKey(item);
		await setQueueProgress(target);
		const result = await setCollectionSeasons(collection, items, item, next, noop);
		if (result) {
			items = result;
			// The detail panel reads from detailItem, a snapshot; refresh it.
			if (detailItem && itemKey(detailItem) === itemKey(item)) {
				detailItem = result.find((i) => itemKey(i) === itemKey(item)) ?? detailItem;
			}
			void mirrorWatchedEverywhere([target], { exceptCollectionId: collection.id });
		}
		togglingKey = '';
	}

	// One tap of + or − on a season's episode count (#134). The place is the list's
	// own, like the seasons: your queue row first when the title is there, then this
	// list, then any other shared list with the title. Finishing a season is a season
	// tick (so it is logged like one). Taps are applied one at a time, each from the
	// list as it is by then: a tap is quick, and `items` is only refreshed after the
	// write before it has finished, so two quick taps would both start from the same
	// place and the second would count for nothing.
	let stepping: Promise<void> = Promise.resolve();
	function stepEpisodeAction(item: CollectionItem, seasonNumber: number, delta: 1 | -1) {
		// A failure is reported and must not leave the taps after it waiting forever.
		stepping = stepping
			.then(() => applyEpisodeStep(item, seasonNumber, delta))
			.catch((e) => {
				error = e instanceof Error ? e.message : 'Could not save that. Try again.';
			});
		return stepping;
	}
	async function applyEpisodeStep(item: CollectionItem, seasonNumber: number, delta: 1 | -1) {
		if (!myUserId) return;
		const live = items.find((i) => itemKey(i) === itemKey(item)) ?? item;
		const step = stepEpisode(watchView(live), seasonNumber, delta);
		if (!step) return;
		if (step.kind === 'complete') {
			await toggleSeason(live, step.season);
			return;
		}
		const episode = step.kind === 'clear' ? null : { season: step.season, episode: step.episode };
		const target = { tmdb_id: live.tmdb_id, media_type: live.media_type, episode };
		togglingKey = itemKey(live);
		try {
			await setQueueProgress(target);
			const result = await setCollectionEpisode(collection, items, live, episode, noop);
			if (result) {
				items = result;
				void mirrorWatchedEverywhere([target], { exceptCollectionId: collection.id });
			}
		} finally {
			togglingKey = '';
		}
	}

	// ── Select mode and bulk actions (#335) ──────────────────────────────────
	let selectMode = $state(false);
	let selectedViewIds = new SvelteSet<number>();
	let bulkBusy = $state(false);
	let selectedItems = $derived(items.filter((i) => selectedViewIds.has(sharedViewId(i))));

	function exitSelect() {
		selectMode = false;
		selectedViewIds.clear();
	}
	function toggleSelectedFromView(qi: WatchlistItem) {
		if (selectedViewIds.has(qi.id)) selectedViewIds.delete(qi.id);
		else selectedViewIds.add(qi.id);
	}
	async function runBulk(act: (targets: CollectionItem[]) => Promise<void>) {
		bulkBusy = true;
		try {
			await act(selectedItems);
		} finally {
			bulkBusy = false;
		}
		exitSelect();
	}

	// The selected titles' watched state, in one write to this list. As with a
	// single toggle (#337, #342), the queue rows go first, locally, then this
	// list, then any other shared list with the titles.
	async function bulkWatched(watched: boolean) {
		await runBulk(async (targets) => {
			if (!myUserId || targets.length === 0) return;
			const changes = targets.map((item) => ({
				item,
				change: watchedChange(watchView(item), listSeasons(item), watched)
			}));
			const marks = changes.map(({ item, change }) => ({
				tmdb_id: item.tmdb_id,
				media_type: item.media_type,
				watched: change.watched,
				...(change.seasons ? { seasons: change.seasons } : {})
			}));
			for (const mark of marks) await setQueueProgress(mark);
			const result = await setCollectionWatchState(collection, items, changes, noop);
			if (result) {
				items = result;
				void mirrorWatchedEverywhere(marks, { exceptCollectionId: collection.id });
			}
		});
	}

	async function bulkCopyToQueue() {
		await runBulk(async (targets) => {
			for (const item of targets) await addCollectionItemToQueue(item, queueActionDeps);
		});
	}

	async function bulkRemoveFromList() {
		await runBulk(async (targets) => {
			const result = await removeItemsFromSharedCollection(collection, items, targets, noop);
			if (result) items = result;
		});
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

	// A member can't remove a title from a shared list, so the same ✕ Remove asks
	// the owner to (#376): the first tap arms, with the sentence the panel shows,
	// and the second hides the title for them and records the request. Nothing
	// changes for anyone else, so unlike removing it needs no more care than that.
	async function askToRemoveAction(item: CollectionItem) {
		if (!myUserId) return;
		const key = itemKey(item);
		if (removeArmedKey !== key) {
			removeArmedKey = key;
			return;
		}
		removingKey = key;
		const result = await requestRemoval(collection, items, item, myUserId, noop);
		if (result) items = result;
		// What you just asked about should disappear, not sit there because you
		// once chose to look at an earlier request.
		showRequested = false;
		removingKey = '';
		removeArmedKey = null;
	}

	// Takes a request back, or brings back a title the owner kept: it shows again.
	async function bringBackAction(item: CollectionItem) {
		if (!myUserId) return;
		removingKey = itemKey(item);
		const result = await withdrawRemovalRequest(collection, items, item, myUserId, noop);
		if (result) items = result;
		removingKey = '';
	}

	// The owner's "Keep it": the title stays, and stays hidden for whoever asked.
	async function keepAction(item: CollectionItem) {
		removingKey = itemKey(item);
		const result = await keepRequestedTitle(collection, items, item, pendingRequesters(item), noop);
		if (result) items = result;
		removingKey = '';
	}

	function inLibraryForMe(item: CollectionItem): string | null {
		return (myUserId && item.in_library?.[myUserId]) || null;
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

	// The filters, in stages, so the hidden-titles note (#346) counts exactly what
	// the view drops. Watched and caught up (#347) go first and are attributed
	// first, the same as in the queue and personal lists; what survives both is the
	// same either way.
	// What you asked the owner to remove (#376) goes before either, attributed first:
	// it is something you did to a title, not a filter. Hidden unless you've asked
	// to see them, which is how you get to one to bring it back.
	let notRequested = $derived(
		showRequested || !myUserId ? items : items.filter((i) => !isHiddenForMe(i, myUserId))
	);
	let notHiddenByState = $derived(
		notRequested.filter(
			(i) =>
				hiddenByState(watchStateOf(i, isWatched(i), listSeasons(i)), {
					showWatched: queueControls.watchedOn,
					caughtUp: queueControls.caughtUp
				}) === null
		)
	);
	let filteredByService = $derived.by(() => {
		const list = notHiddenByState;
		if (queueControls.serviceFilter === 'subscribed') {
			return list.filter((i) => i.providers.some((p) => services.ids.has(p.provider_id)));
		}
		if (queueControls.serviceFilter === 'not-subscribed') {
			return list.filter(
				(i) => i.providers.length > 0 && !i.providers.some((p) => services.ids.has(p.provider_id))
			);
		}
		return list;
	});
	let hiddenTitles: HiddenCounts = $derived.by(() => {
		let watched = 0;
		let caughtUp = 0;
		for (const i of notRequested) {
			const by = hiddenByState(watchStateOf(i, isWatched(i), listSeasons(i)), {
				showWatched: queueControls.watchedOn,
				caughtUp: queueControls.caughtUp
			});
			if (by === 'watched') watched++;
			else if (by === 'caught-up') caughtUp++;
		}
		return {
			requested: items.length - notRequested.length,
			watched,
			caughtUp,
			service: notHiddenByState.length - filteredByService.length
		};
	});

	let visibleItems = $derived.by(() => {
		const list = filteredByService;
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

	// ── Removal requests (#376) ──────────────────────────────────────────────
	// The owner's list of what members have asked to have removed: every title with
	// a request waiting, whatever the filters are hiding.
	let requestedItems = $derived(
		collection.role === 'owner'
			? items.filter((i) => !i.deleted_at && pendingRequesters(i).length > 0)
			: []
	);
	// What the header says before the list is opened, and once it is, what is true now.
	let requestsWaiting = $derived(
		collection.role !== 'owner' ? 0 : loaded ? titlesWithRequests(items) : (requestCount ?? 0)
	);
	// Titles you asked about that are on screen because you chose to show them.
	let shownRequested = $derived(
		showRequested && myUserId ? items.filter((i) => isHiddenForMe(i, myUserId)).length : 0
	);

	/** The marker on a card or row: what the title's request says, to whoever it matters to. */
	function requestChip(item: CollectionItem): string | null {
		if (collection.role === 'owner') {
			return pendingRequesters(item).length > 0 ? 'Removal requested' : null;
		}
		const state = removalEntryOf(item, myUserId)?.state;
		return state === 'asked' ? 'Asked to remove' : state === 'kept' ? 'Kept by owner' : null;
	}

	// ── The queue's own views, fed shared items (#334) ───────────────────────
	// QueueGridView/QueueListView key everything off a numeric `id`; a
	// CollectionItem's identity is tmdb_id+media_type. `toViewItem` adapts one to
	// the shape those views read — `watched_at` is the list's watched state (#342), `in_library_at`
	// is any member's (the 📀 reads "on a list member's media server") — and
	// `byViewId` maps a view callback's item back to the real CollectionItem.
	function toViewItem(item: CollectionItem): WatchlistItem {
		return sharedAsQueueItem(item, {
			inLibraryAt: Object.values(item.in_library ?? {})[0] ?? null
		});
	}
	let viewItems = $derived(visibleItems.map(toViewItem));
	let chipsByViewId = $derived(
		new Map<number, ItemChips>(
			chipsFor ? visibleItems.map((item) => [sharedViewId(item), chipsFor(item)]) : []
		)
	);
	let byViewId = $derived(new Map(items.map((i) => [sharedViewId(i), i])));
	// Which items have an action in flight, as the views' numeric ids.
	let busyIds = $derived(
		new Set(
			[togglingKey, removingKey]
				.filter(Boolean)
				.flatMap((k) => items.filter((i) => itemKey(i) === k).map(sharedViewId))
		)
	);

	// ── Drag on the main grid/list view (#294-drag Phase 3) ─────────────────
	// There's no canonical shared order to reorder into here — the "Rank"
	// criterion is a read-only Borda tally across every member's ballot, not
	// a writable field a drag could stamp — so "drag to reorder" can only
	// coherently mean "edit my own ballot," reusing setMyBallot exactly like
	// the ☆-to-rank panel above already does.
	//
	// Frozen, not stamped — unlike the personal queue's snapshot-then-switch
	// fix, there's no field here to pre-seed that would make the post-switch
	// tally-sorted view equal the current one, since the tally is a pure
	// function of everyone's ballots, not this one drag. Freezing what's on
	// screen the instant the drag starts, and only releasing it once the drag's
	// own effect (a ballot commit, or a drop-tile action) has landed, keeps the
	// switch to Rank sort from reflowing the view mid-gesture.
	let dragFrozen: WatchlistItem[] | null = $state(null);
	let shownItems = $derived(dragFrozen ?? viewItems);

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
	// view, with the id of the item that was picked up — populates the
	// drop-zone action bar with this item's ballot/queue actions.
	function handleViewDragStart(viewId: number) {
		const item = byViewId.get(viewId);
		if (!item) return;
		dragFrozen = viewItems;
		const release = async (run: () => unknown) => {
			try {
				await run();
			} finally {
				dragFrozen = null;
			}
		};
		const actions: DragAction[] = [
			{
				label: 'Copy to my queue',
				icon: '📥',
				run: () => release(() => addCollectionItemToQueue(item, queueActionDeps))
			},
			{
				label: 'Move to top of my ballot',
				icon: '⬆️',
				run: () =>
					release(() => pushBallot([itemKey(item), ...myBallot.filter((k) => k !== itemKey(item))]))
			}
		];
		if (listContext) {
			actions.push({
				label: 'Add to list',
				icon: '📁',
				run: () => release(() => listContext.chooseLists(item))
			});
		}
		if (myBallot.includes(itemKey(item))) {
			actions.push({
				label: 'Remove from my ballot',
				icon: '✕',
				run: () => release(() => toggleRank(item))
			});
		}
		startDragSession(actions);
		if (queueControls.sortBy !== 'rank') setSortBy('rank');
	}

	// No tile — the drop itself, wherever it landed in the frozen order,
	// becomes the new ballot (setMyBallot's own MAX_BALLOT_SIZE truncation
	// handles a longer list than 5 correctly).
	async function handleViewReorder(newOrder: WatchlistItem[]) {
		try {
			await pushBallot(
				newOrder.flatMap((qi) => {
					const item = byViewId.get(qi.id);
					return item ? [itemKey(item)] : [];
				})
			);
		} finally {
			dragFrozen = null;
		}
	}

	async function toggleWatchedFromView(qi: WatchlistItem) {
		const item = byViewId.get(qi.id);
		if (item) await toggleWatched(item);
	}

	function openDetailFromView(qi: WatchlistItem) {
		const item = byViewId.get(qi.id);
		if (item) detailItem = item;
	}
</script>

<!-- What only a shared list adds to the queue's cards and rows (#334). These are
     passed to QueueGridView/QueueListView as slots; they get the adapted view
     item and look the real CollectionItem up by id. Their buttons stop
     propagation themselves, since a click anywhere else on the card opens the
     detail panel. -->
{#snippet sharedBadge(qi: WatchlistItem, variant: 'grid' | 'row')}
	{@const item = byViewId.get(qi.id)}
	{@const chip = item ? requestChip(item) : null}
	{#if chip}
		{#if variant === 'grid'}
			<span
				class="absolute bottom-2 left-2 rounded bg-amber-900/85 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300"
				>{chip}</span
			>
		{:else}
			<span
				class="shrink-0 rounded-full bg-amber-100 px-1.5 py-0.5 text-[9px] font-semibold leading-none text-amber-800 dark:bg-amber-900/40 dark:text-amber-300"
				>{chip}</span
			>
		{/if}
	{/if}
	{#if item && hasNewActivity(item, lastViewed)}
		{#if variant === 'grid'}
			<span
				class="absolute top-2 right-2 rounded-full bg-orange-500 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white"
				>New</span
			>
		{:else}
			<span
				class="shrink-0 rounded-full bg-orange-500 px-1.5 py-0.5 text-[9px] font-semibold leading-none text-white"
				>New</span
			>
		{/if}
	{/if}
{/snippet}

{#snippet sharedSeasons(qi: WatchlistItem)}
	<SeasonChips
		item={qi}
		onToggle={(n) => {
			const item = byViewId.get(qi.id);
			if (item) toggleSeason(item, n);
		}}
	/>
{/snippet}

{#snippet sharedActionsBefore(qi: WatchlistItem)}
	{@const item = byViewId.get(qi.id)}
	{#if item}
		<button
			class="shrink-0 rounded-md px-2 py-1 text-xs font-medium transition-colors disabled:opacity-40 {rankOf(
				item
			)
				? 'bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-400'
				: 'bg-gray-100 text-gray-500 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-400 dark:hover:bg-gray-700'}"
			disabled={rankingBusy || (!rankOf(item) && myBallot.length >= MAX_BALLOT_SIZE)}
			onclick={(e) => {
				e.stopPropagation();
				toggleRank(item);
			}}
			aria-label={rankOf(item) ? `Remove ${item.title} from your ranking` : `Rank ${item.title}`}
			title={rankOf(item) ? `Ranked #${rankOf(item)} — tap to remove` : 'Add to your ranked picks'}
		>
			{rankOf(item) ? `★${rankOf(item)}` : '☆'}
		</button>
	{/if}
{/snippet}

{#snippet sharedRemove(qi: WatchlistItem)}
	{@const item = byViewId.get(qi.id)}
	<!-- Owner-only, and two taps: removing a title takes it off the list for
	     everyone. -->
	{#if item && collection.role === 'owner'}
		{@const key = itemKey(item)}
		<button
			class="shrink-0 rounded-md px-2 py-1 text-xs font-medium transition-colors disabled:opacity-40 {removeArmedKey ===
			key
				? 'bg-red-600 text-white hover:bg-red-700'
				: 'bg-gray-100 text-red-500 hover:bg-red-100 dark:bg-gray-800 dark:hover:bg-red-900/30'}"
			disabled={removingKey === key}
			onclick={(e) => {
				e.stopPropagation();
				removeItemAction(item);
			}}
			aria-label="Remove {item.title} from this list"
		>
			{removeArmedKey === key ? 'Confirm' : '✕'}
		</button>
	{/if}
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
						<span class="min-w-0 flex-1 truncate">
							<MemberLabel userId={member.userId} email={member.email} role={member.role} />
						</span>
					</li>
				{/each}
			</ul>
		</div>
	</div>
{/snippet}

{#snippet content()}
	<!-- The pane's two list-level actions (#357): "+ Add" opposite "Select". It is here
	     and not in the title bar, which stays one toggle; it shows on an empty or fully
	     hidden list too, which is where adding is most wanted. -->
	{#if addPath || (loaded && visibleItems.length > 0)}
		<div class="mb-3 flex items-center gap-2">
			{#if addPath}
				<a
					href={resolve(addPath)}
					class="-my-1 -ml-2 shrink-0 rounded px-2 py-1 text-xs font-medium text-orange-600 hover:bg-orange-50 dark:text-orange-400 dark:hover:bg-orange-900/20"
					aria-label="Add items to {collection.name}"
				>
					+ Add
				</a>
			{/if}
			{#if loaded && visibleItems.length > 0}
				<button
					onclick={() => (selectMode ? exitSelect() : (selectMode = true))}
					class="ml-auto shrink-0 text-xs font-medium {selectMode
						? 'text-orange-500'
						: 'text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200'}"
				>
					{selectMode ? 'Cancel' : 'Select'}
				</button>
			{/if}
		</div>
	{/if}
	{#if loaded && items.length > 0}
		{#if selectMode}
			<ListSelectBar
				count={selectedViewIds.size}
				busy={bulkBusy}
				actions={[
					{ label: 'Mark watched', run: () => bulkWatched(true) },
					{ label: 'Mark unwatched', run: () => bulkWatched(false) },
					{ label: 'Copy to my queue', run: bulkCopyToQueue },
					...(collection.role === 'owner'
						? [
								{
									label: 'Remove from list',
									danger: true,
									confirm: true,
									run: bulkRemoveFromList
								}
							]
						: [])
				]}
			/>
		{/if}
	{/if}
	{#if loaded && !loading && !error && requestedItems.length > 0}
		<!-- The owner's answers to make (#376). Whatever the filters are hiding, a
		     title someone asked to have removed is here. -->
		<section
			aria-label="Removal requests"
			class="mb-3 mr-3 rounded-lg border border-amber-200 bg-amber-50 p-3 dark:border-amber-900/50 dark:bg-amber-900/10"
		>
			<h3 class="mb-2 text-xs font-semibold text-amber-900 dark:text-amber-200">
				Removal requests
			</h3>
			<ul class="space-y-3">
				{#each requestedItems as requested (itemKey(requested))}
					{@const key = itemKey(requested)}
					<!-- Stacked on a phone, so the title and who asked get the width and the
					     two answers sit together under them. -->
					<li class="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
						<div class="min-w-0 sm:flex-1">
							<button
								type="button"
								class="block max-w-full text-left text-sm font-medium break-words text-gray-800 hover:underline dark:text-gray-200"
								onclick={() => (detailItem = requested)}>{requested.title}</button
							>
							<p class="text-xs break-words text-gray-500 dark:text-gray-400">
								{pendingRequesters(requested).map(requesterLabel).join(', ')} asked to remove it
							</p>
						</div>
						<div class="flex shrink-0 gap-2">
							<button
								type="button"
								class="shrink-0 rounded-md px-2 py-1 text-xs font-medium transition-colors disabled:opacity-40 {removeArmedKey ===
								key
									? 'bg-red-600 text-white hover:bg-red-700'
									: 'bg-white text-red-600 hover:bg-red-100 dark:bg-gray-800 dark:text-red-400 dark:hover:bg-red-900/30'}"
								disabled={removingKey === key}
								onclick={() => removeItemAction(requested)}
							>
								{removeArmedKey === key ? 'Confirm remove' : 'Remove it'}
							</button>
							<button
								type="button"
								class="shrink-0 rounded-md bg-white px-2 py-1 text-xs font-medium text-gray-700 transition-colors hover:bg-gray-100 disabled:opacity-40 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700"
								disabled={removingKey === key}
								onclick={() => keepAction(requested)}
							>
								Keep it
							</button>
						</div>
					</li>
				{/each}
			</ul>
		</section>
	{/if}
	{#if loaded && !loading && !error && hiddenTotal(hiddenTitles) > 0}
		<p class="mb-2 text-xs text-gray-500 dark:text-gray-400">
			<HiddenTitlesNote counts={hiddenTitles} onShowRequested={() => (showRequested = true)} />
		</p>
	{/if}
	{#if loaded && !loading && !error && shownRequested > 0}
		<p class="mb-2 text-xs text-gray-500 dark:text-gray-400">
			Showing {shownRequested} you asked to remove ·
			<button
				type="button"
				class="underline decoration-dotted underline-offset-2 hover:text-gray-700 dark:hover:text-gray-200"
				onclick={() => (showRequested = false)}
			>
				Hide {shownRequested === 1 ? 'it' : 'them'} again
			</button>
		</p>
	{/if}
	{#if loading}
		<p class="text-sm text-gray-500 dark:text-gray-400">Loading…</p>
	{:else if error}
		<p class="text-sm text-red-600 dark:text-red-400">{error}</p>
	{:else if visibleItems.length === 0}
		<p class="text-sm text-gray-400 dark:text-gray-600">
			{items.length === 0 ? 'Nothing here yet.' : 'Nothing matches these filters.'}
		</p>
	{:else if queueControls.viewMode === 'list'}
		<QueueListView
			items={shownItems}
			{budgetHours}
			busy={busyIds}
			{selectMode}
			selected={selectedViewIds}
			onToggleSelect={toggleSelectedFromView}
			chipsByItemId={chipsByViewId}
			dragBusy={rankingBusy}
			onToggle={toggleWatchedFromView}
			onRemove={async () => {}}
			onOpenDetail={openDetailFromView}
			onReorder={handleViewReorder}
			onDragStart={handleViewDragStart}
			handleColor={(qi) => {
				const adder = byViewId.get(qi.id)?.added_by_account_id;
				return adder ? memberColor(adder) : null;
			}}
			handleTitle={(qi) =>
				`Added by ${memberLabel(byViewId.get(qi.id)?.added_by_account_id ?? null)}`}
			badge={sharedBadge}
			seasonPicker={sharedSeasons}
			actionsBefore={sharedActionsBefore}
			removeAction={sharedRemove}
			libraryTitle="On a list member's media server"
		/>
	{:else}
		<!-- Grid is the fallback for every other view: the Lists page coerces the
		     Timeline view to grid on mount, so a third branch here would be dead. -->
		<QueueGridView
			items={shownItems}
			{budgetHours}
			busy={busyIds}
			{selectMode}
			selected={selectedViewIds}
			onToggleSelect={toggleSelectedFromView}
			chipsByItemId={chipsByViewId}
			dragBusy={rankingBusy}
			compact
			onToggle={toggleWatchedFromView}
			onRemove={async () => {}}
			onOpenDetail={openDetailFromView}
			onReorder={handleViewReorder}
			onDragStart={handleViewDragStart}
			handleColor={(qi) => {
				const adder = byViewId.get(qi.id)?.added_by_account_id;
				return adder ? memberColor(adder) : null;
			}}
			handleTitle={(qi) =>
				`Added by ${memberLabel(byViewId.get(qi.id)?.added_by_account_id ?? null)}`}
			highlight={(qi) => {
				const item = byViewId.get(qi.id);
				return item ? hasNewActivity(item, lastViewed) : false;
			}}
			badge={sharedBadge}
			seasonPicker={sharedSeasons}
			actionsBefore={sharedActionsBefore}
			removeAction={sharedRemove}
			libraryTitle="On a list member's media server"
		/>
	{/if}
	<!-- Rankings sit under the cards, just above the Info footer (#350): they are
	     about the whole list, so they read after it rather than before it. -->
	{#if loaded && !loading && !error && items.length > 0}
		<div class="mt-4 pr-3">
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
{/snippet}

<div
	bind:this={rootEl}
	class="scroll-mt-16 rounded-tl-xl border-t-2 border-l-2"
	style="border-color: {color}"
>
	<div>
		<button
			onclick={toggleOpen}
			class="flex w-full min-w-0 items-center gap-2 px-3 py-2.5 text-left"
			aria-expanded={expanded}
			aria-label="Toggle {collection.name}"
		>
			<span
				class="text-gray-400 transition-transform dark:text-gray-500 {expanded ? 'rotate-90' : ''}"
				>▸</span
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
			{#if requestsWaiting > 0}
				<span
					class="shrink-0 rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white"
				>
					{requestsWaiting} removal request{requestsWaiting === 1 ? '' : 's'}
				</span>
			{/if}
			{#if loaded}
				<span class="shrink-0 text-xs text-gray-400 dark:text-gray-500">
					{visibleItems.length} title{visibleItems.length === 1 ? '' : 's'}{visibleItems.length > 0
						? ` · ~${hms(remainingMins)}`
						: ''}
				</span>
			{/if}
		</button>
	</div>
	{#if expanded}
		<div class="border-t border-gray-100 py-3 pl-3 dark:border-gray-800/60">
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

{#if detailItem}
	<!-- Read live from `items`: the panel's `detailItem` is a snapshot from when it was opened. -->
	{@const opened = detailItem}
	{@const di = items.find((i) => itemKey(i) === itemKey(opened)) ?? opened}
	<DetailPanel
		item={{
			// Mine, here: the checkbox is the viewer's own mark, unlike a card's 📀.
			...sharedAsQueueItem(di, { inLibraryAt: inLibraryForMe(di) }),
			addedByEmail: di.added_by_account_id
				? (members.find((m) => m.userId === di.added_by_account_id)?.email ?? 'A member')
				: null,
			addedByColor: addedByColor(di),
			inLibraryElsewhere: inLibraryElsewhere(di),
			activeQueueTags: listContext?.membershipOf(di).personal
		}}
		queueColors={listContext?.queueColors}
		sharedCollections={listContext?.sharedCollections}
		activeSharedCollectionIds={listContext?.membershipOf(di).sharedIds}
		sharedListColors={listContext?.sharedListColors}
		onChooseLists={listContext ? () => listContext.chooseLists(di) : undefined}
		{budgetHours}
		showSeasons={true}
		onToggleSeason={myUserId ? (n) => toggleSeason(di, n) : undefined}
		onStepEpisode={myUserId ? (n, delta) => stepEpisodeAction(di, n, delta) : undefined}
		onClose={() => (detailItem = null)}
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
			<DetailWatchedButton
				active={watchStateOf(di, isWatched(di), listSeasons(di)) !== 'none'}
				label={watchButtonLabel(watchView(di), 'detail')}
				title={watchButtonTitle(watchView(di))}
				disabled={togglingKey === itemKey(di)}
				onclick={async () => {
					await toggleWatched(di);
					detailItem = items.find((i) => itemKey(i) === itemKey(di)) ?? null;
				}}
			/>
			{#if collection.role === 'owner'}
				{@const key = itemKey(di)}
				<DetailRemoveButton
					armed={removeArmedKey === key}
					disabled={removingKey === key}
					onclick={async () => {
						const wasArmed = removeArmedKey === key;
						await removeItemAction(di);
						if (wasArmed) detailItem = null;
					}}
				/>
			{:else if myUserId}
				<!-- A member can't remove a title, so Remove asks the owner to (#376). The
				     notice above says what the confirming tap does. Once they have asked, the
				     title is hidden for them and this is how they bring it back. -->
				{@const key = itemKey(di)}
				{#if isHiddenForMe(di, myUserId)}
					<button
						class="rounded-lg bg-gray-100 px-4 py-2 text-sm text-gray-700 transition-colors hover:bg-gray-200 disabled:opacity-40 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700"
						disabled={removingKey === key}
						onclick={() => bringBackAction(di)}>↩ Bring back</button
					>
				{:else}
					<DetailRemoveButton
						armed={removeArmedKey === key}
						armedLabel="Hide and ask"
						disabled={removingKey === key}
						onclick={async () => {
							const wasArmed = removeArmedKey === key;
							await askToRemoveAction(di);
							if (wasArmed) detailItem = null;
						}}
					/>
				{/if}
			{/if}
		{/snippet}
		{#snippet notice()}
			{#if collection.role === 'owner'}
				{@const asking = pendingRequesters(di)}
				{#if asking.length > 0}
					<div
						class="shrink-0 border-t border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 dark:border-amber-900/50 dark:bg-amber-900/20 dark:text-amber-200"
					>
						<p>{asking.map(requesterLabel).join(', ')} asked to remove this.</p>
						<p class="mt-0.5 opacity-80">
							✕ Remove takes it off the list for everyone. Keeping it leaves it there, still hidden
							for them.
						</p>
						<button
							type="button"
							class="mt-2 rounded-md bg-white px-2 py-1 text-xs font-medium text-gray-700 transition-colors hover:bg-gray-100 disabled:opacity-40 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700"
							disabled={removingKey === itemKey(di)}
							onclick={() => keepAction(di)}>Keep it</button
						>
					</div>
				{/if}
			{:else if myUserId}
				{@const mine = removalEntryOf(di, myUserId)?.state}
				{@const armed = removeArmedKey === itemKey(di) && !isHiddenForMe(di, myUserId)}
				{#if armed || mine === 'asked' || mine === 'kept'}
					<p
						class="shrink-0 border-t border-gray-100 px-4 py-3 text-xs text-gray-600 dark:border-gray-800 dark:text-gray-400"
					>
						{#if armed}
							Hide this for you and ask {ownerLabel} to remove it for everyone?
						{:else if mine === 'asked'}
							You asked {ownerLabel} to remove this. It stays hidden for you until you bring it back.
						{:else}
							{ownerLabel} kept this on the list. It stays hidden for you until you bring it back.
						{/if}
					</p>
				{/if}
			{/if}
		{/snippet}
	</DetailPanel>
{/if}
