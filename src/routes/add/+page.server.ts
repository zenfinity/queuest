import type { PageServerLoad } from './$types';
import type { SearchResult } from '$lib/types';
import {
	searchMulti,
	searchPerson,
	getPersonCombinedCredits,
	SEARCH_RESULTS_CAP
} from '$lib/tmdb';
import { env } from '$env/dynamic/private';
import { hydrateSearchResult } from '$lib/server/search-hydrate';

// How many of a matched person's credits to hydrate — each one costs the same
// two TMDB calls a title search result does, so this is capped well below
// what combined_credits can return for a prolific actor/director (#62).
const PERSON_CREDITS_CAP = 6;
// TMDB's person search returns loose name matches, not just close ones — a
// low-popularity hit is more likely noise than something worth surfacing as
// "titles with this person" above the actual search results. Heuristic, not
// exact science; tune against real queries if it proves wrong in practice.
const MIN_PERSON_POPULARITY = 5;

export interface PersonResults {
	name: string;
	results: SearchResult[];
}

const hydrate = hydrateSearchResult;

export const load: PageServerLoad = async ({ url }) => {
	const query = url.searchParams.get('q')?.trim() ?? '';
	if (!query)
		return { results: [] as SearchResult[], query: '', error: null, person: null, hasMore: false };

	const apiKey = env.TMDB_API_KEY;
	if (!apiKey) {
		return {
			results: [] as SearchResult[],
			query,
			error: 'Search not configured',
			person: null as PersonResults | null,
			hasMore: false
		};
	}

	try {
		const [raw, personMatch] = await Promise.all([
			searchMulti(query, apiKey),
			searchPerson(query, apiKey)
		]);

		const results = await Promise.all(
			raw.slice(0, SEARCH_RESULTS_CAP).map((item) => hydrate(item, apiKey))
		);

		let person: PersonResults | null = null;
		if (personMatch && personMatch.popularity >= MIN_PERSON_POPULARITY) {
			const credits = await getPersonCombinedCredits(personMatch.id, apiKey, PERSON_CREDITS_CAP);
			if (credits.length > 0) {
				const personResults = await Promise.all(credits.map((item) => hydrate(item, apiKey)));
				person = { name: personMatch.name, results: personResults };
			}
		}

		// More than one screenful matched: "More results" (#319) can fetch the rest.
		return { results, query, error: null, person, hasMore: raw.length > SEARCH_RESULTS_CAP };
	} catch {
		// Never let a TMDB hiccup take down the whole page — surface it inline with a retry instead.
		return {
			results: [] as SearchResult[],
			query,
			error: 'Could not reach TMDB. Please try again.',
			person: null as PersonResults | null,
			hasMore: false
		};
	}
};
