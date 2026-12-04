<script lang="ts">
	// Lists — personal collections and their collaborative counterpart, pulled
	// out of Settings into their own route. They'd grown into the app's most
	// interactive surface (create/rename/color/share/invite/QR/remove-member,
	// two live decrypt-and-diff badges) and were easy to miss buried under
	// Appearance/My Queue/Sync — this gives them equal footing in the nav
	// instead. "Lists" in the UI; the underlying data/API/type names are still
	// `collection` throughout the codebase — renaming those touches the crypto
	// schema and API surface for zero user-facing benefit, so this is a
	// presentation-layer rename only.
	import { SvelteSet } from 'svelte/reactivity';
	import { hasActiveTag, itemKey, activeQueueTags, type WatchlistItem } from '$lib/types';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { onMount, tick } from 'svelte';
	import { addHrefForList, addHrefForSharedList } from '$lib/add-actions';
	import { getAll, renameCollectionTag, clearCollectionTag } from '$lib/db';
	import { isSyncEnabled } from '$lib/sync';
	import { copyText } from '$lib/clipboard';
	import { WATCHED_MIRRORED_EVENT, reconcileWatched } from '$lib/watched-mirror';
	import {
		effectiveSharedWatch,
		sharedSeasonList,
		type CollectionItem
	} from '$lib/collection-sync';
	import type { SharedListContext } from '$lib/shared-list-context';
	import { account } from '$lib/account.svelte';
	import {
		listCollections as listSharedCollections,
		promoteCollection,
		createInvite,
		listInvites,
		revokeInvite,
		removeMemberAndRotate,
		renameSharedCollection,
		setSharedCollectionColor,
		listMembers,
		loadCollectionItems,
		addItemsToSharedCollection,
		deleteSharedCollection,
		leaveSharedCollection,
		takeDemotedListNotices,
		type SharedCollection,
		type CollectionMember,
		type OutstandingInvite,
		type CollectionActionDeps
	} from '$lib/collection-actions';
	import { getLastViewed, countNewActivity } from '$lib/collection-activity';
	import { createShareLink } from '$lib/share-create-actions';
	import {
		getQueueColors,
		setQueueColor,
		renameCollectionColor,
		deleteCollectionColor,
		sharedListColor
	} from '$lib/queue-colors';
	import {
		listCollections,
		buildItemChips,
		bulkAddToCollection,
		bulkRemoveFromCollection,
		bulkSetWatched,
		addCollectionItemToQueue,
		type ItemChips,
		sortByRank,
		sortByField,
		visibleInList,
		hiddenInScope,
		summarizeList,
		type TitleFilterView,
		reorderCollectionItems,
		snapshotTagRankLocally,
		moveCollectionItemToEdge,
		toggleWatched,
		removeQueueItem,
		toggleSeasonProgress,
		addItemToCollection,
		removeItemFromCollection,
		clearItemCollections,
		setItemNote,
		setItemInLibrary,
		type QueueActionDeps
	} from '$lib/queue-actions';
	import { startDragSession, type DragAction } from '$lib/drag-session.svelte';
	import { DEFAULT_BUDGET_HOURS, hms } from '$lib/progress';
	import { readNumber } from '$lib/storage';
	import { services, ensureSubscribedLoaded } from '$lib/services.svelte';
	import { queueControls, SORT_DEFAULT_DIR, setSortBy } from '$lib/queue-controls.svelte';
	import HiddenTitlesNote from '$lib/components/HiddenTitlesNote.svelte';
	import { NONE_HIDDEN, hiddenTotal, type HiddenCounts } from '$lib/hidden-titles';
	import type { SortKey, ViewKey } from '$lib/queue-controls.svelte';
	import SharedListSection from '$lib/components/SharedListSection.svelte';
	import ListSelectBar from '$lib/components/ListSelectBar.svelte';
	import DetailPanel from '$lib/components/DetailPanel.svelte';
	import SeasonChips from '$lib/components/SeasonChips.svelte';
	import ChooseListDialog from '$lib/components/ChooseListDialog.svelte';
	import ListHint from '$lib/components/ListHint.svelte';
	import ShareHint from '$lib/components/ShareHint.svelte';
	import Button from '$lib/components/Button.svelte';
	import { watchButtonLabel, watchButtonTitle, watchState } from '$lib/caught-up';
	import QueueGridView from '$lib/components/QueueGridView.svelte';
	import QueueListView from '$lib/components/QueueListView.svelte';

	// Mirrors app/+page.svelte's own helper — sortBy/sortDir/viewMode are
	// shared, persisted preferences (#273), so whichever of /app or /lists is
	// mounted needs to both hydrate and keep writing them.
	function loadPref<T extends string>(key: string, fallback: T): T {
		try {
			return (localStorage.getItem(key) as T) ?? fallback;
		} catch {
			return fallback;
		}
	}

	let syncEnabled = $state(false);

	// ── Coming back from /add (#340) ──────────────────────────────────────────
	// /add returns here with ?list=<name> or ?shared=<id> once a title lands in
	// that list: open it and scroll to it, so the title just added is in view.
	// Read once at load, not tracked: later changes to the URL shouldn't re-open
	// a list someone just collapsed.
	const revealList = page.url.searchParams.get('list');
	const revealShared = page.url.searchParams.get('shared');

	async function revealRequestedList() {
		if (!revealList || !collections.includes(revealList)) return;
		expandedCollections.add(revealList);
		await tick();
		const card = [...document.querySelectorAll<HTMLElement>('[data-list-card]')].find(
			(el) => el.dataset.listCard === revealList
		);
		card?.scrollIntoView({ behavior: 'smooth', block: 'start' });
	}

	// ── Shared Lists ──────────────────────────────────────────────────────────
	let sharedCollections: SharedCollection[] = $state([]);
	let promoteArmed: string | null = $state(null);
	let promoting = $state(false);
	let promoteError = $state('');
	let openCollection: SharedCollection | null = $state(null);
	let inviteLink = $state('');
	let inviteCopied = $state(false);
	let inviteQr = $state('');
	let showInviteQr = $state(false);
	let inviteError = $state('');
	let removingMember: { collectionId: string; userId: string } | null = $state(null);
	let removalError = $state('');
	let openMembers: CollectionMember[] = $state([]);
	let loadingMembers = $state(false);
	let outstandingInvites: OutstandingInvite[] = $state([]);
	let loadingInvites = $state(false);
	let revokingInviteId: string | null = $state(null);
	let revokeError = $state('');
	let newActivityCounts: Record<string, number> = $state({});
	let renamingSharedId: string | null = $state(null);
	let sharedRenameInput = $state('');
	let sharedRenameBusy = $state(false);
	let sharedRenameError = $state('');
	// Deliberately its own map, not queueColors — that one is keyed by
	// personal list *name* and doubles as the "which names exist" source for
	// the Lists section (see listCollections's extraNames below). Reusing it
	// keyed by shared-list *id* briefly leaked shared list ids in as phantom
	// empty personal lists the first time this shipped.
	let sharedListColors = $state<Record<string, string>>({});
	// Which shared lists each item already belongs to (#287), keyed by
	// itemKey so a personal item can be matched against shared-collection
	// items despite the two having unrelated id schemes. Mirrors
	// app/+page.svelte's identical map exactly.
	let sharedMembership = $state<Map<string, { id: string; name: string; color: string }[]>>(
		new Map()
	);

	// ── Delete (owner) / Leave (member) a shared list ─────────────────────
	// Either way the titles are kept: an owner's members get a plain list on
	// their next visit; a leaving member gets one right away. See
	// collection-actions.ts's leaveSharedCollection / listCollections.
	let sharedRemoveArmed = $state<string | null>(null);
	let sharedRemoveBusy = $state(false);
	let sharedRemoveError = $state('');
	let demotedNotices = $state<{ name: string; reason: 'deleted' | 'left' }[]>([]);

	/** Picks up lists that just became plain ones and refreshes the personal
	 * lists above, since their titles landed there. */
	async function absorbDemotions() {
		const notices = takeDemotedListNotices();
		if (notices.length === 0) return;
		demotedNotices = [...demotedNotices, ...notices];
		items = await getAll();
		queueColors = getQueueColors();
		collections = listCollections(items, Object.keys(queueColors));
	}

	async function removeSharedList(coll: SharedCollection) {
		if (sharedRemoveArmed !== coll.id) {
			sharedRemoveArmed = coll.id;
			sharedRemoveError = '';
			return;
		}
		sharedRemoveBusy = true;
		const deps = { setBusy: () => {}, setError: (e: string) => (sharedRemoveError = e) };
		const ok =
			coll.role === 'owner'
				? await deleteSharedCollection(coll, deps)
				: (await leaveSharedCollection(coll, deps)) !== null;
		sharedRemoveBusy = false;
		if (!ok) return;
		sharedRemoveArmed = null;
		if (openCollection?.id === coll.id) openCollection = null;
		await loadSharedCollections();
		await absorbDemotions();
	}

	// Why the last load of the shared lists failed, or '' (#320). A failed load
	// used to come back as an empty list and render as "No shared lists yet" —
	// indistinguishable from really having none (an expired sign-in did exactly
	// that). Now it keeps whatever was already showing and says what went wrong.
	let sharedLoadError = $state('');

	async function loadSharedCollections() {
		let loadError = '';
		const loaded = await listSharedCollections({
			setBusy: () => {},
			setError: (e) => (loadError = e)
		});
		sharedLoadError = loadError;
		if (loadError) return;
		sharedCollections = loaded;
		await absorbDemotions();
		// Fire off per-list "what's new" checks in the background — each is
		// a decrypt, so this shouldn't block the list itself from rendering.
		for (const coll of sharedCollections) {
			loadActivityCount(coll);
		}
		const updated: Record<string, string> = {};
		for (const coll of sharedCollections) updated[coll.id] = sharedListColor(coll);
		sharedListColors = updated;
	}

	// Owner-only (#237) — server-enforced too, so this is UX, not the real
	// gate. The color is now the same for every member/device, so letting
	// any member repaint it would be the same odd asymmetry rename already
	// avoids by being owner-only.
	async function updateSharedListColor(coll: SharedCollection, color: string) {
		const result = await setSharedCollectionColor(coll, color, {
			setBusy: () => {},
			setError: () => {}
		});
		if (!result) return;
		sharedCollections = sharedCollections.map((c) => (c.id === result.id ? result : c));
		sharedListColors = { ...sharedListColors, [result.id]: color };
	}

	async function loadActivityCount(coll: SharedCollection) {
		const watermark = await getLastViewed(coll.id);
		if (!watermark) return;
		const { items } = await loadCollectionItems(coll, { setBusy: () => {}, setError: () => {} });
		newActivityCounts = { ...newActivityCounts, [coll.id]: countNewActivity(items, watermark) };
	}

	// Powers DetailPanel's shared-list chips (#287) — mirrors
	// app/+page.svelte's loadSharedMembership exactly.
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
		// Make each title's watched state and seasons agree with whichever holder,
		// queue or list, changed them last (#337, #342); announces on
		// WATCHED_MIRRORED_EVENT if it changed the queue.
		void reconcileWatched(loaded);
	}

	// A watched mark made on a shared list can change the queue, and the reverse
	// (#337) — re-read the personal items so the lists above reflect it.
	async function reloadPersonalItems() {
		items = await getAll();
		collections = listCollections(items, Object.keys(queueColors));
	}

	// Promotion is the only way a shared list is born (#145) — there is no
	// create-from-scratch form, so there's exactly one on-ramp rather than two
	// unrelated things both called "Lists".
	async function doPromoteCollection(name: string) {
		promoting = true;
		promoteError = '';
		try {
			// Carried over to the shared side so promoting doesn't hand the list
			// a random new color it never had before.
			const oldColor = queueColors[name];
			const created = await promoteCollection(name, items, {
				setBusy: () => {},
				setError: (e) => (promoteError = e)
			});
			if (created) {
				sharedCollections = [...sharedCollections, created];
				promoteArmed = null;
				// Best-effort: a failure here shouldn't read as the promotion
				// itself having failed — the list already exists at this point,
				// just without its carried-over color.
				if (oldColor) await updateSharedListColor(created, oldColor);
				await loadSharedMembership();
				// The personal list's own color entry is left alone — promotion
				// is additive (#274), so "{name}" still exists as a real personal
				// list with its item(s) in it, showing under both sections here
				// is the correct, intended state, not a leftover to clean up.
				items = await getAll();
				collections = listCollections(items, Object.keys(queueColors));
			}
		} finally {
			promoting = false;
		}
	}

	async function generateInviteLink() {
		if (!openCollection) return;
		inviteLink = '';
		inviteCopied = false;
		inviteQr = '';
		showInviteQr = false;
		inviteError = '';
		const link = await createInvite(openCollection, window.location.origin, {
			setBusy: () => {},
			setError: (e) => (inviteError = e)
		});
		if (link) {
			inviteLink = link;
			await loadOutstandingInvites();
		}
	}

	async function loadOutstandingInvites() {
		if (!openCollection) return;
		loadingInvites = true;
		outstandingInvites = await listInvites(openCollection.id, {
			setBusy: () => {},
			setError: () => {}
		});
		loadingInvites = false;
	}

	async function doRevokeInvite(invite: OutstandingInvite) {
		if (revokingInviteId !== invite.id) {
			revokingInviteId = invite.id;
			revokeError = '';
			return;
		}
		const ok = await revokeInvite(openCollection!.id, invite.id, {
			setBusy: () => {},
			setError: (e) => (revokeError = e)
		});
		if (ok) {
			outstandingInvites = outstandingInvites.filter((i) => i.id !== invite.id);
			revokingInviteId = null;
		}
	}

	// The QR code is only rendered on demand — most people just copy the link,
	// and generating it up front would mean pulling in the encoder for every
	// visitor to this panel rather than the ones who ask for it.
	async function toggleInviteQr() {
		showInviteQr = !showInviteQr;
		if (showInviteQr && !inviteQr && inviteLink) {
			const { toQrSvg } = await import('$lib/qrcode');
			inviteQr = await toQrSvg(inviteLink);
		}
	}

	async function loadOpenMembers() {
		if (!openCollection) return;
		loadingMembers = true;
		openMembers = await listMembers(openCollection.id, { setBusy: () => {}, setError: () => {} });
		loadingMembers = false;
	}

	async function copyInviteLink() {
		if (!inviteLink) return;
		if (!(await copyText(inviteLink))) return;
		inviteCopied = true;
		setTimeout(() => (inviteCopied = false), 2000);
	}

	async function doRemoveMember() {
		if (!removingMember || !openCollection) return;
		const result = await removeMemberAndRotate(openCollection, removingMember.userId, {
			setBusy: () => {},
			setError: (e) => (removalError = e)
		});
		if (result) {
			await loadSharedCollections();
			openCollection = sharedCollections.find((c) => c.id === openCollection!.id) || null;
			removingMember = null;
			await loadOpenMembers();
		}
	}

	function startSharedRename(coll: SharedCollection) {
		renamingSharedId = coll.id;
		sharedRenameInput = coll.name;
		sharedRenameError = '';
	}

	async function saveSharedRename(coll: SharedCollection) {
		const name = sharedRenameInput.trim();
		if (!name || name === coll.name) {
			renamingSharedId = null;
			return;
		}
		sharedRenameBusy = true;
		const result = await renameSharedCollection(coll, name, {
			setBusy: () => {},
			setError: (e) => (sharedRenameError = e)
		});
		sharedRenameBusy = false;
		if (result) {
			sharedCollections = sharedCollections.map((c) => (c.id === coll.id ? result : c));
			renamingSharedId = null;
		}
	}

	// ── Personal Lists ────────────────────────────────────────────────────────
	let loaded = $state(false);
	let queueColors = $state<Record<string, string>>({});
	let collections = $state<string[]>([]);
	// Header count/runtime per list, derived from `items` and the same filters the
	// list body applies (#331) — so it can't go stale after a remove or a
	// season toggle, and it never counts titles the list is hiding. `total` is
	// every title in the list regardless of filters, for the copy that has to
	// talk about the whole list (empty state, promote warning).
	const listStats = $derived.by(() => {
		const stats: Record<
			string,
			{ count: number; runtime: number; total: number; hidden: HiddenCounts }
		> = {};
		for (const collection of collections) {
			const tagged = items.filter((i) => hasActiveTag(i, collection));
			stats[collection] = {
				...summarizeList(visibleFor(collection)),
				total: tagged.length,
				// What the watched switch and the service filter are hiding in this
				// list (#346), so a header or a chip elsewhere isn't a mystery.
				hidden: hiddenInScope(tagged, titleFilterView())
			};
		}
		return stats;
	});
	let items = $state<WatchlistItem[]>([]);
	let renamingCollection = $state<string | null>(null);
	let renameInput = $state('');
	let deleteArmed = $state<string | null>(null);
	let manageBusy = $state(false);
	let newCollectionInput = $state('');

	// ── Per-list rank / titles (#274 PR2, restyled #273) ─────────────────────
	// Each list — personal or shared — is its own accordion: a card bordered
	// in the list's identity color, with titles revealed on expand. Matches
	// how shared lists always looked (SharedListSection's own non-inline
	// mode, unchanged) below the queue before #273 moved them here. Personal
	// lists render via QueueGridView/QueueListView, the same components /app
	// uses, keyed by viewMode like everything else on this page — items are
	// already true WatchlistItem[] here, so unlike SharedListSection (whose
	// CollectionItems need their own identity scheme) these drop in directly.
	// Multiple lists can be expanded at once, same as shared lists always
	// allowed (each SharedListSection/QueueGridView/QueueListView instance
	// owns its own expanded state) — no single "one list at a time" restriction.
	let expandedCollections = new SvelteSet<string>();
	let listItemBusy = new SvelteSet<number>();
	let reorderError = $state('');
	let budgetHours = $state(DEFAULT_BUDGET_HOURS);
	let detailItem = $state<WatchlistItem | null>(null);
	// The list the open detail panel was opened from — what its ✕ acts on
	// (#330). Null when nothing is open.
	let detailListTag = $state<string | null>(null);
	// Arms the "delete from my queue entirely" action in the panel footer —
	// that's the destructive one, so it takes a second tap.
	let deleteFromQueueArmed = $state(false);
	// Separate from detailItem — see app/+page.svelte's identical state for why.
	let chooseListItem = $state<WatchlistItem | null>(null);
	// Set when the dialog was opened from a shared list for a title that isn't in
	// your queue (#332): `chooseListItem` is then a stand-in (negative id), and
	// your queue copy is only made the moment you actually pick a list, so
	// opening and cancelling adds nothing.
	let chooseListSource = $state<CollectionItem | null>(null);

	// ── Select mode inside a personal list (#335) ────────────────────────────
	// One list at a time is in select mode; the selection is that list's titles.
	let selectingList = $state<string | null>(null);
	let selectedIds = new SvelteSet<number>();
	let bulkBusy = $state(false);

	function exitSelect() {
		selectingList = null;
		selectedIds.clear();
	}
	function startSelect(name: string) {
		exitSelect();
		selectingList = name;
	}
	function toggleSelected(item: WatchlistItem) {
		if (selectedIds.has(item.id)) selectedIds.delete(item.id);
		else selectedIds.add(item.id);
	}
	/** Runs a bulk action on the selected titles of one list, then leaves select mode. */
	async function runBulk(
		listItems: WatchlistItem[],
		act: (targets: WatchlistItem[]) => Promise<void>
	) {
		bulkBusy = true;
		try {
			await act(listItems.filter((i) => selectedIds.has(i.id)));
		} finally {
			bulkBusy = false;
		}
		exitSelect();
	}

	const listActionDeps: QueueActionDeps = {
		setItems: (next) => {
			items = next;
		},
		setBusy: (id, isBusy) => {
			if (isBusy) listItemBusy.add(id);
			else listItemBusy.delete(id);
		},
		setError: (message) => {
			reorderError = message;
		}
	};

	// Which personal lists currently have an in-flight reorder write — scoped
	// per list, not one shared flag, since multiple can be expanded at once
	// and one list's reorder shouldn't freeze another's handle (#294-drag).
	let reorderingCollections = new SvelteSet<string>();

	// The filtered+sorted order a given personal list is currently showing —
	// pulled out of the template's own {@const} so the drag-start snapshot
	// below (and the template) share one definition.
	function titleFilterView(): TitleFilterView {
		return {
			showWatched: queueControls.watchedOn,
			caughtUp: queueControls.caughtUp,
			serviceFilter: queueControls.serviceFilter,
			subscribedIds: services.ids
		};
	}

	function visibleFor(tag: string): WatchlistItem[] {
		return visibleInList(items, tag, titleFilterView());
	}

	function currentOrderFor(tag: string): WatchlistItem[] {
		const filtered = visibleFor(tag);
		return queueControls.sortBy === 'rank'
			? sortByRank(filtered, tag, queueControls.sortDir)
			: sortByField(filtered, queueControls.sortBy, queueControls.sortDir);
	}

	// Fires once, right as a drag gesture picks up in ANY expanded personal
	// list, with which list (`tag`) and which item (`id`) it started from.
	// Snapshots every currently-expanded list, not just the one being
	// dragged — they all read 'rank' order from the same writable
	// queue_tags[tag].rank field, so without snapshotting them too they'd
	// jump exactly like the dragged one would the moment sortBy flips. Then
	// populates the drop-zone action bar with actions scoped to this list
	// and bound to this specific item. "Add to list" opens the focused
	// Choose List dialog — see app/+page.svelte's identical tile for why
	// this isn't one tile per list, or the full detail panel.
	function handleListDragStart(tag: string, id: number) {
		if (queueControls.sortBy !== 'rank') {
			for (const t of expandedCollections) {
				snapshotTagRankLocally(items, currentOrderFor(t), t, listActionDeps);
			}
			setSortBy('rank');
		}
		const item = items.find((i) => i.id === id);
		if (!item) return;
		const currentOrder = currentOrderFor(tag);

		const actions: DragAction[] = [
			{
				label: 'Move to top',
				icon: '⬆️',
				run: () => moveCollectionItemToEdge(item, currentOrder, tag, 'top', listActionDeps)
			},
			{
				label: 'Move to bottom',
				icon: '⬇️',
				run: () => moveCollectionItemToEdge(item, currentOrder, tag, 'bottom', listActionDeps)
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

	// Backs DetailPanel's onAssignShared (#287) — errors surface through the
	// same reorderError banner listActionDeps already uses, since it renders
	// inline in whichever list card is expanded, i.e. exactly the card whose
	// item's panel would be open.
	const collectionActionDeps: CollectionActionDeps = {
		setBusy: () => {},
		setError: (message) => {
			reorderError = message;
		}
	};

	// Collapsing clears any armed destructive/edit state targeting this list
	// (#273 follow-up) — those controls only live in the now-expanded-only
	// footer, so leaving one armed behind a collapse would sit one click from
	// firing with none of the context of having just clicked it.
	function toggleExpanded(name: string) {
		if (expandedCollections.has(name)) {
			expandedCollections.delete(name);
			if (selectingList === name) exitSelect();
			if (deleteArmed === name) deleteArmed = null;
			if (promoteArmed === name) promoteArmed = null;
			if (readOnlyLinkFor === name) readOnlyLinkFor = null;
			if (renamingCollection === name) {
				renamingCollection = null;
				renameInput = '';
			}
		} else {
			expandedCollections.add(name);
		}
	}

	async function toggle(item: WatchlistItem) {
		await toggleWatched(item, listActionDeps);
	}
	// ✕ inside a list means "take it off THIS list" (#330) — the title stays in
	// the queue and in every other list. Deleting it from the queue entirely is
	// a separate, explicitly worded action in the detail panel.
	async function removeFromList(item: WatchlistItem, tag: string) {
		await removeItemFromCollection(item, tag, listActionDeps);
	}
	async function deleteFromQueue(item: WatchlistItem) {
		await removeQueueItem(item, listActionDeps);
	}
	function openDetail(item: WatchlistItem, tag: string) {
		detailItem = item;
		detailListTag = tag;
		deleteFromQueueArmed = false;
	}
	function closeDetail() {
		detailItem = null;
		detailListTag = null;
		deleteFromQueueArmed = false;
	}
	async function toggleSeason(item: WatchlistItem, seasonNum: number) {
		await toggleSeasonProgress(item, seasonNum, listActionDeps);
	}

	// List chips on the cards (#333): the lists a title is also in, personal
	// (filled) and shared (outlined), same as the queue's. The list being viewed
	// is left out — a chip for "this list" inside it is just noise.
	let personalByKey = $derived(new Map(items.map((i) => [itemKey(i), i])));

	function chipsForPersonalList(tag: string, listItems: WatchlistItem[]): Map<number, ItemChips> {
		return new Map(
			listItems.map((item) => [
				item.id,
				buildItemChips(item, sharedMembership.get(itemKey(item)) ?? [], queueColors, {
					personal: tag
				})
			])
		);
	}

	function chipsForSharedItem(coll: SharedCollection, item: CollectionItem): ItemChips {
		return buildItemChips(
			personalByKey.get(itemKey(item)) ?? null,
			sharedMembership.get(itemKey(item)) ?? [],
			queueColors,
			{ sharedId: coll.id }
		);
	}

	// What the shared lists' detail panels and drag bars need to offer the same
	// list controls the queue has (#332).
	const sharedListContext: SharedListContext = {
		get queueColors() {
			return queueColors;
		},
		get sharedCollections() {
			return sharedCollections;
		},
		get sharedListColors() {
			return sharedListColors;
		},
		membershipOf: (item) => {
			const key = itemKey(item);
			const row = personalByKey.get(key);
			return {
				personal: row ? activeQueueTags(row) : [],
				sharedIds: (sharedMembership.get(key) ?? []).map((c) => c.id)
			};
		},
		chooseLists: (item) => {
			const row = personalByKey.get(itemKey(item));
			if (row) {
				chooseListSource = null;
				chooseListItem = row;
				return;
			}
			// Not in your queue: a stand-in carrying the list's watched state and
			// seasons (#342), so assigning it to another shared list seeds that
			// list's entry from them.
			chooseListSource = item;
			const watched = effectiveSharedWatch(item);
			chooseListItem = {
				...item,
				id: -1,
				watched_at: watched?.watched ? watched.at : null,
				watched_seasons: sharedSeasonList(item),
				in_library_at: account.id ? (item.in_library?.[account.id] ?? null) : null,
				queue_tags: undefined
			};
		}
	};

	// The queue copy a dialog change needs: the real row, or — for a stand-in — a
	// new one made from the shared title (carrying your own marks), once.
	async function queueRowFor(cli: WatchlistItem): Promise<WatchlistItem | null> {
		if (cli.id >= 0) return cli;
		const source = chooseListSource;
		if (!source) return null;
		await addCollectionItemToQueue(source, listActionDeps);
		chooseListSource = null;
		return items.find((i) => itemKey(i) === itemKey(source)) ?? null;
	}

	// ── Read-only link ───────────────────────────────────────────────────────
	// The account-free counterpart to Share/promote: a disposable, one-way
	// snapshot link — no sign-in for the creator or the recipient, nothing to
	// keep in sync.
	let readOnlyLinkFor = $state<string | null>(null);
	let readOnlyLinkCreating = $state(false);
	let readOnlyLinkUrl = $state('');
	let readOnlyLinkCopied = $state(false);
	let readOnlyLinkError = $state('');
	let readOnlyLinkQr = $state('');
	let showReadOnlyLinkQr = $state(false);

	async function createReadOnlyLink(name: string) {
		readOnlyLinkFor = name;
		readOnlyLinkUrl = '';
		readOnlyLinkCopied = false;
		readOnlyLinkError = '';
		readOnlyLinkQr = '';
		showReadOnlyLinkQr = false;
		const tagged = items.filter((i) => hasActiveTag(i, name));
		await createShareLink(tagged, new Set([name]), [name], {
			setShareCreating: (v) => (readOnlyLinkCreating = v),
			setShareUrl: (v) => (readOnlyLinkUrl = v),
			setShareError: (v) => (readOnlyLinkError = v)
		});
	}

	async function copyReadOnlyLink() {
		if (!readOnlyLinkUrl) return;
		if (!(await copyText(readOnlyLinkUrl))) return;
		readOnlyLinkCopied = true;
		setTimeout(() => (readOnlyLinkCopied = false), 2000);
	}

	// Same on-demand generation as the invite QR above — most people just copy
	// the link, so the encoder only loads for the ones who ask for a code.
	async function toggleReadOnlyLinkQr() {
		showReadOnlyLinkQr = !showReadOnlyLinkQr;
		if (showReadOnlyLinkQr && !readOnlyLinkQr && readOnlyLinkUrl) {
			const { toQrSvg } = await import('$lib/qrcode');
			readOnlyLinkQr = await toQrSvg(readOnlyLinkUrl);
		}
	}

	// ── Whole-queue read-only link ───────────────────────────────────────────
	// Same mechanism as the per-list read-only link, just unscoped — sharing
	// requiring a list first was real friction for the most natural first
	// share ("check out my queue") for anyone who hasn't organized into lists
	// yet. Deliberately no filter UI (status/type/provider) like the old
	// standalone /share page had — one unfiltered snapshot of everything is a
	// much smaller surface than that page was, which is the point.
	let showWholeQueueLink = $state(false);
	let wholeQueueLinkCreating = $state(false);
	let wholeQueueLinkUrl = $state('');
	let wholeQueueLinkCopied = $state(false);
	let wholeQueueLinkError = $state('');
	let wholeQueueLinkQr = $state('');
	let showWholeQueueLinkQr = $state(false);

	async function createWholeQueueLink() {
		showWholeQueueLink = true;
		wholeQueueLinkUrl = '';
		wholeQueueLinkCopied = false;
		wholeQueueLinkError = '';
		wholeQueueLinkQr = '';
		showWholeQueueLinkQr = false;
		// Empty selectedQueueNames means activeQueues.length is never 1 inside
		// createShareLink, so it falls back to the account's own queue name
		// (Settings → Export) rather than picking one list's name arbitrarily.
		await createShareLink(items, new Set(), [], {
			setShareCreating: (v) => (wholeQueueLinkCreating = v),
			setShareUrl: (v) => (wholeQueueLinkUrl = v),
			setShareError: (v) => (wholeQueueLinkError = v)
		});
	}

	async function copyWholeQueueLink() {
		if (!wholeQueueLinkUrl) return;
		if (!(await copyText(wholeQueueLinkUrl))) return;
		wholeQueueLinkCopied = true;
		setTimeout(() => (wholeQueueLinkCopied = false), 2000);
	}

	async function toggleWholeQueueLinkQr() {
		showWholeQueueLinkQr = !showWholeQueueLinkQr;
		if (showWholeQueueLinkQr && !wholeQueueLinkQr && wholeQueueLinkUrl) {
			const { toQrSvg } = await import('$lib/qrcode');
			wholeQueueLinkQr = await toQrSvg(wholeQueueLinkUrl);
		}
	}

	function updateCollectionColor(tag: string, color: string) {
		setQueueColor(tag, color);
		queueColors = { ...queueColors, [tag]: color };
	}

	// Lists aren't a stored entity of their own — a name only "exists" via
	// items tagged with it, or (for one created here with nothing tagged yet)
	// via a color-palette entry. Assigning a palette color is therefore enough
	// to create an empty list; see listCollections's extraNames.
	function createCollection() {
		const name = newCollectionInput.trim();
		if (!name || collections.includes(name)) {
			newCollectionInput = '';
			return;
		}
		updateCollectionColor(name, queueColors[name] ?? '#888888');
		collections = listCollections(items, Object.keys(queueColors));
		newCollectionInput = '';
	}

	async function renameCollection(oldName: string, newName: string) {
		if (!newName.trim() || newName === oldName) {
			renamingCollection = null;
			renameInput = '';
			return;
		}

		manageBusy = true;
		try {
			// NOTE: Rename is a bulk write, and with last-write-wins sync (#101), this can race with
			// per-item edits on another device. If a rename on device A races with an edit on device B
			// for the same item, the result is unpredictable — the rename may land on some items but not
			// others. This is acceptable for v1 given how rare it is; long-term fix is to version the
			// list itself rather than denormalizing the name.
			//
			// Persist via a targeted cursor update, not getAll()+replaceAll() — replaceAll clears the
			// whole store, and getAll() (rightly) excludes soft-deleted tombstones, so replaceAll(items)
			// would silently drop them from the store instead of leaving them for GC.
			await renameCollectionTag(oldName, newName);
			// Re-fetch rather than hand-mutating `items` in place — renaming a
			// tag a row already independently also carries under `newName`
			// leaves that row's `newName` entry untouched (see
			// renameCollectionTag's own comment), so assuming every matching
			// item's rendered tag changed the same way could show the UI a
			// state the DB doesn't actually have.
			items = await getAll();
			renameCollectionColor(oldName, newName);
			queueColors = getQueueColors();
			collections = listCollections(items, Object.keys(queueColors));
			renamingCollection = null;
			renameInput = '';
		} finally {
			manageBusy = false;
		}
	}

	async function deleteCollection(name: string) {
		if (!deleteArmed) {
			deleteArmed = name;
			return;
		}

		manageBusy = true;
		try {
			// Items are never deleted, only uncategorized. Targeted cursor update — see the
			// comment in renameCollection for why this isn't getAll()+replaceAll(), and for
			// why this re-fetches rather than hand-mutating `items`.
			await clearCollectionTag(name);
			items = await getAll();
			deleteCollectionColor(name);
			queueColors = getQueueColors();
			collections = listCollections(items, Object.keys(queueColors));
			deleteArmed = null;
		} finally {
			manageBusy = false;
		}
	}

	onMount(() => {
		budgetHours = readNumber('sq:budget', DEFAULT_BUDGET_HOURS);
		// sortBy/sortDir/viewMode are shared with /app (#273) — hydrate here too
		// so landing on /lists first (without ever visiting /app this session)
		// still picks up the saved preference rather than resetting to defaults.
		queueControls.sortBy = loadPref<SortKey>('sq:sort', 'added');
		queueControls.sortDir = loadPref<'asc' | 'desc'>(
			'sq:sortDir',
			SORT_DEFAULT_DIR[queueControls.sortBy]
		);
		queueControls.viewMode = loadPref<ViewKey>('sq:view', 'grid');
		queueControls.ready = true;

		(async () => {
			queueColors = getQueueColors();
			syncEnabled = await isSyncEnabled();
			if (syncEnabled) await loadSharedCollections().then(loadSharedMembership);
		})();

		(async () => {
			items = await getAll();
			collections = listCollections(items, Object.keys(queueColors));
			loaded = true;
			await revealRequestedList();
		})();

		ensureSubscribedLoaded();

		window.addEventListener(WATCHED_MIRRORED_EVENT, reloadPersonalItems);

		return () => {
			window.removeEventListener(WATCHED_MIRRORED_EVENT, reloadPersonalItems);
			queueControls.ready = false;
			queueControls.hasItems = false;
		};
	});

	// Persists sortBy/sortDir/viewMode changes made via the dock while this
	// page is mounted — mirrors app/+page.svelte's identical effect, needed
	// here too since only whichever page is currently mounted is listening
	// for these changes (#273).
	$effect(() => {
		try {
			localStorage.setItem('sq:sort', queueControls.sortBy);
			localStorage.setItem('sq:sortDir', queueControls.sortDir);
			localStorage.setItem('sq:view', queueControls.viewMode);
		} catch {
			// Best-effort localStorage write; app works fine without persisted preferences
		}
	});

	// Lets the nav know whether the dock has anything to show — reactive
	// (not a one-time onMount snapshot) since promoting/removing a shared
	// list changes this after mount, same reasoning as /app's own effect.
	$effect(() => {
		queueControls.hasItems = items.length > 0 || sharedCollections.length > 0;
	});

	// Timeline view has no meaning here (#273) — coerce away from it rather
	// than rendering nothing, same as the dock hiding the Timeline button.
	$effect(() => {
		if (queueControls.viewMode === 'lanes') queueControls.viewMode = 'grid';
	});
</script>

<svelte:head><title>Queuest — Lists</title></svelte:head>

{#snippet seasonPicker(item: WatchlistItem)}
	<SeasonChips {item} onToggle={(n) => toggleSeason(item, n)} />
{/snippet}

<h1 class="sr-only">Lists</h1>

<div class="space-y-6 xs:space-y-10">
	<!-- Lists -->
	<section class="space-y-3">
		<h2 class="section-heading">Lists</h2>
		<p class="body-text">
			Organize your queue into lists, then assign items to them from the detail panel. Accepting a
			read-only link automatically creates one.
		</p>
		<ShareHint show={syncEnabled} />
		<form
			class="flex max-w-md gap-2"
			onsubmit={(e) => {
				e.preventDefault();
				createCollection();
			}}
		>
			<input
				type="text"
				maxlength="40"
				placeholder="New list…"
				bind:value={newCollectionInput}
				class="flex-1 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm text-gray-900 focus:outline-none focus:ring-1 focus:ring-orange-500 dark:border-gray-700 dark:bg-gray-900 dark:text-white"
			/>
			<Button type="submit" disabled={!newCollectionInput.trim()} class="px-3 py-1.5 text-sm">
				Create
			</Button>
		</form>
		{#if collections.length === 0}
			<p class="text-sm text-gray-400 dark:text-gray-600">No lists yet.</p>
			<ListHint show={loaded && items.length >= 5 && collections.length === 0} />
		{:else}
			<div class="space-y-2">
				{#each collections as collection (collection)}
					{@const color = queueColors[collection] ?? '#888888'}
					{@const stats = listStats[collection] ?? {
						count: 0,
						runtime: 0,
						total: 0,
						hidden: NONE_HIDDEN
					}}
					{@const count = stats.count}
					{@const isRenaming = renamingCollection === collection}
					{@const isDeleting = deleteArmed === collection}
					{@const isPromoting = promoteArmed === collection}
					{@const isReadOnlyLink = readOnlyLinkFor === collection}
					{@const isExpanded = expandedCollections.has(collection)}
					<!-- One bordered card per list (#273 follow-up) — border-color is
					     the list's own identity color. Header (name/count/chevron, or
					     the rename input in its place) is always visible; titles and
					     management actions reveal on expand instead of sitting pinned
					     above a separate accordion box. -->
					<div
						class="scroll-mt-16 rounded-tl-xl border-t-2 border-l-2"
						style="border-color: {color}"
						data-list-card={collection}
					>
						<div class="flex items-center gap-2.5 px-3 py-2.5 {isRenaming ? 'max-w-md' : ''}">
							{#if isRenaming}
								<!-- svelte-ignore a11y_autofocus -->
								<input
									type="text"
									aria-label="New list name"
									maxlength="40"
									value={renameInput}
									oninput={(e) => (renameInput = e.currentTarget.value)}
									onkeydown={(e) => {
										if (e.key === 'Enter') renameCollection(collection, renameInput);
										if (e.key === 'Escape') renamingCollection = null;
									}}
									autofocus
									class="min-w-0 flex-1 rounded px-1 py-0.5 text-sm bg-white border border-gray-300 dark:bg-gray-900 dark:border-gray-600 dark:text-white focus:outline-none focus:ring-1 focus:ring-orange-500"
								/>
								<button
									disabled={manageBusy}
									onclick={() => renameCollection(collection, renameInput)}
									class="shrink-0 text-xs px-2 py-1 rounded text-orange-500 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-50"
								>
									Save
								</button>
								<button
									disabled={manageBusy}
									onclick={() => {
										renamingCollection = null;
										renameInput = '';
									}}
									class="shrink-0 text-xs px-2 py-1 rounded text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-50"
								>
									Cancel
								</button>
							{:else}
								<button
									onclick={() => toggleExpanded(collection)}
									class="flex flex-1 min-w-0 items-center gap-2 text-left"
									aria-expanded={isExpanded}
									aria-label="Toggle {collection}"
								>
									<span
										class="shrink-0 text-gray-400 transition-transform dark:text-gray-500 {isExpanded
											? 'rotate-90'
											: ''}">▸</span
									>
									<span
										class="min-w-0 flex-1 truncate text-sm font-medium text-gray-800 dark:text-gray-200"
									>
										{collection}
									</span>
									<span class="shrink-0 text-xs text-gray-400 dark:text-gray-500">
										{count} title{count === 1 ? '' : 's'}{count > 0
											? ` · ~${hms(stats.runtime)}`
											: ''}{hiddenTotal(stats.hidden) > 0
											? ` · ${hiddenTotal(stats.hidden)} hidden`
											: ''}
									</span>
								</button>
								<a
									href={resolve(addHrefForList(collection))}
									class="shrink-0 text-xs px-2 py-1 rounded text-orange-600 hover:bg-orange-50 dark:text-orange-400 dark:hover:bg-orange-900/20"
									aria-label="Add items to {collection}"
								>
									+ Add
								</a>
							{/if}
						</div>

						{#if isExpanded}
							{@const sortedItems = currentOrderFor(collection)}
							<div class="border-t border-gray-100 py-3 pl-3 dark:border-gray-800/60">
								{#if hiddenTotal(stats.hidden) > 0}
									<p class="mb-2 text-xs text-gray-500 dark:text-gray-400">
										<HiddenTitlesNote counts={stats.hidden} />
									</p>
								{/if}
								{#if sortedItems.length > 0}
									<div class="mb-2 flex justify-end">
										<button
											onclick={() =>
												selectingList === collection ? exitSelect() : startSelect(collection)}
											class="text-xs font-medium {selectingList === collection
												? 'text-orange-500'
												: 'text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200'}"
										>
											{selectingList === collection ? 'Cancel' : 'Select'}
										</button>
									</div>
								{/if}
								{#if selectingList === collection}
									<ListSelectBar
										count={selectedIds.size}
										busy={bulkBusy}
										assign={{
											personal: collections.filter((n) => n !== collection),
											shared: sharedCollections,
											queueColors,
											sharedColors: sharedListColors,
											onAssign: (tags, sharedIds) =>
												runBulk(sortedItems, async (targets) => {
													for (const tag of tags)
														await bulkAddToCollection(targets, tag, listActionDeps);
													for (const id of sharedIds) {
														const coll = sharedCollections.find((c) => c.id === id);
														if (coll)
															await addItemsToSharedCollection(coll, targets, collectionActionDeps);
													}
													if (sharedIds.length > 0) await loadSharedMembership();
												})
										}}
										actions={[
											{
												label: 'Mark watched',
												run: () =>
													runBulk(sortedItems, (t) => bulkSetWatched(t, true, listActionDeps))
											},
											{
												label: 'Mark unwatched',
												run: () =>
													runBulk(sortedItems, (t) => bulkSetWatched(t, false, listActionDeps))
											},
											{
												label: 'Remove from list',
												danger: true,
												run: () =>
													runBulk(sortedItems, (t) =>
														bulkRemoveFromCollection(t, collection, listActionDeps)
													)
											}
										]}
									/>
								{/if}
								{#if sortedItems.length === 0}
									<p class="text-xs text-gray-400 dark:text-gray-600">
										{stats.total === 0 ? 'Nothing here yet.' : 'Nothing matches these filters.'}
									</p>
								{:else if queueControls.viewMode === 'list'}
									<QueueListView
										items={sortedItems}
										{budgetHours}
										busy={listItemBusy}
										dragBusy={reorderingCollections.has(collection)}
										chipsByItemId={chipsForPersonalList(collection, sortedItems)}
										selectMode={selectingList === collection}
										selected={selectedIds}
										onToggleSelect={toggleSelected}
										onToggle={toggle}
										onRemove={(item) => removeFromList(item, collection)}
										removeLabel="Remove from {collection}"
										onOpenDetail={(item) => openDetail(item, collection)}
										onReorder={async (newOrder) => {
											reorderingCollections.add(collection);
											try {
												await reorderCollectionItems(newOrder, collection, listActionDeps);
											} finally {
												reorderingCollections.delete(collection);
											}
										}}
										onDragStart={(id) => handleListDragStart(collection, id)}
										{seasonPicker}
									/>
								{:else}
									<!-- 'grid' is the fallback branch, not 'lanes' coerced into looking
									     like grid: this page's own effect already coerces viewMode away
									     from 'lanes' on mount, so a third branch here would be dead code. -->
									<QueueGridView
										items={sortedItems}
										{budgetHours}
										busy={listItemBusy}
										dragBusy={reorderingCollections.has(collection)}
										compact
										chipsByItemId={chipsForPersonalList(collection, sortedItems)}
										selectMode={selectingList === collection}
										selected={selectedIds}
										onToggleSelect={toggleSelected}
										onToggle={toggle}
										onRemove={(item) => removeFromList(item, collection)}
										removeLabel="Remove from {collection}"
										onOpenDetail={(item) => openDetail(item, collection)}
										onReorder={async (newOrder) => {
											reorderingCollections.add(collection);
											try {
												await reorderCollectionItems(newOrder, collection, listActionDeps);
											} finally {
												reorderingCollections.delete(collection);
											}
										}}
										onDragStart={(id) => handleListDragStart(collection, id)}
										{seasonPicker}
									/>
								{/if}
								{#if reorderError}
									<p class="mt-1.5 text-red-600 dark:text-red-400">{reorderError}</p>
								{/if}
							</div>

							<div
								class="border-t border-gray-100 px-3 py-2 dark:border-gray-800/60 flex flex-wrap items-center gap-1"
							>
								{#if isDeleting}
									<div class="text-xs text-gray-600 dark:text-gray-400 mr-2">
										Delete list? Items stay.
									</div>
									<button
										disabled={manageBusy}
										onclick={() => deleteCollection(collection)}
										class="text-xs px-2 py-1 rounded text-red-500 hover:bg-red-100 dark:hover:bg-red-900/20 disabled:opacity-50"
									>
										Confirm
									</button>
									<button
										disabled={manageBusy}
										onclick={() => (deleteArmed = null)}
										class="text-xs px-2 py-1 rounded text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-50"
									>
										Cancel
									</button>
								{:else}
									<label class="relative shrink-0 cursor-pointer" title="Change color">
										<span
											class="block h-4 w-4 rounded-full border border-gray-300 shadow-sm dark:border-gray-600"
											style="background:{color};"
										></span>
										<input
											type="color"
											aria-label="List color"
											value={color}
											oninput={(e) =>
												updateCollectionColor(
													collection,
													(e.currentTarget as HTMLInputElement).value
												)}
											class="absolute inset-0 h-full w-full cursor-pointer opacity-0"
										/>
									</label>
									{#if syncEnabled}
										<button
											disabled={manageBusy || promoting}
											onclick={() => {
												promoteArmed = collection;
												promoteError = '';
											}}
											class="text-xs px-2 py-1 rounded text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-50"
											title="Share this list with other people — everyone gets an account and stays in sync"
										>
											Share
										</button>
									{/if}
									<button
										disabled={manageBusy || readOnlyLinkCreating || count === 0}
										onclick={() => createReadOnlyLink(collection)}
										class="text-xs px-2 py-1 rounded text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-50"
										title={count === 0
											? 'Add a title to this list first'
											: "Get a link anyone can open to view this list — no account needed, and it won't update after they open it"}
									>
										Read-only link
									</button>
									<button
										disabled={manageBusy}
										onclick={() => {
											renamingCollection = collection;
											renameInput = collection;
										}}
										class="text-xs px-2 py-1 rounded text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-50"
										title="Rename list"
									>
										Rename
									</button>
									<button
										disabled={manageBusy}
										onclick={() => deleteCollection(collection)}
										class="text-xs px-2 py-1 rounded text-gray-500 hover:bg-red-100 dark:hover:bg-red-900/20 disabled:opacity-50"
										title="Delete list"
									>
										Delete
									</button>
								{/if}
							</div>

							{#if isPromoting}
								<div
									class="border-t border-orange-200 bg-orange-50 px-3 py-2.5 text-xs dark:border-orange-900/40 dark:bg-orange-950/30"
								>
									<p class="font-medium text-gray-900 dark:text-gray-100">
										Share “{collection}” with other people?
									</p>
									<p class="mt-1 text-gray-700 dark:text-gray-300">
										Its {stats.total} title{stats.total === 1 ? '' : 's'} also join a new shared list
										— they stay in “{collection}” here too. The shared copy lives online, reachable
										only through this account —
										<span class="font-medium"
											>if you lose both your passphrase and your recovery code, that copy is gone
											for good.</span
										>
									</p>
									{#if promoteError}
										<p class="mt-1.5 text-red-600 dark:text-red-400">{promoteError}</p>
									{/if}
									<div class="mt-2 flex items-center gap-1">
										<button
											disabled={promoting}
											onclick={() => doPromoteCollection(collection)}
											class="rounded px-2 py-1 text-xs font-medium text-orange-600 hover:bg-orange-100 disabled:opacity-50 dark:text-orange-400 dark:hover:bg-orange-900/30"
										>
											{promoting ? 'Sharing…' : 'Share it'}
										</button>
										<button
											disabled={promoting}
											onclick={() => (promoteArmed = null)}
											class="rounded px-2 py-1 text-xs text-gray-500 hover:bg-gray-100 disabled:opacity-50 dark:hover:bg-gray-700"
										>
											Cancel
										</button>
									</div>
								</div>
							{/if}
							{#if isReadOnlyLink}
								<div class="border-t border-gray-100 px-3 py-2.5 text-xs dark:border-gray-800/60">
									<p class="text-gray-700 dark:text-gray-300">
										Anyone with this link can view “{collection}” — no account needed. It's a
										snapshot: their view won't update when you change the list, and the link stops
										working after 30 days. For an ongoing, two-way list instead, use
										<span class="font-medium">Share</span> above.
									</p>
									{#if readOnlyLinkCreating}
										<p class="mt-1.5 text-gray-500 dark:text-gray-400">Creating link…</p>
									{:else if readOnlyLinkUrl}
										<div class="mt-2 flex max-w-md gap-1">
											<input
												type="text"
												readonly
												value={readOnlyLinkUrl}
												class="flex-1 rounded px-2 py-1 bg-white border border-gray-300 text-gray-900 dark:bg-gray-900 dark:border-gray-600 dark:text-white"
											/>
											<button
												onclick={copyReadOnlyLink}
												class="px-2 py-1 rounded text-orange-600 hover:bg-orange-50 dark:text-orange-400 dark:hover:bg-orange-900/20"
											>
												{readOnlyLinkCopied ? '✓' : 'Copy'}
											</button>
											<button
												onclick={toggleReadOnlyLinkQr}
												class="px-2 py-1 rounded text-gray-600 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-700"
											>
												{showReadOnlyLinkQr ? 'Hide QR' : 'QR code'}
											</button>
										</div>
										{#if showReadOnlyLinkQr}
											<div class="mt-2 flex justify-center rounded bg-white p-2">
												{#if readOnlyLinkQr}
													<!-- eslint-disable-next-line svelte/no-at-html-tags -->
													{@html readOnlyLinkQr}
												{:else}
													<p class="py-8 text-gray-500">Generating…</p>
												{/if}
											</div>
										{/if}
									{/if}
									{#if readOnlyLinkError}
										<p class="mt-1.5 text-red-600 dark:text-red-400">{readOnlyLinkError}</p>
									{/if}
									<button
										onclick={() => (readOnlyLinkFor = null)}
										class="mt-2 text-gray-500 hover:text-gray-700 dark:hover:text-gray-300"
									>
										Close
									</button>
								</div>
							{/if}
						{/if}
					</div>
				{/each}
			</div>
		{/if}

		<button
			onclick={createWholeQueueLink}
			disabled={items.length === 0 || wholeQueueLinkCreating}
			class="mt-1 w-full rounded-lg border border-dashed border-gray-300 px-3 py-2.5 text-left text-xs text-gray-500 hover:border-gray-400 hover:text-gray-700 disabled:opacity-50 dark:border-gray-700 dark:text-gray-400 dark:hover:border-gray-600 dark:hover:text-gray-300"
		>
			Or share your whole queue as a read-only link
		</button>
		{#if showWholeQueueLink}
			<div
				class="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2.5 text-xs dark:border-gray-700 dark:bg-gray-800/60"
			>
				<p class="text-gray-700 dark:text-gray-300">
					Anyone with this link can view your whole queue — no account needed. It's a snapshot:
					their view won't update when you change your queue, and the link stops working after 30
					days.
				</p>
				{#if wholeQueueLinkCreating}
					<p class="mt-1.5 text-gray-500 dark:text-gray-400">Creating link…</p>
				{:else if wholeQueueLinkUrl}
					<div class="mt-2 flex max-w-md gap-1">
						<input
							type="text"
							readonly
							value={wholeQueueLinkUrl}
							class="flex-1 rounded px-2 py-1 bg-white border border-gray-300 text-gray-900 dark:bg-gray-900 dark:border-gray-600 dark:text-white"
						/>
						<button
							onclick={copyWholeQueueLink}
							class="px-2 py-1 rounded text-orange-600 hover:bg-orange-50 dark:text-orange-400 dark:hover:bg-orange-900/20"
						>
							{wholeQueueLinkCopied ? '✓' : 'Copy'}
						</button>
						<button
							onclick={toggleWholeQueueLinkQr}
							class="px-2 py-1 rounded text-gray-600 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-700"
						>
							{showWholeQueueLinkQr ? 'Hide QR' : 'QR code'}
						</button>
					</div>
					{#if showWholeQueueLinkQr}
						<div class="mt-2 flex justify-center rounded bg-white p-2">
							{#if wholeQueueLinkQr}
								<!-- eslint-disable-next-line svelte/no-at-html-tags -->
								{@html wholeQueueLinkQr}
							{:else}
								<p class="py-8 text-gray-500">Generating…</p>
							{/if}
						</div>
					{/if}
				{/if}
				{#if wholeQueueLinkError}
					<p class="mt-1.5 text-red-600 dark:text-red-400">{wholeQueueLinkError}</p>
				{/if}
				<button
					onclick={() => (showWholeQueueLink = false)}
					class="mt-2 text-gray-500 hover:text-gray-700 dark:hover:text-gray-300"
				>
					Close
				</button>
			</div>
		{/if}
	</section>

	<div class="divider"></div>

	<!-- Shared Lists -->
	{#if syncEnabled}
		<section class="space-y-3">
			<h2 class="section-heading">Shared Lists</h2>
			<p class="body-text">
				Lists you're watching through with other people. To start one, use
				<span class="font-medium">Share</span> on a list above.
			</p>

			{#each demotedNotices as notice, i (notice.name + notice.reason + i)}
				<div
					class="flex items-start justify-between gap-2 rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-600 dark:bg-gray-900 dark:text-gray-400"
				>
					<p>
						{#if notice.reason === 'deleted'}
							“{notice.name}” was deleted by its owner. Its titles are now in your own list of the
							same name, above.
						{:else}
							You left “{notice.name}”. Its titles are now in your own list of the same name, above.
						{/if}
					</p>
					<button
						type="button"
						aria-label="Dismiss"
						onclick={() => (demotedNotices = demotedNotices.filter((_, j) => j !== i))}
						class="shrink-0 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200">×</button
					>
				</div>
			{/each}

			{#if sharedLoadError}
				<div
					role="alert"
					class="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300"
				>
					{#if sharedLoadError === 'Sign in required'}
						Your sign-in expired, so your shared lists can't be loaded.
						<a href={resolve('/settings#sync')} class="font-medium underline">Sign in again</a>
					{:else}
						Couldn't load your shared lists: {sharedLoadError}
						<button
							type="button"
							onclick={() => loadSharedCollections()}
							class="ml-1 font-medium underline">Try again</button
						>
					{/if}
				</div>
			{/if}

			{#if sharedCollections.length === 0 && !sharedLoadError}
				<p class="text-sm text-gray-400 dark:text-gray-600">No shared lists yet.</p>
			{:else if sharedCollections.length > 0}
				<div class="space-y-2">
					{#each sharedCollections as coll (coll.id)}
						{@const isRenamingShared = renamingSharedId === coll.id}
						<SharedListSection
							collection={coll}
							chipsFor={(item) => chipsForSharedItem(coll, item)}
							listContext={sharedListContext}
							color={sharedListColors[coll.id] ?? '#9ca3af'}
							{budgetHours}
							isRenaming={isRenamingShared}
							newCount={newActivityCounts[coll.id]}
							addPath={addHrefForSharedList(coll.id)}
							initiallyOpen={revealShared === coll.id}
						>
							{#snippet nameSlot()}
								<!-- svelte-ignore a11y_autofocus -->
								<input
									type="text"
									aria-label="New list name"
									maxlength="100"
									value={sharedRenameInput}
									oninput={(e) => (sharedRenameInput = e.currentTarget.value)}
									onkeydown={(e) => {
										if (e.key === 'Enter') saveSharedRename(coll);
										if (e.key === 'Escape') renamingSharedId = null;
									}}
									autofocus
									class="min-w-0 flex-1 rounded px-1 py-0.5 text-sm bg-white border border-gray-300 dark:bg-gray-900 dark:border-gray-600 dark:text-white focus:outline-none focus:ring-1 focus:ring-orange-500"
								/>
								<button
									disabled={sharedRenameBusy}
									onclick={() => saveSharedRename(coll)}
									class="shrink-0 text-xs px-2 py-1 rounded text-orange-500 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-50"
								>
									Save
								</button>
								<button
									disabled={sharedRenameBusy}
									onclick={() => (renamingSharedId = null)}
									class="shrink-0 text-xs px-2 py-1 rounded text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-50"
								>
									Cancel
								</button>
							{/snippet}
							{#snippet footerActions()}
								{#if coll.role === 'owner'}
									<label class="relative shrink-0 cursor-pointer" title="Change color">
										<span
											class="block h-4 w-4 rounded-full border border-gray-300 shadow-sm dark:border-gray-600"
											style="background:{sharedListColors[coll.id] ?? '#888888'};"
										></span>
										<input
											type="color"
											aria-label="List color"
											value={sharedListColors[coll.id] ?? '#888888'}
											oninput={(e) =>
												updateSharedListColor(coll, (e.currentTarget as HTMLInputElement).value)}
											class="absolute inset-0 h-full w-full cursor-pointer opacity-0"
										/>
									</label>
								{:else}
									<span
										class="block h-4 w-4 shrink-0 rounded-full border border-gray-300 shadow-sm dark:border-gray-600"
										style="background:{sharedListColors[coll.id] ?? '#888888'};"
										title="List color — only the owner can change this"
									></span>
								{/if}
								<span class="shrink-0 text-xs text-gray-500 dark:text-gray-400">
									{coll.role === 'owner' ? 'You own this' : 'Member'}
								</span>
								{#if coll.role === 'owner'}
									<button
										onclick={async () => {
											openCollection = coll;
											await generateInviteLink();
										}}
										class="text-xs px-2 py-1 rounded text-orange-600 hover:bg-orange-50 dark:text-orange-400 dark:hover:bg-orange-900/20"
									>
										Invite
									</button>
									<button
										onclick={() => startSharedRename(coll)}
										class="text-xs px-2 py-1 rounded text-gray-600 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-700"
									>
										Rename
									</button>
								{/if}
								<button
									onclick={() => {
										if (openCollection?.id === coll.id) {
											openCollection = null;
										} else {
											openCollection = coll;
											openMembers = [];
											outstandingInvites = [];
											revokingInviteId = null;
											revokeError = '';
											loadOpenMembers();
											loadOutstandingInvites();
										}
									}}
									class="text-xs px-2 py-1 rounded text-gray-600 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-700"
								>
									{openCollection?.id === coll.id ? 'Hide' : 'Info'}
								</button>
								{#if sharedRemoveArmed === coll.id}
									<span class="text-xs text-gray-600 dark:text-gray-400">
										{coll.role === 'owner'
											? 'Delete for everyone? Members keep its titles as their own list.'
											: 'Leave this list? You keep its titles as your own list.'}
									</span>
									<button
										disabled={sharedRemoveBusy}
										onclick={() => removeSharedList(coll)}
										class="text-xs px-2 py-1 rounded text-red-500 hover:bg-red-100 dark:hover:bg-red-900/20 disabled:opacity-50"
									>
										{sharedRemoveBusy ? 'Working…' : 'Confirm'}
									</button>
									<button
										disabled={sharedRemoveBusy}
										onclick={() => {
											sharedRemoveArmed = null;
											sharedRemoveError = '';
										}}
										class="text-xs px-2 py-1 rounded text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-50"
									>
										Cancel
									</button>
								{:else}
									<button
										onclick={() => removeSharedList(coll)}
										class="text-xs px-2 py-1 rounded text-red-500 hover:bg-red-100 dark:hover:bg-red-900/20"
									>
										{coll.role === 'owner' ? 'Delete' : 'Leave'}
									</button>
								{/if}
								{#if sharedRemoveError && sharedRemoveArmed === coll.id}
									<p class="w-full text-xs text-red-600 dark:text-red-400">{sharedRemoveError}</p>
								{/if}
								{#if sharedRenameError && isRenamingShared}
									<p class="w-full text-xs text-red-600 dark:text-red-400">{sharedRenameError}</p>
								{/if}
								{#if openCollection?.id === coll.id}
									<div
										class="w-full mt-1 rounded-lg border border-gray-100 p-2 space-y-2 text-xs text-gray-600 dark:border-gray-800/60 dark:text-gray-400"
									>
										{#if inviteLink && openCollection.id === coll.id}
											<div class="flex gap-1">
												<input
													type="text"
													readonly
													value={inviteLink}
													class="flex-1 rounded px-2 py-1 bg-white border border-gray-300 text-gray-900 dark:bg-gray-900 dark:border-gray-600 dark:text-white"
												/>
												<button
													onclick={copyInviteLink}
													class="px-2 py-1 rounded text-orange-600 hover:bg-orange-50 dark:text-orange-400 dark:hover:bg-orange-900/20"
												>
													{inviteCopied ? '✓' : 'Copy'}
												</button>
												<button
													onclick={toggleInviteQr}
													class="px-2 py-1 rounded text-gray-600 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-700"
												>
													{showInviteQr ? 'Hide QR' : 'QR code'}
												</button>
											</div>
											{#if showInviteQr}
												<div class="flex justify-center rounded bg-white p-2">
													{#if inviteQr}
														<!-- eslint-disable-next-line svelte/no-at-html-tags -->
														{@html inviteQr}
													{:else}
														<p class="py-8 text-gray-500">Generating…</p>
													{/if}
												</div>
											{/if}
										{/if}
										{#if inviteError}
											<p class="text-red-600 dark:text-red-400">{inviteError}</p>
										{/if}
										{#if coll.role === 'owner'}
											{#if loadingInvites}
												<p>Loading invites…</p>
											{:else if outstandingInvites.length > 0}
												<div>
													<p class="font-medium text-gray-500 dark:text-gray-400">
														Pending invites
													</p>
													<ul class="mt-1 space-y-1">
														{#each outstandingInvites as invite (invite.id)}
															<li class="flex items-center justify-between gap-2">
																<span class="truncate">
																	Sent {new Date(invite.createdAt).toLocaleDateString()}, expires {new Date(
																		invite.expiresAt
																	).toLocaleDateString()}
																</span>
																{#if revokingInviteId === invite.id}
																	<span class="shrink-0 flex items-center gap-1">
																		<button
																			onclick={() => doRevokeInvite(invite)}
																			class="text-red-500 hover:underline"
																		>
																			Confirm
																		</button>
																		<button
																			onclick={() => (revokingInviteId = null)}
																			class="text-gray-500 hover:underline"
																		>
																			Cancel
																		</button>
																	</span>
																{:else}
																	<button
																		onclick={() => doRevokeInvite(invite)}
																		class="shrink-0 text-red-500 hover:underline"
																	>
																		Revoke
																	</button>
																{/if}
															</li>
														{/each}
													</ul>
													{#if revokeError}
														<p class="mt-1 text-red-600 dark:text-red-400">{revokeError}</p>
													{/if}
												</div>
											{/if}
										{/if}
										{#if loadingMembers}
											<p>Loading members…</p>
										{:else if removingMember?.collectionId !== coll.id}
											<ul class="space-y-1">
												{#each openMembers as member (member.userId)}
													<li class="flex items-center justify-between gap-2">
														<span class="truncate"
															>{member.email}{member.role === 'owner' ? ' (owner)' : ''}</span
														>
														{#if coll.role === 'owner' && member.role !== 'owner'}
															<button
																onclick={() => {
																	removingMember = { collectionId: coll.id, userId: member.userId };
																	removalError = '';
																}}
																class="shrink-0 text-red-500 hover:underline"
															>
																Remove
															</button>
														{/if}
													</li>
												{/each}
											</ul>
										{/if}
										{#if removingMember?.collectionId === coll.id}
											<div class="bg-red-50 dark:bg-red-900/20 rounded p-2 space-y-1">
												<p>Remove member and rotate key?</p>
												<div class="flex gap-1">
													<button
														onclick={doRemoveMember}
														class="px-2 py-1 rounded text-white text-xs bg-red-600 hover:bg-red-700"
													>
														Confirm
													</button>
													<button
														onclick={() => (removingMember = null)}
														class="px-2 py-1 rounded text-gray-600 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-700"
													>
														Cancel
													</button>
												</div>
												{#if removalError}
													<p class="text-red-600 dark:text-red-400">{removalError}</p>
												{/if}
											</div>
										{/if}
									</div>
								{/if}
							{/snippet}
						</SharedListSection>
					{/each}
				</div>
			{/if}
		</section>
	{:else}
		<p class="text-sm text-gray-500 dark:text-gray-400">
			<a href={resolve('/settings')} class="text-orange-500 hover:underline">Turn on sync</a> to share
			a list with other people and let them collab with you on it.
		</p>
	{/if}
</div>

<!-- ── Detail panel (#273, list-assignment wired #287) ──────────────────────
     Mirrors app/+page.svelte's DetailPanel usage. -->
{#if detailItem}
	{@const di = detailItem}
	<DetailPanel
		item={{ ...di, activeQueueTags: activeQueueTags(di) }}
		{budgetHours}
		showSeasons={true}
		onToggleSeason={(seasonNum) => toggleSeason(di, seasonNum)}
		onClose={closeDetail}
		{queueColors}
		onChooseLists={() => (chooseListItem = di)}
		onSetNote={async (notes) => {
			await setItemNote(di, notes, listActionDeps);
			detailItem = items.find((i) => i.id === di.id) ?? null;
		}}
		onSetInLibrary={async (inLibrary) => {
			await setItemInLibrary(di, inLibrary, listActionDeps);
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
				disabled={listItemBusy.has(item.id)}
				title={watchButtonTitle(item)}
				onclick={async () => {
					await toggle(di);
					detailItem = items.find((i) => i.id === item.id) ?? null;
				}}>{watchButtonLabel(item, 'detail')}</button
			>
			{#if detailListTag}
				{@const tag = detailListTag}
				<button
					class="rounded-lg bg-gray-100 px-4 py-2 text-sm text-gray-500 transition-colors hover:bg-red-100 hover:text-red-600 disabled:opacity-40 dark:bg-gray-800 dark:text-gray-400 dark:hover:bg-red-900/50 dark:hover:text-red-400"
					disabled={listItemBusy.has(item.id)}
					onclick={async () => {
						await removeFromList(di, tag);
						closeDetail();
					}}>✕ Remove from {tag}</button
				>
			{/if}
			<button
				class="rounded-lg bg-gray-100 px-4 py-2 text-sm text-gray-500 transition-colors hover:bg-red-100 hover:text-red-600 disabled:opacity-40 dark:bg-gray-800 dark:text-gray-400 dark:hover:bg-red-900/50 dark:hover:text-red-400"
				disabled={listItemBusy.has(item.id)}
				onclick={async () => {
					if (!deleteFromQueueArmed) {
						deleteFromQueueArmed = true;
						return;
					}
					await deleteFromQueue(di);
					closeDetail();
				}}
				title="Deletes it from your queue and every list it's in"
				>{deleteFromQueueArmed ? 'Confirm: delete from queue' : 'Delete from queue…'}</button
			>
		{/snippet}
	</DetailPanel>
{/if}

<!-- ── Choose List dialog (#294-drag) — see app/+page.svelte's identical
     block for why this is separate from detailItem/DetailPanel above.
     The per-list count/runtime badges (#285) are derived from `items`, so
     tag changes here keep them live without collapsing/reopening the card. -->
{#if chooseListItem}
	{@const cli = chooseListItem}
	<ChooseListDialog
		item={{ ...cli, activeQueueTags: activeQueueTags(cli) }}
		existingCollections={collections}
		{queueColors}
		onAddTag={async (tag) => {
			// A stand-in (a shared title not in your queue) gets its queue copy now.
			const target = await queueRowFor(cli);
			if (!target) return;
			await addItemToCollection(target, tag, listActionDeps);
			const fresh = items.find((i) => i.id === target.id) ?? null;
			chooseListItem = fresh;
			if (detailItem?.id === target.id) detailItem = fresh;
		}}
		onRemoveTag={async (tag) => {
			if (cli.id < 0) return; // nothing in your queue to untag yet
			await removeItemFromCollection(cli, tag, listActionDeps);
			const fresh = items.find((i) => i.id === cli.id) ?? null;
			chooseListItem = fresh;
			if (detailItem?.id === cli.id) detailItem = fresh;
		}}
		onClearTags={async () => {
			if (cli.id < 0) return;
			await clearItemCollections(cli, listActionDeps);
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
		onClose={() => {
			chooseListItem = null;
			chooseListSource = null;
		}}
	/>
{/if}
