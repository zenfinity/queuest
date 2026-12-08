<script lang="ts">
	// A one-time prompt to download a backup (#258), shown once a queue holds real
	// investment and this device has never made one. The recovery story is built
	// carefully at signup and then never mentioned again, yet nobody loses a code
	// the day they get it: they lose it a year later. The Settings line says when
	// the last backup was; this is the nudge that gets someone there.
	//
	// It is retired for good by dismissing it, and by making a backup (which is
	// what removes the reason for it). It is not on a timer and does not come back.
	import { resolve } from '$app/paths';

	let {
		show = false,
		count = 0,
		syncEnabled = false,
		onDismiss
	}: { show?: boolean; count?: number; syncEnabled?: boolean; onDismiss: () => void } = $props();
</script>

{#if show}
	<div
		role="region"
		aria-label="Back up your queue"
		class="flex items-start gap-3 rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 dark:border-gray-800 dark:bg-gray-900"
	>
		<p class="min-w-0 flex-1 text-sm leading-relaxed text-gray-700 dark:text-gray-300">
			{#if syncEnabled}
				Your queue is encrypted in your account, but if you ever lose your passphrase and your
				recovery code, nobody can get it back, not even us. A backup file depends on neither.
			{:else}
				Your {count} title{count === 1 ? '' : 's'} live only in this browser. Clearing site data or losing
				this device would lose them, and a backup file is the only other copy.
			{/if}
			<a
				href={resolve('/settings#export')}
				class="whitespace-nowrap font-medium text-orange-600 hover:underline dark:text-orange-400"
				>Back up now</a
			>
		</p>
		<button
			onclick={onDismiss}
			aria-label="Dismiss backup reminder"
			class="shrink-0 text-gray-400 transition-colors hover:text-gray-600 dark:hover:text-gray-200"
		>
			<svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
				<path
					stroke-linecap="round"
					stroke-linejoin="round"
					stroke-width="2"
					d="M6 18L18 6M6 6l12 12"
				/>
			</svg>
		</button>
	</div>
{/if}
