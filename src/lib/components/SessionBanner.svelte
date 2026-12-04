<script lang="ts">
	// Shown whenever the server has stopped accepting this device's sign-in
	// (#320). Sync and the shared lists both need the session; before this, a
	// dead one looked like "no shared lists" and the only trace was an error in
	// Settings. Local data is untouched, so the wording says what's paused and
	// where to fix it.
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { onSyncStatusChange } from '$lib/sync';

	let expired = $state(false);

	onMount(() => onSyncStatusChange((s) => (expired = s.sessionExpired)));
</script>

{#if expired && page.url.pathname !== '/settings'}
	<div
		role="alert"
		class="border-b border-amber-300 bg-amber-50 px-3 py-2 text-center text-sm text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200"
	>
		Your sign-in expired, so sync and shared lists are paused. Your saved titles are safe on this
		device.
		<a
			href={resolve('/settings#sync')}
			class="ml-1 font-medium text-orange-600 underline hover:text-orange-500 dark:text-orange-400"
		>
			Sign in again
		</a>
	</div>
{/if}
