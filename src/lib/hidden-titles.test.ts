import { describe, it, expect } from 'vitest';
import { NONE_HIDDEN, hiddenTotal, serviceHiddenLabel, watchedHiddenLabel } from './hidden-titles';

describe('hidden-titles (#346)', () => {
	it('totals the causes', () => {
		expect(hiddenTotal(NONE_HIDDEN)).toBe(0);
		expect(hiddenTotal({ watched: 3, service: 2 })).toBe(5);
	});

	it('words each cause so it says why the titles are hidden', () => {
		expect(watchedHiddenLabel(3)).toBe('3 watched hidden');
		expect(serviceHiddenLabel(1)).toBe('1 hidden by service filter');
	});
});
