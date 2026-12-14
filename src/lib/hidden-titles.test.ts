import { describe, it, expect } from 'vitest';
import {
	NONE_HIDDEN,
	caughtUpHiddenLabel,
	hiddenTotal,
	serviceHiddenLabel,
	watchedHiddenLabel
} from './hidden-titles';

describe('hidden-titles (#346)', () => {
	it('totals the causes', () => {
		expect(hiddenTotal(NONE_HIDDEN)).toBe(0);
		expect(hiddenTotal({ watched: 3, caughtUp: 4, service: 2 })).toBe(9);
	});

	it('words each cause so it says why the titles are hidden', () => {
		expect(watchedHiddenLabel(3, 'hide')).toBe('3 watched hidden');
		expect(serviceHiddenLabel(1)).toBe('1 hidden by service filter');
	});

	it('words watched titles by what the control is doing', () => {
		expect(watchedHiddenLabel(2, 'include')).toBe('2 watched hidden');
		expect(watchedHiddenLabel(5, 'only')).toBe('5 not watched hidden');
	});

	it('words caught-up titles by what the control is doing (#347)', () => {
		expect(caughtUpHiddenLabel(2, 'hide')).toBe('2 caught up hidden');
		expect(caughtUpHiddenLabel(5, 'only')).toBe('5 not caught up hidden');
	});
});
