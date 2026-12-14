// The IDs a title is known by, for the detail panel's "IDs" section: what you
// paste into another tool (a media manager, a spreadsheet, a bug report) to say
// exactly which title you mean. Title and year are not enough: remakes, and a
// show and a film with the same name, share both.

export interface TitleId {
	/** Stable key for the row, and for which one was just copied. */
	key: 'tmdb' | 'imdb';
	/** What the row calls itself. TMDB numbers are only unique within a kind (a
	 * movie and a show can share one), so the kind is part of the name. */
	label: string;
	/** What copying puts on the clipboard: the bare id, nothing around it. */
	value: string;
}

export function titleIds(item: {
	media_type: 'movie' | 'tv';
	tmdb_id?: number | null;
	imdb_id?: string | null;
}): TitleId[] {
	const ids: TitleId[] = [];
	// TMDB ids start at 1; anything else is "not known", not an id to copy.
	if (typeof item.tmdb_id === 'number' && Number.isInteger(item.tmdb_id) && item.tmdb_id > 0) {
		ids.push({
			key: 'tmdb',
			label: `TMDB ${item.media_type === 'movie' ? 'movie' : 'TV'}`,
			value: String(item.tmdb_id)
		});
	}
	// Absent on a title added before it was kept, and TMDB has none for some.
	const imdb = item.imdb_id?.trim();
	if (imdb) ids.push({ key: 'imdb', label: 'IMDb', value: imdb });
	return ids;
}
