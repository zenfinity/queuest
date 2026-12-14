<script lang="ts">
	import { queueControls } from '$lib/queue-controls.svelte';
	import {
		caughtUpHiddenLabel,
		hiddenTotal,
		serviceHiddenLabel,
		watchedHiddenLabel,
		type HiddenCounts
	} from '$lib/hidden-titles';

	// Says how many titles the Watched control, the Caught up control and the
	// service filter are keeping off screen (#346, #347), and puts each one back
	// with a tap. Inline, so a caller can drop it into a line of text or give it
	// its own. The filters are the dock's own (global) state, so turning one off
	// here is the same as turning it off there. Renders nothing when nothing is
	// hidden.
	let { counts }: { counts: HiddenCounts } = $props();

	const link =
		'underline decoration-dotted underline-offset-2 hover:text-gray-700 dark:hover:text-gray-200';
</script>

{#if hiddenTotal(counts) > 0}
	<span>
		{#if counts.watched > 0}
			<button
				type="button"
				class={link}
				title={queueControls.watched === 'only' ? 'Back to your usual view' : 'Show watched titles'}
				onclick={() =>
					(queueControls.watched = queueControls.watched === 'only' ? 'hide' : 'include')}
			>
				{watchedHiddenLabel(counts.watched, queueControls.watched)}
			</button>
		{/if}
		{#if counts.watched > 0 && (counts.caughtUp > 0 || counts.service > 0)}
			<span aria-hidden="true">&nbsp;·&nbsp;</span>
		{/if}
		{#if counts.caughtUp > 0}
			<button
				type="button"
				class={link}
				title={queueControls.caughtUp === 'only'
					? 'Show every title again'
					: 'Show titles you are caught up on'}
				onclick={() =>
					(queueControls.caughtUp = queueControls.caughtUp === 'only' ? 'hide' : 'include')}
			>
				{caughtUpHiddenLabel(counts.caughtUp, queueControls.caughtUp)}
			</button>
		{/if}
		{#if counts.caughtUp > 0 && counts.service > 0}
			<span aria-hidden="true">&nbsp;·&nbsp;</span>
		{/if}
		{#if counts.service > 0}
			<button
				type="button"
				class={link}
				title="Show every title, whatever service it's on"
				onclick={() => (queueControls.serviceFilter = 'all')}
			>
				{serviceHiddenLabel(counts.service)}
			</button>
		{/if}
	</span>
{/if}
