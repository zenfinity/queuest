import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { SearchResult } from '$lib/types';
import { searchMultiPage, SEARCH_RESULTS_CAP } from '$lib/tmdb';
import { hydrateSearchResult } from '$lib/server/search-hydrate';
import { env } from '$env/dynamic/private';
import { apiError, checkSameOrigin } from '$lib/server/api';
import { checkRateLimit } from '$lib/server/rate-limit';

// Each result costs two more TMDB calls to hydrate (providers + runtime), so a
// "More results" tap is the expensive kind of request — keep it well under the
// keystroke-suggestion limit.
const RATE_LIMIT = { max: 20, windowSeconds: 60 };
// Nobody scrolls this far; it just bounds what a hand-built URL can ask for.
const MAX_OFFSET = 100;

/**
 * The next screenful of the Add page's search (#319): `offset` titles in, one
 * page worth (SEARCH_RESULTS_CAP) of them, hydrated the same way the first
 * screenful is. The client appends them under what it already shows.
 */
export const GET: RequestHandler = async ({ url, request, getClientAddress }) => {
	const originError = checkSameOrigin(request);
	if (originError) return originError;

	const query = url.searchParams.get('q')?.trim() ?? '';
	if (!query) return json({ results: [] as SearchResult[], hasMore: false });

	const offset = Number(url.searchParams.get('offset') ?? '0');
	if (!Number.isInteger(offset) || offset < 0 || offset > MAX_OFFSET) {
		return apiError(400, 'Invalid offset');
	}

	const apiKey = env.TMDB_API_KEY;
	if (!apiKey) return apiError(503, 'Search not configured');

	const allowed = await checkRateLimit(
		`search-more:${getClientAddress()}`,
		RATE_LIMIT.max,
		RATE_LIMIT.windowSeconds
	);
	if (!allowed) return apiError(429, 'Too many requests');

	try {
		const page = await searchMultiPage(query, apiKey, offset, SEARCH_RESULTS_CAP);
		const results = await Promise.all(
			page.results.map((item) => hydrateSearchResult(item, apiKey))
		);
		return json({ results, hasMore: page.hasMore });
	} catch {
		return apiError(502, 'Could not reach TMDB. Please try again.');
	}
};
