import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { apiError } from '$lib/server/api';

/**
 * Who this session belongs to: `{ id, email }`, straight from the session
 * the hook already resolved, with no database read. The client is told its
 * email at sign-in but not its account id, and the id is what a shared item
 * keys per-member marks (and a member's color) by. Asking once and keeping
 * the answer beats working it out from a member roster per shared list, and
 * works for a device with no shared lists at all (#338). Nothing here that
 * the signed-in person doesn't already have.
 */
export const GET: RequestHandler = async ({ locals }) => {
	const user = locals.user;
	if (!user) return apiError(401, 'Sign in required');
	return json({ id: user.id, email: user.email }, { headers: { 'Cache-Control': 'no-store' } });
};
