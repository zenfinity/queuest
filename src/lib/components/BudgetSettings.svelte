<script lang="ts">
	// The monthly viewing budget (#370): hours per week × weeks per month. It used
	// to be the top of the Budget page; it is a preference, so it lives in
	// Settings now, right by Cancellation Alerts, which depend on it.
	import { loadBudgetPrefs, saveBudgetPrefs } from '$lib/progress';

	// Read synchronously at init (Settings is ssr=false, so localStorage is always
	// available here) rather than in onMount — the persistence $effect below runs
	// in declaration order on mount, so if this lived in onMount instead, the
	// effect would fire first with the default 10/4 and stomp whatever was actually
	// saved before onMount ever got a chance to read it.
	const initial = loadBudgetPrefs();

	let hoursPerWeek = $state(initial.hoursPerWeek);
	let weeksPerMonth = $state(initial.weeksPerMonth);
	let budgetHours = $derived(hoursPerWeek * weeksPerMonth);

	// Saved when someone edits a number, not when the section appears: the Queue's
	// first-visit "Set your monthly viewing budget" prompt is shown only while no
	// budget has been saved, so writing the 10 h × 4 default on mount would make
	// merely opening Settings (for sync, say) skip that prompt for good. The first
	// run of the effect is that mount, so it only reads the values to track them.
	let mounted = false;
	$effect(() => {
		const hours = hoursPerWeek;
		const weeks = weeksPerMonth;
		if (!mounted) {
			mounted = true;
			return;
		}
		saveBudgetPrefs(hours, weeks);
	});
</script>

<section id="budget" class="space-y-3">
	<h2 class="section-heading">Viewing Budget</h2>
	<p class="body-text">
		Your estimated monthly watch time. Used to normalise bar widths across all views.
	</p>
	<div class="flex flex-wrap items-center gap-2 text-sm">
		<input
			type="number"
			aria-label="Hours per week"
			min="1"
			max="24"
			step="0.5"
			bind:value={hoursPerWeek}
			class="w-14 rounded-lg bg-white px-2 py-1.5 text-center text-base sm:text-sm font-medium text-gray-900 outline-none ring-1 ring-gray-300 focus:ring-orange-500 dark:bg-gray-900 dark:text-white dark:ring-gray-700 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
		/>
		<span class="text-gray-600 dark:text-gray-400">hrs ×</span>
		<input
			type="number"
			aria-label="Weeks per month"
			min="1"
			max="6"
			step="0.5"
			bind:value={weeksPerMonth}
			class="w-14 rounded-lg bg-white px-2 py-1.5 text-center text-base sm:text-sm font-medium text-gray-900 outline-none ring-1 ring-gray-300 focus:ring-orange-500 dark:bg-gray-900 dark:text-white dark:ring-gray-700 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
		/>
		<span class="text-gray-600 dark:text-gray-400">weeks =</span>
		<span class="font-semibold text-gray-900 dark:text-white">{budgetHours} hrs/month</span>
	</div>
</section>
