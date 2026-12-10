<script lang="ts">
	// Which streaming services you pay for (#370). It used to be the middle of the
	// Budget page; it is a preference, so it lives in Settings now. The Queue's
	// lanes view reads it to say Keep, Start or Cancel on each service, and the
	// cancellation alerts read it to know what you could cancel.
	import { onMount } from 'svelte';
	import { getAll, getServices, toggleService } from '$lib/db';
	import { services, setSubscribedIds } from '$lib/services.svelte';
	import { TMDB_IMG } from '$lib/tmdb';
	import { aggregateByProvider } from '$lib/progress';
	import type { Provider } from '$lib/types';

	let queueProviders = $state<Provider[]>([]);
	let majorProviders = $state<Provider[]>([]);
	let loaded = $state(false);
	let toggleError = $state('');

	let subscribedIds = $derived(services.ids);

	async function handleToggle(provider: Provider) {
		const id = provider.provider_id;
		const wasSubscribed = services.ids.has(id);
		toggleError = '';
		if (wasSubscribed) services.ids.delete(id);
		else services.ids.add(id);
		try {
			await toggleService(provider);
		} catch (e) {
			// Roll back the optimistic update
			if (wasSubscribed) services.ids.add(id);
			else services.ids.delete(id);
			toggleError =
				e instanceof Error ? e.message : 'Could not save. Check browser storage settings.';
		}
	}

	onMount(async () => {
		const [items, svcs] = await Promise.all([getAll(), getServices()]);
		setSubscribedIds(new Set(svcs.map((s) => s.provider_id)));

		queueProviders = aggregateByProvider(items)
			.map((p): Provider => ({
				provider_id: p.provider_id,
				provider_name: p.provider_name,
				logo_path: p.logo_path
			}))
			.sort((a, b) => a.provider_name.localeCompare(b.provider_name));

		// Fetch majors when the queue has no providers of its own to offer — an
		// empty queue (new account, or everything's been removed) shouldn't leave
		// this section with nothing to toggle.
		if (queueProviders.length === 0) {
			try {
				const res = await fetch('/api/major-providers');
				if (res.ok) majorProviders = await res.json();
			} catch {
				// Best-effort fetch; the section works without them
			}
		}

		loaded = true;
	});
</script>

<section id="services" class="space-y-3">
	<h2 class="section-heading">Subscribed Services</h2>
	<p class="body-text">
		Mark which streaming services you subscribe to. The Gantt view uses this to label each service
		Keep, Start or Cancel, and cancellation alerts use it to know what you could pause.
	</p>

	{#if !loaded}
		<p class="text-sm text-gray-400 dark:text-gray-600">Loading…</p>
	{:else}
		{@const providers = queueProviders.length > 0 ? queueProviders : majorProviders}
		{#if providers.length === 0}
			<p class="text-sm text-gray-400 dark:text-gray-600">
				{#if queueProviders.length === 0 && !majorProviders.length}
					Add titles to your queue and their streaming services will appear here.
				{/if}
			</p>
		{:else}
			<div class="flex flex-wrap gap-3">
				{#each providers as provider (provider.provider_id)}
					<button
						onclick={() => handleToggle(provider)}
						aria-pressed={subscribedIds.has(provider.provider_id)}
						style:border-color={subscribedIds.has(provider.provider_id) ? '#22c55e' : 'transparent'}
						style:border-style="solid"
						class="flex items-center gap-2 rounded-xl border-2 px-3 py-2.5 text-sm font-medium transition-colors
							{subscribedIds.has(provider.provider_id)
							? 'bg-white dark:bg-gray-900'
							: 'bg-gray-100 text-gray-500 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-400 dark:hover:bg-gray-700'}"
					>
						<img
							src="{TMDB_IMG}/original{provider.logo_path}"
							alt=""
							class="h-6 w-6 rounded-md object-cover"
						/>
						<span
							class={subscribedIds.has(provider.provider_id) ? 'text-gray-900 dark:text-white' : ''}
							>{provider.provider_name}</span
						>
					</button>
				{/each}
			</div>
			<p class="text-xs text-gray-400 dark:text-gray-500">
				{subscribedIds.size} service{subscribedIds.size === 1 ? '' : 's'} selected
			</p>
			{#if toggleError}
				<p class="text-xs text-red-500">{toggleError}</p>
			{/if}
		{/if}
	{/if}
</section>
