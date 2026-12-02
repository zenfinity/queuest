<script lang="ts">
	import { dragHandle } from 'svelte-dnd-action';

	// Shared handle for every drag-to-reorder surface (Grid, List, and —
	// from #phase-3 — shared lists) so they read as one interaction language
	// instead of three independently-styled ones. `card` is a full-width bar
	// at the very bottom of the card, below the Watched/Remove row (Grid);
	// `row` is the leading element of a list row (List). Both keep the same
	// ⠿ glyph every surface already used.
	//
	// `color` (#338) says whose this card is: the member who added a shared title,
	// or you on the queue and personal lists. It colors the ⠿ and one thin line
	// where the handle meets the content — a 1px top edge on a card's bar, a
	// short 1px rule after the glyph in a row — and leaves the handle's gray
	// background alone. Without one (sync off, no account id yet) it stays the
	// plain gray ⠿ it always was, with no line.
	let {
		variant,
		label,
		color = null,
		title
	}: { variant: 'card' | 'row'; label: string; color?: string | null; title?: string } = $props();
</script>

<!-- svelte-dnd-action's dragHandle action makes this a real role="button"
     tabindex="0" element unconditionally (its own keyboard mode — pick up
     with space/enter, move with arrow keys, drop with space/enter), so it's
     given a proper label rather than hidden. The role/tabindex/keydown
     handling the linter wants are all supplied at runtime by the action,
     invisible to static analysis. -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	use:dragHandle
	aria-label="Drag to reorder {label}"
	{title}
	onclick={(e) => e.stopPropagation()}
	class={variant === 'card'
		? `flex h-6 w-full touch-none cursor-grab items-center justify-center rounded-b-xl bg-gray-100 tracking-[0.4em] select-none active:cursor-grabbing dark:bg-gray-800 ${color ? 'text-base leading-none' : 'text-xs text-gray-400 dark:text-gray-500 dark:hover:text-gray-300'}`
		: `relative flex h-8 w-5 shrink-0 touch-none cursor-grab items-center justify-center rounded select-none active:cursor-grabbing ${color ? '' : 'text-gray-400 dark:text-gray-500 dark:hover:text-gray-300'}`}
	style={color
		? variant === 'card'
			? `color: ${color}; border-top: 1px solid ${color}`
			: `color: ${color}`
		: undefined}
>
	⠿
	{#if color && variant === 'row'}
		<span
			aria-hidden="true"
			class="pointer-events-none absolute top-1 right-0 bottom-1 w-px"
			style="background: {color}"
		></span>
	{/if}
</div>
