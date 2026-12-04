import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getTitleBasics } from '$lib/tmdb';
import { hydrateSearchResult } from '$lib/server/search-hydrate';
import { env } from '$env/dynamic/private';
import { apiError, checkSameOrigin } from '$lib/server/api';
import { checkRateLimit } from '$lib/server/rate-limit';

// Hydrating a title is three TMDB calls, so this is limited like "More results".
const RATE_LIMIT = { max: 20, windowSeconds: 60 };

/**
 * One title by TMDB id, hydrated like a search result (#345). Search can't do
 * this: it finds titles by their words, and an activity entry that is putting a
 * removed title back on a shared list only has the id.
 */
export const GET: RequestHandler = async ({ url, request, getClientAddress }) => {
	const originError = checkSameOrigin(request);
	if (originError) return originError;

	const type = url.searchParams.get('type');
	const idParam = url.searchParams.get('id') ?? '';
	const id = /^\d{1,9}$/.test(idParam) ? Number(idParam) : NaN;
	if ((type !== 'movie' && type !== 'tv') || !Number.isInteger(id) || id <= 0) {
		return apiError(400, 'Invalid title');
	}

	const apiKey = env.TMDB_API_KEY;
	if (!apiKey) return apiError(503, 'Search not configured');

	const allowed = await checkRateLimit(
		`title:${getClientAddress()}`,
		RATE_LIMIT.max,
		RATE_LIMIT.windowSeconds
	);
	if (!allowed) return apiError(429, 'Too many requests');

	try {
		const basics = await getTitleBasics(id, type, apiKey);
		if (!basics) return apiError(404, 'Title not found');
		return json(await hydrateSearchResult(basics, apiKey));
	} catch {
		return apiError(502, 'Could not reach TMDB. Please try again.');
	}
};
