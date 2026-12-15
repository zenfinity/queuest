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
	//
	// On a shared list a member can't remove a title, only ask the owner to (#376):
	// the button is the same, and the sentence the panel shows above it says what
	// the confirming tap will do. `armedLabel` is only for that case, where "Confirm
	// remove" would promise something the tap doesn't do.
	let {
		armed = false,
		armedLabel = 'Confirm remove',
		disabled = false,
		onclick
	}: {
		armed?: boolean;
		armedLabel?: string;
		disabled?: boolean;
		onclick: () => void | Promise<void>;
	} = $props();
</script>

<button
	class="rounded-lg px-4 py-2 text-sm transition-colors disabled:opacity-40 {armed
		? 'bg-red-600 font-medium text-white hover:bg-red-700'
		: 'bg-gray-100 text-gray-500 hover:bg-red-100 hover:text-red-600 dark:bg-gray-800 dark:text-gray-400 dark:hover:bg-red-900/50 dark:hover:text-red-400'}"
	{disabled}
	{onclick}>{armed ? armedLabel : '✕ Remove'}</button
>
