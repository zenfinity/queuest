<script lang="ts">
	import { onMount } from 'svelte';
	import type { PageData } from './$types';
	import type { SearchResult, Provider, WatchlistItem } from '$lib/types';
	import type { SearchSuggestion } from '../api/search-suggestions/+server';
	import { SvelteSet, SvelteMap } from 'svelte/reactivity';
	import { TMDB_IMG, formatRuntime } from '$lib/tmdb';
	import { releaseChip, DEFAULT_BUDGET_HOURS, saveBudgetPrefs } from '$lib/progress';
	import { readNumber } from '$lib/storage';
	import { page, navigating } from '$app/state';
	import { goto, invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { getAll, getServices, toggleService } from '$lib/db';
	import { listCollections } from '$lib/queue-actions';
	import { getQueueColors, sharedListColor } from '$lib/queue-colors';
	import {
		listCollections as listSharedCollections,
		type SharedCollection
	} from '$lib/collection-actions';
	import { isSyncEnabled } from '$lib/sync';
	import { network } from '$lib/network.svelte';
	import { services, setSubscribedIds } from '$lib/services.svelte';
	import ImportPanel from '$lib/components/ImportPanel.svelte';
	import DetailPanel from '$lib/components/DetailPanel.svelte';
	import AddToListButton from '$lib/components/AddToListButton.svelte';
	import Button from '$lib/components/Button.svelte';
	import { readableTextOn } from '$lib/colors';
	import {
		addSearchResultToQueue,
		addSearchResultToList,
		isAddToDestination,
		isDestinationEmpty,
		resolveAddDestination,
		wantsSearchFocus
	} from '$lib/add-actions';
	import { isFocusBridge, releaseKeyboard } from '$lib/focus-bridge';

	let isOnboarding = $derived(page.url.searchParams.has('onboarding'));

	// ── Destination awareness (#293, #340) ────────────────────────────────────
	// /add has no page-level "destination" concept beyond isOnboarding today —
	// every result routes independently via its own AddToListButton popover.
	// Arriving via a /lists "+ Add" link gives this page a destination to orient
	// around: name it in copy, default each card's primary action (and the big
	// detail-panel button) to it in the list's own color, know when it's still
	// empty, and return to the list once something is added. A personal list
	// arrives as ?list=<name>, a shared one as ?shared=<id> (ids, because a
	// shared list's name can match a personal list's).
	let listParam = $derived(page.url.searchParams.get('list'));
	let sharedParam = $derived(page.url.searchParams.get('shared'));
	let items: WatchlistItem[] = $state([]);
	let loaded = $state(false);
	let destinationEmpty = $derived(
		!isOnboarding && loaded && !!listParam && isDestinationEmpty(items, listParam)
	);

	let { data }: { data: PageData } = $props();

	// ── Onboarding: setup screen (#242) ───────────────────────────────────────
	// Replaces the old two-step /budget?onboarding=1 -> /add?onboarding=1 flow
	// with one screen. Weekly hours and subscribed services aren't new state —
	// they're the same budget-prefs localStorage keys and the same
	// services.svelte.ts / IndexedDB services store that /budget already reads
	// and writes; this screen is just a second, onboarding-shaped surface over
	// them, same as /budget's own (now-removed) onboarding copy was.
	function storedOr(key: string, fallback: number): number {
		const stored = readNumber(key, -1);
		return stored > 0 ? stored : fallback;
	}
	let weeklyHours = $state(storedOr('sq:budget:weekly', 6));
	// Weeks/month isn't user-adjustable here — full control over both stays on
	// /budget. Held at whatever's already stored (or the app default) so the
	// preview math matches what /budget would show for the same weekly figure.
	const weeksPerMonth = storedOr('sq:budget:weeks', 4);
	let previewHours = $derived(Math.round(weeklyHours * weeksPerMonth));
	let previewFilms = $derived(Math.max(1, Math.round(previewHours / 2)));

	$effect(() => {
		if (isOnboarding) saveBudgetPrefs(weeklyHours, weeksPerMonth);
	});

	let majorProviders: Provider[] = $state([]);
	// Two independent loads (local subscribed-ids read, network provider
	// fetch) gate this section together — settling only one of them was
	// showing a false "couldn't load" flash while the other was still
	// in flight.
	let subscribedIdsLoaded = $state(false);
	let providersLoaded = $state(false);
	let servicesLoaded = $derived(subscribedIdsLoaded && providersLoaded);
	let toggleError = $state('');
	let subscribedIds = $derived(services.ids);

	async function handleServiceToggle(provider: Provider) {
		const id = provider.provider_id;
		const wasSubscribed = services.ids.has(id);
		toggleError = '';
		if (wasSubscribed) services.ids.delete(id);
		else services.ids.add(id);
		try {
			await toggleService(provider);
		} catch (e) {
			if (wasSubscribed) services.ids.add(id);
			else services.ids.delete(id);
			toggleError =
				e instanceof Error ? e.message : 'Could not save. Check browser storage settings.';
		}
	}

	// null until known, so the sign-in prompt doesn't flash for a synced device.
	let syncEnabled = $state<boolean | null>(null);
	// Settings opens straight to its sign-in form on ?sync=signin, and returns
	// to /app once the first pull lands.
	const signInHref = resolve('/settings?sync=signin#sync');

	let importDetailsEl: HTMLDetailsElement | undefined = $state();
	function openImport() {
		if (!importDetailsEl) return;
		importDetailsEl.open = true;
		importDetailsEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
	}

	// The search form submits as a GET navigation (new ?q= triggers the server load) — the
	// only navigation that normally fires while sitting on this page is that search itself.
	let searching = $derived(!!navigating.to);

	let query = $state(page.url.searchParams.get('q') ?? '');

	// ── "More results" (#319) ────────────────────────────────────────────────
	// The server load returns the first screenful; further ones come from
	// /api/search-more and are appended here. Reset whenever a new search loads,
	// since they belong to the query that fetched them.
	let moreResults = $state<SearchResult[]>([]);
	let moreExhausted = $state(false);
	let moreLoading = $state(false);
	let moreError = $state('');
	let moreForQuery = '';
	$effect(() => {
		if (data.query !== moreForQuery) {
			moreForQuery = data.query;
			moreResults = [];
			moreExhausted = false;
			moreError = '';
		}
	});
	let allResults = $derived([...data.results, ...moreResults]);
	let canLoadMore = $derived(data.hasMore && !moreExhausted);

	async function loadMore() {
		if (moreLoading) return;
		moreLoading = true;
		moreError = '';
		const forQuery = data.query;
		try {
			const res = await fetch(
				`/api/search-more?q=${encodeURIComponent(forQuery)}&offset=${allResults.length}`
			);
			if (!res.ok) throw new Error(String(res.status));
			const body = (await res.json()) as { results: SearchResult[]; hasMore: boolean };
			// A newer search replaced this one while it was in flight — drop it.
			if (forQuery !== data.query) return;
			const seen = new Set(allResults.map((r) => `${r.media_type}:${r.id}`));
			moreResults = [
				...moreResults,
				...body.results.filter((r) => !seen.has(`${r.media_type}:${r.id}`))
			];
			if (!body.hasMore) moreExhausted = true;
		} catch {
			moreError = "Couldn't load more results. Try again.";
		} finally {
			moreLoading = false;
		}
	}

	// ── The cursor goes to the search field on arrival (#402) ──────────────────
	// Once, when the page opens (see wantsSearchFocus for when it doesn't). The field is
	// disabled offline and a disabled field can't take focus, so then the cursor waits
	// for the connection, and goes there only if nothing else has taken focus meanwhile.
	let searchInput: HTMLInputElement | undefined = $state();
	let cursorOwed = wantsSearchFocus(page.url);
	$effect(() => {
		// network.online is read first so this re-runs when it changes. A hard load while
		// offline mounts this page before the layout has read navigator.onLine, so ask
		// the browser as well.
		const online = network.online && navigator.onLine;
		if (!cursorOwed || !searchInput || !online) return;
		cursorOwed = false;
		// On a phone the tap that opened this page left a throwaway input holding the
		// keyboard (focus-bridge.ts): that isn't "something else has focus".
		const active = document.activeElement;
		if (!active || active === document.body || isFocusBridge(active)) searchInput.focus();
		releaseKeyboard();
	});

	// ── Live suggestions dropdown (#63) ──────────────────────────────────────
	let formEl: HTMLFormElement | undefined = $state();
	let suggestions: SearchSuggestion[] = $state([]);
	let showSuggestions = $state(false);
	// Which option the ArrowDown/ArrowUp keyboard path has moved to; -1 means
	// none, so Enter still falls through to a normal form submit (#255).
	let highlightedIndex = $state(-1);
	let suggestAbort: AbortController | null = null;
	let suggestTimer: ReturnType<typeof setTimeout> | undefined;
	const SUGGEST_DEBOUNCE_MS = 300;

	function handleQueryInput() {
		clearTimeout(suggestTimer);
		highlightedIndex = -1;
		const q = query.trim();
		if (!q) {
			showSuggestions = false;
			suggestions = [];
			return;
		}
		suggestTimer = setTimeout(() => fetchSuggestions(q), SUGGEST_DEBOUNCE_MS);
	}

	async function fetchSuggestions(q: string) {
		// Cancel any still-in-flight request so a slow earlier response can't
		// land after a newer one and clobber it with stale results.
		suggestAbort?.abort();
		const controller = new AbortController();
		suggestAbort = controller;
		try {
			const res = await fetch(`/api/search-suggestions?q=${encodeURIComponent(q)}`, {
				signal: controller.signal
			});
			if (!res.ok || controller.signal.aborted) return;
			const results = (await res.json()) as SearchSuggestion[];
			if (controller.signal.aborted) return;
			suggestions = results;
			showSuggestions = results.length > 0;
			highlightedIndex = -1;
		} catch {
			// Aborted, or a network hiccup on a suggestions call — not worth surfacing as an error.
		}
	}

	function selectSuggestion(s: SearchSuggestion) {
		query = s.title;
		showSuggestions = false;
		highlightedIndex = -1;
		formEl?.requestSubmit();
	}

	/** ArrowDown/ArrowUp move the highlight (wrapping), Enter picks the
	 *  highlighted option when one is active and otherwise falls through to
	 *  the normal form submit, Escape closes the dropdown (#255). */
	function handleSearchKeydown(e: KeyboardEvent) {
		if (!showSuggestions || suggestions.length === 0) return;
		if (e.key === 'ArrowDown') {
			e.preventDefault();
			highlightedIndex = (highlightedIndex + 1) % suggestions.length;
		} else if (e.key === 'ArrowUp') {
			e.preventDefault();
			highlightedIndex = highlightedIndex <= 0 ? suggestions.length - 1 : highlightedIndex - 1;
		} else if (e.key === 'Enter') {
			if (highlightedIndex >= 0) {
				e.preventDefault();
				selectSuggestion(suggestions[highlightedIndex]);
			}
		} else if (e.key === 'Escape') {
			showSuggestions = false;
			highlightedIndex = -1;
		}
	}

	let adding = new SvelteSet<number>();
	let added = new SvelteSet<number>();
	let errors = new SvelteMap<number, string>();
	let addedTo = new SvelteMap<number, string>();
	let detailItem: SearchResult | null = $state(null);

	// DetailPanel's runtime lollipop is relative to the monthly budget, same as
	// the queue page — read once rather than making this page track budget state.
	let budgetHours = $state(DEFAULT_BUDGET_HOURS);
	try {
		budgetHours = JSON.parse(localStorage.getItem('sq:budget') ?? String(DEFAULT_BUDGET_HOURS));
	} catch {
		// Best-effort localStorage read; app uses default budget if read fails
	}

	// Populates the "Add To" popover's Lists/Shared sections — loaded once on
	// mount rather than per-card, since every card offers the same targets.
	let existingCollections: string[] = $state([]);
	let queueColors: Record<string, string> = $state({});
	let sharedCollections: SharedCollection[] = $state([]);
	let sharedListColors: Record<string, string> = $state({});
	// Whether the shared lists have been looked up yet (or there is nothing to
	// look up). A ?shared= destination can't be resolved before that, and until
	// it is, the add buttons wait rather than briefly defaulting to the queue.
	let sharedLoaded = $state(false);

	let destination = $derived(
		isOnboarding
			? null
			: resolveAddDestination(
					{ list: listParam, shared: sharedParam },
					{ sharedCollections, queueColors, sharedListColors }
				)
	);
	let destinationPending = $derived(!isOnboarding && !!sharedParam && !sharedLoaded);
	let destinationMissing = $derived(!isOnboarding && !!sharedParam && sharedLoaded && !destination);

	// After an add to the destination list, go back to it on /lists — after a
	// beat, so the "✓ Added to …" confirmation is seen first.
	const RETURN_TO_LIST_MS = 700;
	let returnTimer: ReturnType<typeof setTimeout> | undefined;

	onMount(() => {
		queueColors = getQueueColors();
		getAll().then((fetchedItems) => {
			items = fetchedItems;
			existingCollections = listCollections(items, Object.keys(queueColors));
			loaded = true;
		});
		isSyncEnabled().then((enabled) => {
			syncEnabled = enabled;
			if (!enabled) {
				sharedLoaded = true;
				return;
			}
			listSharedCollections({ setBusy: () => {}, setError: () => {} })
				.then((colls) => {
					sharedCollections = colls;
					const colors: Record<string, string> = {};
					for (const c of colls) colors[c.id] = sharedListColor(c);
					sharedListColors = colors;
				})
				.finally(() => {
					sharedLoaded = true;
				});
		});

		if (isOnboarding) {
			getServices()
				.then((svcs) => setSubscribedIds(new Set(svcs.map((s) => s.provider_id))))
				.finally(() => {
					subscribedIdsLoaded = true;
				});
			fetch('/api/major-providers')
				.then((res) => (res.ok ? res.json() : []))
				.then((provs: Provider[]) => (majorProviders = provs))
				.catch(() => {
					// Best-effort; the section's own empty-state covers a failed fetch
				})
				.finally(() => {
					providersLoaded = true;
				});
		}

		return () => clearTimeout(returnTimer);
	});

	function addDeps(label: string): Parameters<typeof addSearchResultToQueue>[1] {
		return {
			setAdding: (id, isAdding) => {
				if (isAdding) adding.add(id);
				else adding.delete(id);
			},
			setAdded: (id, isAdded) => {
				if (isAdded) {
					added.add(id);
					addedTo.set(id, label);
					// Keeps destinationEmpty accurate for the rest of this visit.
					getAll().then((fresh) => {
						items = fresh;
					});
				} else {
					added.delete(id);
					addedTo.delete(id);
				}
			},
			setError: (id, message) => {
				if (message) errors.set(id, message);
				else errors.delete(id);
			}
		};
	}

	async function addToQueue(result: SearchResult) {
		await addSearchResultToQueue(result, addDeps('Queue'));
	}

	async function addToList(
		result: SearchResult,
		target: Parameters<typeof addSearchResultToList>[1]
	) {
		const label = 'tag' in target ? target.tag : target.collection.name;
		await addSearchResultToList(result, target, addDeps(label));
		// Only an add that landed, and only into the list this page was opened
		// for: adding to the queue or another list from the ▾ menu stays put.
		if (destination && added.has(result.id) && isAddToDestination(destination, target)) {
			const listHref = destination.listHref;
			clearTimeout(returnTimer);
			returnTimer = setTimeout(() => goto(resolve(listHref)), RETURN_TO_LIST_MS);
		}
	}
</script>

<svelte:head>
	<title>Queuest — Add</title>
</svelte:head>

<h1 class="sr-only">Add</h1>

<div class="space-y-5 xs:space-y-8">
	{#if isOnboarding}
		<div class="space-y-1.5">
			<h2 class="text-xl font-bold tracking-tight text-gray-900 dark:text-white">
				Three questions, then you're in
			</h2>
			<p class="body-text">All of it editable later. Nothing leaves your browser.</p>
		</div>

		<!-- 01 · weekly hours -->
		<section class="space-y-2">
			<p class="panel-label">01 · How much do you watch</p>
			<div class="flex items-baseline gap-1.5">
				<span class="text-3xl font-bold tabular-nums text-gray-900 dark:text-white"
					>{weeklyHours}</span
				>
				<span class="text-sm text-gray-500 dark:text-gray-400">hrs/week</span>
			</div>
			<input
				type="range"
				min="1"
				max="40"
				step="1"
				bind:value={weeklyHours}
				aria-label="Hours you watch per week"
				class="w-full accent-orange-500"
			/>
			<p class="text-xs text-gray-500 dark:text-gray-400">
				≈ {previewHours} hours — about {previewFilms} film{previewFilms === 1 ? '' : 's'}
			</p>
		</section>

		<div class="divider"></div>

		<!-- 02 · subscribed services -->
		<section class="space-y-2">
			<p class="panel-label">02 · What are you paying for</p>
			<p class="body-text">So we can tell you what to keep and what to drop.</p>
			{#if !servicesLoaded}
				<p class="text-sm text-gray-400 dark:text-gray-600">Loading…</p>
			{:else if majorProviders.length === 0}
				<p class="text-sm text-gray-400 dark:text-gray-600">
					Couldn't load services right now — you can set these later on Budget.
				</p>
			{:else}
				<div class="flex flex-wrap gap-3">
					{#each majorProviders as provider (provider.provider_id)}
						<button
							type="button"
							onclick={() => handleServiceToggle(provider)}
							aria-pressed={subscribedIds.has(provider.provider_id)}
							style:border-color={subscribedIds.has(provider.provider_id)
								? '#22c55e'
								: 'transparent'}
							style:border-style="solid"
							class="flex items-center gap-2 rounded-xl border-2 px-3 py-2.5 text-sm font-medium transition-colors
								{subscribedIds.has(provider.provider_id)
								? 'bg-white dark:bg-gray-900'
								: 'bg-gray-100 text-gray-500 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-400 dark:hover:bg-gray-700'}"
						>
							<img
								src="{TMDB_IMG}/original{provider.logo_path}"
								alt=""
								class="h-6 w-6 rounded-md object-cover"
							/>
							<span
								class={subscribedIds.has(provider.provider_id)
									? 'text-gray-900 dark:text-white'
									: ''}>{provider.provider_name}</span
							>
						</button>
					{/each}
				</div>
				{#if toggleError}
					<p class="text-xs text-red-500">{toggleError}</p>
				{/if}
			{/if}
			<p class="text-xs text-gray-400 dark:text-gray-500">
				None of them? Skip — the queue will suggest one.
			</p>
		</section>

		<div class="divider"></div>

		<p class="panel-label">03 · Add the first thing</p>
	{/if}

	<div class="space-y-2">
		<h2 class="section-heading">Search</h2>
	</div>

	<form
		bind:this={formEl}
		action={resolve('/add')}
		method="GET"
		class="flex gap-2"
		onsubmit={() => {
			clearTimeout(suggestTimer);
			showSuggestions = false;
		}}
	>
		<div class="relative flex-1">
			<input
				bind:this={searchInput}
				name="q"
				type="search"
				bind:value={query}
				oninput={handleQueryInput}
				onkeydown={handleSearchKeydown}
				onfocus={() => (showSuggestions = suggestions.length > 0)}
				onblur={() => {
					// Delay so a click on a suggestion (a blur-triggering mousedown)
					// still registers before the dropdown disappears out from under it.
					setTimeout(() => {
						showSuggestions = false;
						highlightedIndex = -1;
					}, 150);
				}}
				placeholder="Search movies and TV shows…"
				disabled={!network.online}
				autocomplete="off"
				role="combobox"
				aria-expanded={showSuggestions}
				aria-controls="search-suggestions"
				aria-activedescendant={highlightedIndex >= 0 ? `suggestion-${highlightedIndex}` : undefined}
				class="w-full rounded-lg bg-gray-100 px-4 py-2.5 pr-9 text-base sm:text-sm text-gray-900 placeholder-gray-400 outline-none ring-1 ring-gray-300 transition-shadow focus:ring-orange-500 [&::-webkit-search-cancel-button]:hidden dark:bg-gray-900 dark:text-gray-100 dark:placeholder-gray-500 dark:ring-gray-800 dark:focus:ring-orange-500 disabled:cursor-not-allowed disabled:opacity-60"
			/>
			{#if query}
				<button
					type="button"
					aria-label="Clear search"
					onclick={() => {
						query = '';
						suggestions = [];
						showSuggestions = false;
					}}
					class="absolute inset-y-0 right-0 flex w-9 items-center justify-center text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
				>
					<svg class="h-4 w-4" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
						<path
							d="M6.28 5.22a.75.75 0 00-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 101.06 1.06L10 11.06l3.72 3.72a.75.75 0 101.06-1.06L11.06 10l3.72-3.72a.75.75 0 00-1.06-1.06L10 8.94 6.28 5.22z"
						/>
					</svg>
				</button>
			{/if}
			{#if showSuggestions}
				<div
					id="search-suggestions"
					role="listbox"
					class="absolute top-full left-0 z-20 mt-1 w-full overflow-hidden rounded-lg bg-white shadow-lg ring-1 ring-gray-200 dark:bg-gray-900 dark:ring-gray-700"
				>
					{#each suggestions as s, i (s.id)}
						<button
							type="button"
							role="option"
							id="suggestion-{i}"
							aria-selected={i === highlightedIndex}
							onclick={() => selectSuggestion(s)}
							class="flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm hover:bg-gray-100 dark:hover:bg-gray-800 {i ===
							highlightedIndex
								? 'bg-gray-100 dark:bg-gray-800'
								: ''}"
						>
							{#if s.poster_path}
								<img
									src="{TMDB_IMG}/w92{s.poster_path}"
									alt=""
									loading="lazy"
									decoding="async"
									class="h-9 w-6 shrink-0 rounded object-cover"
								/>
							{:else}
								<div
									class="flex h-9 w-6 shrink-0 items-center justify-center rounded bg-gray-200 text-xs dark:bg-gray-800"
								>
									{s.media_type === 'movie' ? '🎬' : '📺'}
								</div>
							{/if}
							<span class="min-w-0 flex-1 truncate text-gray-900 dark:text-gray-100">{s.title}</span
							>
							{#if s.year}
								<span class="shrink-0 text-xs text-gray-400 dark:text-gray-500">{s.year}</span>
							{/if}
						</button>
					{/each}
				</div>
			{/if}
		</div>
		{#if isOnboarding}<input type="hidden" name="onboarding" value="1" />{/if}
		{#if listParam}<input type="hidden" name="list" value={listParam} />{/if}
		{#if sharedParam}<input type="hidden" name="shared" value={sharedParam} />{/if}
		<Button type="submit" disabled={!network.online} class="px-5 py-2.5 text-sm">Search</Button>
	</form>

	{#if !network.online}
		<p
			role="status"
			class="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:bg-amber-950/30 dark:text-amber-300"
		>
			You're offline — search needs a connection. Your queue and lists still work.
		</p>
	{/if}

	{#if destinationMissing}
		<p
			role="status"
			class="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:bg-amber-950/30 dark:text-amber-300"
		>
			That shared list isn't available, so titles you add will go to your queue.
		</p>
	{/if}

	{#if !isOnboarding && addedTo.size > 0}
		<div
			class="flex items-center justify-between gap-3 rounded-lg bg-teal-50 px-4 py-3 text-sm dark:bg-teal-900/20"
		>
			<p class="text-teal-700 dark:text-teal-400">
				✓ Added {addedTo.size} title{addedTo.size === 1 ? '' : 's'}.
			</p>
			<Button href={resolve(destination?.listHref ?? '/app')} class="px-4 py-2 text-sm">
				{destination ? `Go to ${destination.label} →` : 'Go to my queue →'}
			</Button>
		</div>
	{/if}

	{#snippet resultCard(result: SearchResult)}
		<div
			class="flex flex-col rounded-xl bg-white ring-1 ring-gray-200 dark:bg-gray-900 dark:ring-0"
		>
			<!-- Poster (clickable) -->
			<button
				class="relative aspect-[2/3] w-full cursor-pointer overflow-hidden rounded-t-xl bg-gray-200 dark:bg-gray-800"
				onclick={() => (detailItem = result)}
				data-detail-trigger
				aria-label="View details for {result.title}"
			>
				{#if result.poster_path}
					<img
						src="{TMDB_IMG}/w300{result.poster_path}"
						alt={result.title}
						loading="lazy"
						decoding="async"
						class="h-full w-full object-cover"
					/>
				{:else}
					<div
						class="flex h-full w-full items-center justify-center text-5xl text-gray-400 dark:text-gray-700"
					>
						🎬
					</div>
				{/if}
				{#if result.year}
					<span
						class="absolute right-2 top-2 rounded bg-black/60 px-1.5 py-0.5 text-xs text-gray-200"
					>
						{result.year}
					</span>
				{/if}
			</button>

			<!-- Info -->
			<div class="flex flex-1 flex-col gap-2 p-2.5 sm:p-3">
				<p class="line-clamp-2 text-sm font-medium leading-tight">{result.title}</p>

				<!-- Runtime -->
				{#if result.runtime_minutes}
					<p class="text-xs text-gray-500">
						🕐 {formatRuntime(result.runtime_minutes, result.media_type)}
					</p>
				{/if}

				<!-- Type chip + providers -->
				<div class="flex flex-wrap items-center gap-1">
					<span class="rounded bg-gray-100 px-1 py-0.5 text-[11px] dark:bg-gray-800">
						{result.media_type === 'movie' ? '🎬' : '📺'}
					</span>
					{#each result.providers.slice(0, 4) as p (p.provider_id)}
						<img
							src="{TMDB_IMG}/w92{p.logo_path}"
							alt={p.provider_name}
							title={p.provider_name}
							class="h-5 w-5 rounded"
						/>
					{/each}
					{#if result.providers.length > 4}
						<span class="text-xs text-gray-500">+{result.providers.length - 4}</span>
					{/if}
					{#if !result.providers.length}
						{#if result.rentable}
							<span class="text-xs text-gray-400 dark:text-gray-500">💲 Rent/Buy</span>
						{:else}
							<span class="text-xs text-gray-400 dark:text-gray-600">🚫 Not streaming</span>
						{/if}
					{/if}
				</div>

				<!-- Release chip -->
				{#if releaseChip(result.release)}
					<p class="text-xs leading-snug text-amber-600 dark:text-amber-400">
						{releaseChip(result.release)}
					</p>
				{/if}

				<div class="mt-auto">
					<AddToListButton
						busy={adding.has(result.id)}
						done={added.has(result.id)}
						disabled={destinationPending}
						doneLabel={addedTo.get(result.id)}
						existingCollections={destination && 'tag' in destination.target
							? existingCollections.filter((n) => n !== listParam)
							: existingCollections}
						{queueColors}
						sharedCollections={destination && 'collection' in destination.target
							? sharedCollections.filter((c) => c.id !== sharedParam)
							: sharedCollections}
						{sharedListColors}
						defaultTarget={destination}
						onAddToQueue={() => addToQueue(result)}
						onAddToList={(target) => addToList(result, target)}
					/>
				</div>
				{#if errors.has(result.id)}
					<p class="text-[10px] text-red-500">{errors.get(result.id)}</p>
				{/if}
			</div>
		</div>
	{/snippet}

	{#if searching}
		<div class="grid grid-cols-2 gap-3 sm:gap-4 sm:grid-cols-3 md:grid-cols-4">
			{#each { length: 8 } as _, i (i)}
				<div class="aspect-[2/3] animate-pulse rounded-xl bg-gray-200 dark:bg-gray-800"></div>
			{/each}
		</div>
	{:else if data.results.length > 0 || data.person}
		<!-- Cast/crew match (#62) — shown first: typing a person's name reads as
		     "find things they're in", so that's the more useful interpretation to
		     lead with. Only labeled when both sections are present, to keep the
		     common title-only-match case looking exactly as it did before. -->
		{#if data.person}
			<div class="space-y-2">
				{#if data.results.length > 0}
					<h2 class="section-heading">
						Titles with {data.person.name}
					</h2>
				{/if}
				<div class="grid grid-cols-2 gap-3 sm:gap-4 sm:grid-cols-3 md:grid-cols-4">
					{#each data.person.results as result (result.id)}
						{@render resultCard(result)}
					{/each}
				</div>
			</div>
		{/if}
		{#if data.results.length > 0}
			{#if data.person}
				<h2 class="section-heading">Search results</h2>
			{/if}
			<div class="grid grid-cols-2 gap-3 sm:gap-4 sm:grid-cols-3 md:grid-cols-4">
				{#each allResults as result (`${result.media_type}:${result.id}`)}
					{@render resultCard(result)}
				{/each}
			</div>
			{#if canLoadMore || moreError}
				<div class="flex flex-col items-center gap-2 py-2">
					{#if moreError}
						<p class="text-xs text-red-500" role="alert">{moreError}</p>
					{/if}
					<button
						type="button"
						onclick={loadMore}
						disabled={moreLoading || !network.online}
						class="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 transition-colors hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100 dark:hover:bg-gray-700"
					>
						{moreLoading ? 'Loading…' : 'More results'}
					</button>
				</div>
			{/if}
		{/if}
	{:else if data.error}
		<div class="py-12 text-center xs:py-20">
			<p class="mb-3 text-4xl xs:mb-4 xs:text-5xl">⚠️</p>
			<p class="text-base text-gray-700 dark:text-gray-300 xs:text-lg">{data.error}</p>
			<Button onclick={() => invalidateAll()} class="mt-3 px-4 py-2 text-sm">Retry</Button>
		</div>
	{:else if data.query}
		<div class="py-12 text-center text-gray-500 xs:py-20">
			<p class="text-base xs:text-lg">No results for "{data.query}"</p>
			<p class="mt-1 text-sm">Try a different search term</p>
		</div>
	{:else}
		<div class="py-12 text-center text-gray-400 xs:py-20 dark:text-gray-600">
			<p class="mb-3 text-4xl xs:mb-4 xs:text-5xl">🔍</p>
			{#if destination}
				<p class="text-sm xs:text-base">
					Search for movies and TV shows to add to "{destination.label}"
				</p>
				{#if destinationEmpty}
					<p class="mt-1 text-sm">
						<a href={resolve('/lists')} class="text-orange-500 hover:underline">← Back to Lists</a>
						· or add to Queue via the ▾ menu
					</p>
				{/if}
			{:else if destinationPending}
				<p class="text-sm xs:text-base">
					Search for movies and TV shows to add to your shared list
				</p>
			{:else}
				<p class="text-sm xs:text-base">Search for movies and TV shows to add to your queue</p>
			{/if}
		</div>
	{/if}

	<!-- Import (collapsible) -->
	<details
		bind:this={importDetailsEl}
		class="group rounded-lg border border-gray-200 dark:border-gray-800"
	>
		<summary
			class="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-sm font-medium text-gray-700 dark:text-gray-300"
		>
			<span class="flex items-center gap-2">
				<svg
					viewBox="0 0 20 20"
					fill="currentColor"
					class="h-3.5 w-3.5 shrink-0 text-gray-400"
					aria-hidden="true"
				>
					<path
						fill-rule="evenodd"
						d="M3 17a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zm6.707-10.707a1 1 0 011.414 0l3 3a1 1 0 01-1.414 1.414L11 9.414V16a1 1 0 11-2 0V9.414L7.707 10.707a1 1 0 01-1.414-1.414l3-3z"
						clip-rule="evenodd"
					/>
				</svg>
				Import from list, Queuest Backup, or account
			</span>
			<svg
				class="h-4 w-4 shrink-0 text-gray-400 transition-transform group-open:rotate-180"
				viewBox="0 0 20 20"
				fill="currentColor"
				aria-hidden="true"
			>
				<path
					fill-rule="evenodd"
					d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z"
					clip-rule="evenodd"
				/>
			</svg>
		</summary>
		<div class="border-t border-gray-200 px-4 py-4 dark:border-gray-800">
			{#if syncEnabled === false}
				<div
					class="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-gray-50 px-3 py-2.5 dark:bg-gray-900"
				>
					<p class="text-xs text-gray-600 dark:text-gray-400">
						Already use Queuest on another device? Sign in to bring your queue here.
					</p>
					<a href={signInHref} class="text-xs font-medium text-orange-500 hover:text-orange-400">
						Sign in →
					</a>
				</div>
			{/if}
			<ImportPanel {existingCollections} {queueColors} {sharedCollections} {sharedListColors} />
		</div>
	</details>

	{#if isOnboarding}
		<div class="space-y-2 pt-2">
			<div class="flex flex-wrap items-center justify-between gap-3">
				<Button href={resolve('/app')} class="px-5 py-2.5 text-sm">Go to my queue →</Button>
				<div class="flex flex-wrap items-center gap-x-4 gap-y-1">
					<button
						type="button"
						onclick={openImport}
						class="text-sm text-gray-500 underline decoration-gray-300 underline-offset-2 hover:text-gray-700 dark:text-gray-400 dark:decoration-gray-700 dark:hover:text-gray-200"
					>
						Import a watchlist instead
					</button>
					{#if syncEnabled === false}
						<a
							href={signInHref}
							class="text-sm text-gray-500 underline decoration-gray-300 underline-offset-2 hover:text-gray-700 dark:text-gray-400 dark:decoration-gray-700 dark:hover:text-gray-200"
						>
							Sign in to an existing account
						</a>
					{/if}
				</div>
			</div>
		</div>
	{/if}
</div>

<!-- ── Detail panel ───────────────────────────────────────────────────────── -->
{#if detailItem}
	{@const di = detailItem}
	<!-- A search result's `id` is TMDB's own, so the IDs section is told as much. -->
	<DetailPanel
		item={{ ...di, tmdb_id: di.id }}
		{budgetHours}
		showSeasons={false}
		onClose={() => (detailItem = null)}
	>
		{#snippet footer(item)}
			{@const tint = destination?.color ?? null}
			<div class="w-full">
				<!-- Matches the list /add was opened from (#340): its name and color,
				     and the default click goes there rather than to the queue. -->
				<button
					class="w-full rounded-lg py-2.5 text-sm font-medium transition-colors disabled:opacity-50
						{added.has(item.id)
						? 'bg-teal-100 text-teal-700 dark:bg-teal-900/40 dark:text-teal-400'
						: tint
							? 'hover:brightness-110'
							: 'bg-orange-500 text-white hover:bg-orange-400'}"
					style={tint && !added.has(item.id)
						? `background:${tint};color:${readableTextOn(tint)}`
						: undefined}
					disabled={adding.has(item.id) || added.has(item.id) || destinationPending}
					onclick={() => (destination ? addToList(di, destination.target) : addToQueue(di))}
				>
					{#if adding.has(item.id)}
						Adding…
					{:else if added.has(item.id)}
						✓ Added to {addedTo.get(item.id) ?? 'Queue'}
					{:else}
						+ Add to {destination?.label ?? 'Queue'}
					{/if}
				</button>
				{#if errors.has(item.id)}
					<p class="mt-1.5 text-center text-xs text-red-500">{errors.get(item.id)}</p>
				{/if}
			</div>
		{/snippet}
	</DetailPanel>
{/if}
