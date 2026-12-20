<script lang="ts">
	// The on/off switch used in Settings (#382): the track and thumb markup was
	// copied into three places (two in NotificationSettings, one for cancellation
	// alerts). The label is the accessible name, so each caller keeps its own
	// visible text next to it.
	let {
		checked,
		label,
		disabled = false,
		onclick
	}: {
		checked: boolean;
		label: string;
		disabled?: boolean;
		onclick: () => void;
	} = $props();
</script>

<button
	role="switch"
	aria-checked={checked}
	aria-label={label}
	{disabled}
	{onclick}
	class="relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 {checked
		? 'bg-orange-500'
		: 'bg-gray-200 dark:bg-gray-700'}"
>
	<span
		class="inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform {checked
			? 'translate-x-6'
			: 'translate-x-1'}"
	></span>
</button>
