<script lang="ts">
	// The detail panel's Watched button, which the queue, the Lists page and a
	// shared list each drew for themselves (#134 follow-up): same look everywhere,
	// the surface only says whether the title counts as watched and what to do.
	let {
		active,
		label,
		title,
		disabled = false,
		onclick
	}: {
		/** The title is watched (or caught up): the teal "done" look. */
		active: boolean;
		label: string;
		title: string;
		disabled?: boolean;
		onclick: () => void | Promise<void>;
	} = $props();
</script>

<button
	class="flex-1 rounded-lg py-2 text-sm font-medium transition-colors disabled:opacity-40 {active
		? 'bg-teal-100 text-teal-700 hover:bg-teal-200 dark:bg-teal-900/40 dark:text-teal-400 dark:hover:bg-teal-900/60'
		: 'bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700'}"
	{disabled}
	{title}
	{onclick}>{label}</button
>
