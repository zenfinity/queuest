import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

// The Budget page is gone (#370): its viewing budget and subscribed services are
// sections of Settings now, and its suggestions are the lanes view's Start badges.
// Kept as a 301 like every other retired route (/search, /suggest, …) so old
// bookmarks and links still land somewhere useful.
export const load: PageServerLoad = () => {
	throw redirect(301, '/settings#budget');
};
