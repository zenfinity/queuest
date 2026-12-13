import { describe, it, expect } from 'vitest';
import { titleIds } from './title-ids';

describe('titleIds', () => {
	it('gives a movie its TMDB id, named for the kind, and its IMDb id', () => {
		expect(titleIds({ media_type: 'movie', tmdb_id: 603, imdb_id: 'tt0133093' })).toEqual([
			{ key: 'tmdb', label: 'TMDB movie', value: '603' },
			{ key: 'imdb', label: 'IMDb', value: 'tt0133093' }
		]);
	});

	it('names the kind for a show, since a movie and a show can share a TMDB number', () => {
		const [tmdb] = titleIds({ media_type: 'tv', tmdb_id: 603, imdb_id: null });
		expect(tmdb).toEqual({ key: 'tmdb', label: 'TMDB TV', value: '603' });
	});

	it('copies the bare id, with no label or URL around it', () => {
		const ids = titleIds({ media_type: 'tv', tmdb_id: 1396, imdb_id: 'tt0903747' });
		expect(ids.map((i) => i.value)).toEqual(['1396', 'tt0903747']);
	});

	it('leaves out an IMDb id the title does not have', () => {
		for (const imdb_id of [undefined, null, '', '   ']) {
			expect(titleIds({ media_type: 'movie', tmdb_id: 10, imdb_id }).map((i) => i.key)).toEqual([
				'tmdb'
			]);
		}
	});

	it('leaves out a TMDB id that is not a real one, and is empty when neither exists', () => {
		for (const tmdb_id of [undefined, null, 0, -4, 1.5, Number.NaN]) {
			expect(titleIds({ media_type: 'movie', tmdb_id, imdb_id: 'tt1' }).map((i) => i.key)).toEqual([
				'imdb'
			]);
		}
		expect(titleIds({ media_type: 'movie' })).toEqual([]);
	});

	it('trims stray whitespace from the IMDb id it copies', () => {
		expect(titleIds({ media_type: 'movie', imdb_id: ' tt0133093\n' })[0].value).toBe('tt0133093');
	});
});
