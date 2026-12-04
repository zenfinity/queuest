import type { SearchResult } from '$lib/types';
import { hydrateMedia } from '$lib/tmdb';

/**
 * Turns a raw TMDB search hit into the SearchResult the Add page renders —
 * adds providers and runtime (two more TMDB calls). Shared by the Add page's
 * own load and the "More results" endpoint (#319) so a title looks identical
 * whichever way it arrived.
 */
export async function hydrateSearchResult(
	item: Record<string, unknown>,
	apiKey: string
): Promise<SearchResult> {
	const id = item.id as number;
	const mediaType = item.media_type as 'movie' | 'tv';
	const media = await hydrateMedia(id, mediaType, apiKey);
	const dateStr = (item.release_date ?? item.first_air_date ?? '') as string;
	return {
		id,
		media_type: mediaType,
		title: (item.title ?? item.name) as string,
		poster_path: (item.poster_path as string) ?? null,
		overview: (item.overview as string) ?? '',
		year: dateStr.slice(0, 4) || null,
		...media
	};
}
