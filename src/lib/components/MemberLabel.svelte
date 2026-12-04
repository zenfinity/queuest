<script lang="ts">
	import { memberColor } from '$lib/queue-colors';

	// A member as the list shows them (#350): their email in their own color, the
	// same one as their drag handles, so the member list doubles as the key to who
	// added what, with their role in gray beside it.
	let { userId, email, role }: { userId: string; email: string; role: 'owner' | 'member' } =
		$props();
</script>

<span class="min-w-0 truncate">
	<span class="font-medium" style="color:{memberColor(userId)}">{email}</span>
	<span class="text-gray-400 dark:text-gray-500">{role}</span>
</span>
