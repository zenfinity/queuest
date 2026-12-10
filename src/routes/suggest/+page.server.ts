import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

// Suggest moved into a section on /budget (#159), and /budget is gone too
// (#370): the lanes view on the Queue is what shows which services are worth
// starting now. Same pattern as the earlier /search → /add redirect (#57).
export const load: PageServerLoad = () => {
	throw redirect(301, '/app');
};
