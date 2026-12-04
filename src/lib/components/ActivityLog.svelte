<script lang="ts">
	import {
		listCollections,
		listMembers,
		loadCollectionActivity,
		getMyAccountId
	} from '$lib/collection-actions';
	import { readPersonalActivity } from '$lib/activity-log';
	import { ACTIVITY_MAX_ENTRIES } from '$lib/activity';
	import type { ActivityEntry } from '$lib/activity';
	import {
		ALL,
		buildRows,
		describeActivity,
		filterOptions,
		matchesFilter,
		scopeLabel,
		timeAgo,
		type ActivityFilter,
		type LogRow,
		type SharedLog
	} from '$lib/activity-view';
	import { memberColor } from '$lib/queue-colors';

	// Settings → Activity (#344): what was added, removed and marked watched, in
	// your queue and on every shared list you are in, and who did it. Your own log
	// is read from this device (personal sync keeps your devices' copies together);
	// each shared list's log is read from the list, so everyone on it sees the same.
	//
	// Shared lists are only read when sync is on, and each one separately: one
	// that can't be read is named, not shown as empty.
	let { syncEnabled }: { syncEnabled: boolean } = $props();

	const PAGE = 50;

	let personal = $state<ActivityEntry[]>([]);
	let shared = $state<(SharedLog & { members: Map<string, string> })[]>([]);
	let myId = $state<string | null>(null);
	let failed = $state<string[]>([]);
	let loading = $state(true);
	let loadingShared = $state(false);
	let filter = $state<ActivityFilter>(ALL);
	let limit = $state(PAGE);
	let now = $state(Date.now());

	let loadToken = 0;

	async function load(withShared: boolean) {
		const token = ++loadToken;
		loading = true;
		failed = [];
		const mine = await readPersonalActivity();
		if (token !== loadToken) return;
		personal = mine;
		now = Date.now();
		loading = false;

		if (!withShared) {
			shared = [];
			loadingShared = false;
			return;
		}
		loadingShared = true;
		const quiet = { setBusy: () => {}, setError: () => {} };
		try {
			const lists = await listCollections(quiet);
			const id = await getMyAccountId(lists).catch(() => null);
			const results = await Promise.all(
				lists.map(async (c) => {
					const [entries, members] = await Promise.all([
						loadCollectionActivity(c),
						listMembers(c.id, quiet)
					]);
					return { c, entries, members };
				})
			);
			if (token !== loadToken) return;
			myId = id;
			failed = results.filter((r) => r.entries === null).map((r) => r.c.name);
			shared = results
				.filter((r) => r.entries !== null)
				.map((r) => ({
					id: r.c.id,
					name: r.c.name,
					entries: r.entries ?? [],
					members: new Map(r.members.map((m) => [m.userId, m.email]))
				}));
		} finally {
			if (token === loadToken) loadingShared = false;
		}
	}

	$effect(() => {
		void load(syncEnabled);
	});

	let rows = $derived(buildRows(personal, shared));
	let options = $derived(filterOptions(personal, shared));
	let visible = $derived(rows.filter((r) => matchesFilter(r, filter)));
	let shown = $derived(visible.slice(0, limit));

	// A filter naming a list that is no longer there (it was deleted, or you left)
	// falls back to everything rather than showing a blank page.
	$effect(() => {
		if (!options.some((o) => o.value === filter)) filter = ALL;
	});

	function rowKey(row: LogRow): string {
		return `${row.scope.kind === 'shared' ? row.scope.id : 'me'}:${row.entry.id}`;
	}

	/** Who did it: you, on your own log, and on a list by their account. */
	function actorOf(row: LogRow): { label: string; color: string | null } {
		if (row.scope.kind === 'personal') return { label: 'You', color: null };
		const actor = row.entry.actor;
		if (!actor) return { label: 'Someone', color: null };
		if (actor === myId) return { label: 'You', color: memberColor(actor) };
		const list = shared.find((c) => row.scope.kind === 'shared' && c.id === row.scope.id);
		return { label: list?.members.get(actor) ?? 'A former member', color: memberColor(actor) };
	}
</script>

<section id="activity" class="space-y-3">
	<h2 class="section-heading">Activity</h2>
	<p class="body-text">
		What was added, removed and marked watched, in your queue and on your shared lists, and who did
		it. Kept for 90 days, up to {ACTIVITY_MAX_ENTRIES} entries for your queue and for each shared list.
	</p>

	{#if loading}
		<p class="text-xs text-gray-500 dark:text-gray-400">Loading…</p>
	{:else}
		{#if options.length > 2}
			<label class="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
				Show
				<select
					bind:value={filter}
					onchange={() => (limit = PAGE)}
					aria-label="Filter activity by list"
					class="rounded border border-gray-300 bg-white px-2 py-1 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
				>
					{#each options as option (option.value)}
						<option value={option.value}>{option.label}</option>
					{/each}
				</select>
			</label>
		{/if}

		{#if visible.length === 0}
			<p class="text-sm text-gray-500 dark:text-gray-400">
				{loadingShared ? 'Loading shared lists…' : 'Nothing here yet.'}
			</p>
		{:else}
			<ul
				aria-label="Recent activity"
				class="divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white px-3 dark:divide-gray-800 dark:border-gray-800 dark:bg-gray-900"
			>
				{#each shown as row (rowKey(row))}
					{@const actor = actorOf(row)}
					<li
						class="flex items-baseline justify-between gap-3 py-2 text-sm"
						data-activity={row.entry.kind}
					>
						<div class="min-w-0">
							<span
								class="font-medium text-gray-900 dark:text-white"
								style={actor.color ? `color:${actor.color}` : undefined}>{actor.label}</span
							>
							<span class="text-gray-700 dark:text-gray-300">{describeActivity(row.entry)}</span>
							<span class="block truncate text-xs text-gray-400 dark:text-gray-500"
								>{scopeLabel(row)}</span
							>
						</div>
						<time
							datetime={row.entry.at}
							title={new Date(row.entry.at).toLocaleString()}
							class="shrink-0 text-xs text-gray-400 dark:text-gray-500"
							>{timeAgo(row.entry.at, now)}</time
						>
					</li>
				{/each}
			</ul>
			{#if loadingShared}
				<p class="text-xs text-gray-500 dark:text-gray-400">Loading shared lists…</p>
			{/if}
			{#if visible.length > shown.length}
				<button
					onclick={() => (limit += PAGE)}
					class="text-sm text-orange-600 hover:underline dark:text-orange-400"
				>
					Show more
				</button>
			{/if}
		{/if}

		{#each failed as name (name)}
			<p class="text-xs text-amber-600 dark:text-amber-400">
				Couldn't read the activity for {name}. Try again in a moment.
			</p>
		{/each}
	{/if}
</section>
