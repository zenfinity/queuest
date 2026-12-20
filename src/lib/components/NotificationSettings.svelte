<script lang="ts">
	// Push alerts for this device (#378). Opt-in and never automatic: nothing here
	// asks the browser for permission until the "Notify this device" switch is
	// turned on, and nothing runs at all unless this is shown (Settings shows it
	// only when signed in, since a device's subscription belongs to an account).
	import { onMount } from 'svelte';
	import {
		browserPushEnv,
		browserSupportEnv,
		disableThisDevice,
		enableThisDevice,
		hasThisDeviceSubscribed,
		loadPushSettings,
		pushSupport,
		refreshThisDevice,
		setAccountAlerts,
		type PushSettings,
		type PushSupport
	} from '$lib/push';

	const env = browserPushEnv();

	let support = $state<PushSupport | 'loading'>('loading');
	let settings = $state<PushSettings | null>(null);
	let loadFailed = $state(false);
	let thisDevice = $state(false);
	let accountOn = $state(true);
	let busy = $state(false);
	let error = $state('');

	onMount(async () => {
		support = pushSupport(browserSupportEnv());
		settings = await loadPushSettings(env);
		if (!settings) {
			loadFailed = true;
			return;
		}
		accountOn = settings.enabled;
		if (support === 'ready' && settings.configured) {
			thisDevice = await hasThisDeviceSubscribed(env);
			// Already on: say so to the server again, which mends a registration it lost.
			if (thisDevice) void refreshThisDevice(env);
		}
	});

	async function toggleDevice() {
		if (busy) return;
		busy = true;
		error = '';
		try {
			if (thisDevice) {
				await disableThisDevice(env);
				thisDevice = false;
				return;
			}
			// The first thing this does is ask the browser for permission, so it has
			// to be called straight from the tap, with nothing awaited before it.
			const result = await enableThisDevice(env, settings?.publicKey ?? null);
			if (result.ok) {
				thisDevice = true;
			} else {
				error = result.error;
			}
			// Refusing the prompt is final for this site: show that, once, not both.
			support = pushSupport(browserSupportEnv());
			if (support === 'blocked') error = '';
		} finally {
			busy = false;
		}
	}

	async function toggleAccount() {
		if (busy) return;
		busy = true;
		error = '';
		const next = !accountOn;
		const result = await setAccountAlerts(env, next);
		if (result.ok) accountOn = next;
		else error = result.error;
		busy = false;
	}

	const track =
		'relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50';
</script>

<section id="notifications" class="space-y-3">
	<h2 class="section-heading">Notifications</h2>
	<p class="body-text">
		Get an alert on this device when a member of a list you own asks you to remove a title. It names
		the list, never the title or who asked, and nothing is turned on until you do it here.
	</p>

	{#if support === 'loading'}
		<p class="text-xs text-gray-500 dark:text-gray-400">Checking this device…</p>
	{:else if loadFailed}
		<p class="text-xs text-gray-500 dark:text-gray-400">
			Couldn't load your alert settings. Check your connection, or sign in again if your sign-in
			expired.
		</p>
	{:else if settings && !settings.configured}
		<p class="text-xs text-gray-500 dark:text-gray-400">Alerts aren't set up on this server yet.</p>
	{:else if support === 'ios-home-screen'}
		<div
			class="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-300"
		>
			On iPhone and iPad, alerts only reach an app that is on your Home Screen (iOS 16.4 or later).
			In Safari, tap Share, then Add to Home Screen. Open Queuest from there and turn this on.
		</div>
	{:else if support === 'unsupported'}
		<p class="text-xs text-gray-500 dark:text-gray-400">
			This browser can't receive push alerts. On iPhone and iPad that needs iOS 16.4 or later, with
			Queuest on the Home Screen.
		</p>
	{:else if support === 'blocked'}
		<p class="text-xs text-gray-500 dark:text-gray-400">
			Notifications are blocked for Queuest in this browser. Allow them in the browser's site
			settings, then reload this page.
		</p>
	{:else}
		<div class="flex items-center justify-between gap-3">
			<span class="body-text">Notify this device</span>
			<button
				role="switch"
				aria-checked={thisDevice}
				aria-label="Notify this device"
				disabled={busy}
				onclick={toggleDevice}
				class="{track} {thisDevice ? 'bg-orange-500' : 'bg-gray-200 dark:bg-gray-700'}"
			>
				<span
					class="inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform {thisDevice
						? 'translate-x-6'
						: 'translate-x-1'}"
				></span>
			</button>
		</div>
		{#if thisDevice}
			<div class="flex items-center justify-between gap-3">
				<span class="body-text">
					Alerts for my account
					<span class="block text-xs text-gray-500 dark:text-gray-400">
						Turn off to pause every device at once. They stay signed up.
					</span>
				</span>
				<button
					role="switch"
					aria-checked={accountOn}
					aria-label="Send alerts to my devices"
					disabled={busy}
					onclick={toggleAccount}
					class="{track} {accountOn ? 'bg-orange-500' : 'bg-gray-200 dark:bg-gray-700'}"
				>
					<span
						class="inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform {accountOn
							? 'translate-x-6'
							: 'translate-x-1'}"
					></span>
				</button>
			</div>
		{/if}
	{/if}

	{#if error}
		<p class="text-xs text-red-500" role="alert">{error}</p>
	{/if}
</section>
