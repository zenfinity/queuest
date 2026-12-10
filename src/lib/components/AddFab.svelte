<script lang="ts">
	// "+ Add" (#371). Add is an action, not a place, so it is not a tab: it is an
	// extended floating action button in the Material style (a tall pill, the brand
	// colour, a shadow, a plus and a word) pinned to the bottom-right corner.
	//
	// Below `lg` the filter dock floats at the bottom centre (see QueueDock), and on a
	// phone the two would overlap if they shared a row, so the button sits above it,
	// at the same height whether or not the dock is showing so it never jumps when
	// the queue finishes loading. From `lg` the dock lives in the top bar and the
	// button takes the standard bottom-right spot.
	//
	// z-40 keeps it under the dock's popover, the details panel and the drag bar
	// (z-50 and up): anything that opens over the page covers it rather than the
	// other way round. It is a real link, so it opens in a new tab, shows its address
	// on hover and reads as "Add" to a screen reader (the plus is decoration).
	import { resolve } from '$app/paths';
</script>

<a
	href={resolve('/add')}
	data-add-fab
	class="fixed right-4 bottom-20 z-40 flex h-14 items-center gap-2 rounded-2xl bg-orange-500 pr-5 pl-4 text-base font-semibold text-white shadow-lg shadow-black/25 transition-[background-color,box-shadow,transform] hover:bg-orange-600 hover:shadow-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500 active:scale-95 lg:right-6 lg:bottom-6"
>
	<svg aria-hidden="true" class="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
		<path
			d="M10 3a1 1 0 0 1 1 1v5h5a1 1 0 1 1 0 2h-5v5a1 1 0 1 1-2 0v-5H4a1 1 0 1 1 0-2h5V4a1 1 0 0 1 1-1Z"
		/>
	</svg>
	Add
</a>
