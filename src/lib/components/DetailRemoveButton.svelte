<script lang="ts">
	// The detail panel's Remove button. It looks and reads the same on the queue,
	// on a personal list and on a shared list; what it removes the title *from* is
	// the surface the panel was opened on, by design (a list is a curated subset of
	// the queue, so taking a title off one never touches the queue), and the label
	// doesn't spell that out.
	//
	// `armed` is the caller's, not this button's: a shared list arms on the card's
	// ✕ as well, so one title is armed in both places, and the shared list is the
	// one surface that asks (a removal there reaches every member). The queue and a
	// list never arm, so the first tap removes.
	let {
		armed = false,
		disabled = false,
		onclick
	}: {
		armed?: boolean;
		disabled?: boolean;
		onclick: () => void | Promise<void>;
	} = $props();
</script>

<button
	class="rounded-lg px-4 py-2 text-sm transition-colors disabled:opacity-40 {armed
		? 'bg-red-600 font-medium text-white hover:bg-red-700'
		: 'bg-gray-100 text-gray-500 hover:bg-red-100 hover:text-red-600 dark:bg-gray-800 dark:text-gray-400 dark:hover:bg-red-900/50 dark:hover:text-red-400'}"
	{disabled}
	{onclick}>{armed ? 'Confirm remove' : '✕ Remove'}</button
>
