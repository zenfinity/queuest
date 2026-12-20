<script lang="ts">
	// Push alerts for this device (#378). Opt-in and never automatic: nothing here
	// asks the browser for permission until the "Notify this device" switch is
	// turned on, and nothing runs at all unless this is shown (Settings shows it
	// only when signed in, since a device's subscription belongs to an account).
	import { onMount } from 'svelte';
	import Switch from './Switch.svelte';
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
		type EnableFailure,
		type PushSettings,
		type PushSupport
	} from '$lib/push';

	const env = browserPushEnv();

	// What this device can do and what the server says are both needed before
	// anything is offered (#381): a switch shown on the browser's answer alone was
	// tappable while the key it subscribes with was still on its way.
	let load = $state<'loading' | 'failed' | 'ready'>('loading');
	let support = $state<PushSupport>('unsupported');
	let settings = $state<PushSettings | null>(null);
	let thisDevice = $state(false);
	let accountOn = $state(true);
	let busy = $state(false);
	let error = $state('');

	onMount(async () => {
		support = pushSupport(browserSupportEnv());
		const loaded = await loadPushSettings(env);
		if (!loaded) {
			load = 'failed';
			return;
		}
		settings = loaded;
		accountOn = loaded.enabled;
		if (support === 'ready' && loaded.configured) {
			thisDevice = await hasThisDeviceSubscribed(env);
			// Already on: say so to the server again, which mends a registration it lost.
			if (thisDevice) void refreshThisDevice(env);
		}
		load = 'ready';
	});

	// What to say when turning this device on didn't happen. `blocked` has no
	// sentence here: it swaps the control for the blocked explanation below.
	const WHY: Record<Exclude<EnableFailure, 'blocked' | 'refused' | 'failed'>, string> = {
		'not-configured': "Push alerts aren't set up on this server yet.",
		dismissed: "Notifications weren't allowed, so this device won't be alerted.",
		'no-worker': "Queuest's background worker isn't running yet. Reload the page and try again."
	};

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
			} else if (result.reason === 'blocked') {
				// Refusing the prompt is final for this site: show that, once, not both.
				support = 'blocked';
			} else if (result.reason === 'refused' || result.reason === 'failed') {
				error = result.message || 'Could not turn on alerts for this device. Try again.';
			} else {
				error = WHY[result.reason];
			}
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
</script>

<section id="notifications" class="space-y-3">
	<h2 class="section-heading">Notifications</h2>
	<p class="body-text">
		Get an alert on this device when a member of a list you own asks you to remove a title. It names
		the list, never the title or who asked, and nothing is turned on until you do it here.
	</p>

	{#if load === 'loading'}
		<p class="text-xs text-gray-500 dark:text-gray-400">Checking this device…</p>
	{:else if load === 'failed'}
		<p class="text-xs text-gray-500 dark:text-gray-400">
			Couldn't load your alert settings. Check your connection, or sign in again if your sign-in
			expired.
		</p>
	{:else if !settings?.configured}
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
			<Switch
				checked={thisDevice}
				label="Notify this device"
				disabled={busy}
				onclick={toggleDevice}
			/>
		</div>
		{#if thisDevice}
			<div class="flex items-center justify-between gap-3">
				<span class="body-text">
					Alerts for my account
					<span class="block text-xs text-gray-500 dark:text-gray-400">
						Turn off to pause every device at once. They stay signed up.
					</span>
				</span>
				<Switch
					checked={accountOn}
					label="Send alerts to my devices"
					disabled={busy}
					onclick={toggleAccount}
				/>
			</div>
		{/if}
	{/if}

	{#if error}
		<p class="text-xs text-red-500" role="alert">{error}</p>
	{/if}
</section>
