<script lang="ts">
	import type { Snippet } from 'svelte';

	// The settings of one list, shown inside its Info panel (#350): the name,
	// editable in place where the person is allowed to change it; the color, the
	// same; and the one destructive action, behind its two-step confirm. Personal
	// and shared lists share it, and each passes its own extras (members and
	// invites, or share and read-only link) as `children`.
	//
	// What is armed (the confirm step) lives in the caller, which clears it when
	// the list collapses; the name being typed is this panel's own, so it goes
	// away with the panel.
	let {
		name,
		canEditName,
		maxlength,
		onRename,
		color,
		canEditColor,
		colorReadOnlyTitle = 'Only the owner can change this',
		onColor,
		removeLabel,
		removePrompt,
		removeArmed,
		removeBusy = false,
		removeError = '',
		onRemove,
		onCancelRemove,
		children
	}: {
		name: string;
		canEditName: boolean;
		maxlength: number;
		/** Saves a new name. Resolves to an error message to show, or null. */
		onRename: (name: string) => Promise<string | null>;
		color: string;
		canEditColor: boolean;
		colorReadOnlyTitle?: string;
		onColor: (color: string) => void;
		/** "Delete" or "Leave". */
		removeLabel: string;
		/** Asked while the confirm step is showing. */
		removePrompt: string;
		removeArmed: boolean;
		removeBusy?: boolean;
		removeError?: string;
		/** Arms the confirm step, or, when it is armed, does it. */
		onRemove: () => void;
		onCancelRemove: () => void;
		children?: Snippet;
	} = $props();

	// A writable $derived: follows the list's name when it changes (a save, or
	// someone else's rename arriving), and is typed over in between.
	let draft = $derived(name);
	let saving = $state(false);
	let error = $state('');

	let dirty = $derived(draft.trim() !== '' && draft.trim() !== name);

	async function save() {
		if (!dirty || saving) return;
		saving = true;
		error = '';
		const message = await onRename(draft.trim());
		saving = false;
		if (message) error = message;
	}

	function revert() {
		draft = name;
		error = '';
	}
</script>

<div class="space-y-3">
	<div class="flex items-center gap-2">
		{#if canEditName}
			<input
				type="text"
				aria-label="List name"
				{maxlength}
				value={draft}
				disabled={saving}
				oninput={(e) => (draft = e.currentTarget.value)}
				onkeydown={(e) => {
					if (e.key === 'Enter') save();
					if (e.key === 'Escape') revert();
				}}
				class="min-w-0 flex-1 rounded border border-gray-300 bg-white px-2 py-1 text-sm text-gray-900 focus:outline-none focus:ring-1 focus:ring-orange-500 disabled:opacity-60 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
			/>
			{#if dirty}
				<button
					disabled={saving}
					onclick={save}
					class="shrink-0 rounded px-2 py-1 text-xs font-medium text-orange-600 hover:bg-orange-50 disabled:opacity-50 dark:text-orange-400 dark:hover:bg-orange-900/20"
				>
					{saving ? 'Saving…' : 'Save'}
				</button>
				<button
					disabled={saving}
					onclick={revert}
					class="shrink-0 rounded px-2 py-1 text-xs text-gray-500 hover:bg-gray-100 disabled:opacity-50 dark:hover:bg-gray-700"
				>
					Cancel
				</button>
			{/if}
		{:else}
			<span class="min-w-0 flex-1 truncate text-sm text-gray-800 dark:text-gray-200">{name}</span>
		{/if}
		{#if canEditColor}
			<label class="relative shrink-0 cursor-pointer" title="Change color">
				<span
					class="block h-5 w-5 rounded-full border border-gray-300 shadow-sm dark:border-gray-600"
					style="background:{color};"
				></span>
				<input
					type="color"
					aria-label="List color"
					value={color}
					oninput={(e) => onColor((e.currentTarget as HTMLInputElement).value)}
					class="absolute inset-0 h-full w-full cursor-pointer opacity-0"
				/>
			</label>
		{:else}
			<span
				class="block h-5 w-5 shrink-0 rounded-full border border-gray-300 shadow-sm dark:border-gray-600"
				style="background:{color};"
				title="List color — {colorReadOnlyTitle}"
			></span>
		{/if}
	</div>
	{#if error}
		<p class="text-red-600 dark:text-red-400">{error}</p>
	{/if}

	{@render children?.()}

	<div
		class="flex flex-wrap items-center gap-1 border-t border-gray-100 pt-2 dark:border-gray-800/60"
	>
		{#if removeArmed}
			<span class="text-gray-600 dark:text-gray-400">{removePrompt}</span>
			<button
				disabled={removeBusy}
				onclick={onRemove}
				class="rounded px-2 py-1 text-red-500 hover:bg-red-100 disabled:opacity-50 dark:hover:bg-red-900/20"
			>
				{removeBusy ? 'Working…' : 'Confirm'}
			</button>
			<button
				disabled={removeBusy}
				onclick={onCancelRemove}
				class="rounded px-2 py-1 text-gray-500 hover:bg-gray-100 disabled:opacity-50 dark:hover:bg-gray-700"
			>
				Cancel
			</button>
		{:else}
			<button
				onclick={onRemove}
				class="rounded px-2 py-1 text-red-500 hover:bg-red-100 dark:hover:bg-red-900/20"
			>
				{removeLabel}
			</button>
		{/if}
		{#if removeError && removeArmed}
			<p class="w-full text-red-600 dark:text-red-400">{removeError}</p>
		{/if}
	</div>
</div>
