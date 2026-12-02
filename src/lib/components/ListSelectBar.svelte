<script lang="ts">
	// The bulk-action bar for Select mode inside a list (#335): the queue's own
	// bar (app/+page.svelte) for a list's titles. A personal list passes an
	// `assign` picker plus its actions; a shared list passes just actions. A
	// destructive action can ask for a second tap with `confirm`.
	import { SvelteSet } from 'svelte/reactivity';

	export interface BarAction {
		label: string;
		run: () => void | Promise<void>;
		/** Needs a second tap, relabelled "Confirm …", before it runs. */
		confirm?: boolean;
		danger?: boolean;
	}

	let {
		count,
		busy,
		actions,
		assign
	}: {
		count: number;
		busy: boolean;
		actions: BarAction[];
		/** Lists the selection can be assigned to, committed together on Assign. */
		assign?: {
			personal: string[];
			shared: { id: string; name: string }[];
			queueColors: Record<string, string>;
			sharedColors: Record<string, string>;
			onAssign: (tags: string[], sharedIds: string[]) => void | Promise<void>;
		};
	} = $props();

	let stagedTags = new SvelteSet<string>();
	let stagedShared = new SvelteSet<string>();
	let armed = $state<string | null>(null);

	// A change to the selection disarms a pending confirm: it was for the old one.
	$effect(() => {
		void count;
		armed = null;
	});

	function toggle(set: SvelteSet<string>, key: string) {
		if (set.has(key)) set.delete(key);
		else set.add(key);
	}

	async function runAction(a: BarAction) {
		if (a.confirm && armed !== a.label) {
			armed = a.label;
			return;
		}
		armed = null;
		await a.run();
	}
</script>

<div
	class="mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-orange-200 bg-orange-50 px-3 py-2.5 text-sm dark:border-orange-700/40 dark:bg-orange-950/20"
>
	<span class="font-medium text-orange-800 dark:text-orange-300">{count} selected</span>
	{#if assign && (assign.personal.length > 0 || assign.shared.length > 0)}
		<div class="flex w-full flex-wrap items-center gap-1.5">
			{#each assign.personal as name (name)}
				{@const staged = stagedTags.has(name)}
				<button
					type="button"
					disabled={busy || count === 0}
					aria-pressed={staged}
					onclick={() => toggle(stagedTags, name)}
					class="rounded-full px-2 py-0.5 text-[10px] font-medium transition-colors disabled:opacity-50 {staged
						? 'text-white'
						: 'bg-white text-gray-600 ring-1 ring-gray-200 hover:bg-gray-50 dark:bg-gray-900 dark:text-gray-300 dark:ring-gray-700'}"
					style={staged ? `background:${assign.queueColors[name] ?? '#f97316'}` : ''}
				>
					{name}
				</button>
			{/each}
			{#each assign.shared as coll (coll.id)}
				{@const staged = stagedShared.has(coll.id)}
				{@const color = assign.sharedColors[coll.id] ?? '#9ca3af'}
				<button
					type="button"
					disabled={busy || count === 0}
					aria-pressed={staged}
					onclick={() => toggle(stagedShared, coll.id)}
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
		</div>
	{/if}
	<div class="ml-auto flex flex-wrap items-center gap-1.5">
		{#if assign}
			<button
				disabled={busy || count === 0 || stagedTags.size + stagedShared.size === 0}
				onclick={async () => {
					await assign.onAssign([...stagedTags], [...stagedShared]);
					stagedTags.clear();
					stagedShared.clear();
				}}
				class="rounded bg-orange-500 px-2 py-1 text-xs font-medium text-white hover:bg-orange-400 disabled:opacity-40"
			>
				Assign{stagedTags.size + stagedShared.size > 0
					? ` (${stagedTags.size + stagedShared.size})`
					: ''}
			</button>
		{/if}
		{#each actions as a (a.label)}
			<button
				disabled={busy || count === 0}
				onclick={() => runAction(a)}
				class="rounded px-2 py-1 text-xs font-medium disabled:opacity-40 {armed === a.label
					? 'bg-red-600 text-white hover:bg-red-700'
					: a.danger
						? 'bg-gray-100 text-red-500 hover:bg-red-100 dark:bg-gray-800 dark:hover:bg-red-900/30'
						: 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700'}"
			>
				{armed === a.label ? `Confirm: ${a.label.toLowerCase()}` : a.label}
			</button>
		{/each}
	</div>
</div>
