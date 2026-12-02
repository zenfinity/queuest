import { describe, it, expect, beforeEach, vi } from 'vitest';

const localStorageMock = (() => {
	let store: Record<string, string> = {};
	return {
		getItem: (key: string) => store[key] || null,
		setItem: (key: string, value: string) => {
			store[key] = value;
		},
		removeItem: (key: string) => {
			delete store[key];
		},
		clear: () => {
			store = {};
		}
	};
})();

vi.stubGlobal('localStorage', localStorageMock);

const {
	getQueueColors,
	setQueueColor,
	renameCollectionColor,
	deleteCollectionColor,
	sharedListColor,
	getOrAssignColor,
	memberColor,
	MEMBER_COLOR_COUNT
} = await import('./queue-colors');

beforeEach(() => {
	localStorageMock.clear();
});

describe('queue-colors', () => {
	describe('renameCollectionColor', () => {
		it('moves the color entry from old name to new name', () => {
			setQueueColor('Action', '#ef4444');
			setQueueColor('Drama', '#3b82f6');

			renameCollectionColor('Action', 'Action Movies');

			const colors = getQueueColors();
			expect(colors['Action Movies']).toBe('#ef4444');
			expect(colors['Action']).toBeUndefined();
			expect(colors['Drama']).toBe('#3b82f6');
		});

		it('does nothing if the source name does not exist', () => {
			setQueueColor('Drama', '#3b82f6');

			renameCollectionColor('Action', 'Action Movies');

			const colors = getQueueColors();
			expect(colors['Action']).toBeUndefined();
			expect(colors['Action Movies']).toBeUndefined();
			expect(colors['Drama']).toBe('#3b82f6');
		});

		it('handles localStorage errors gracefully', () => {
			const setItemSpy = vi.spyOn(localStorageMock, 'setItem').mockImplementation(() => {
				throw new Error('storage full');
			});

			expect(() => {
				renameCollectionColor('Action', 'Action Movies');
			}).not.toThrow();

			setItemSpy.mockRestore();
		});
	});

	describe('deleteCollectionColor', () => {
		it('removes the color entry for a collection', () => {
			setQueueColor('Action', '#ef4444');
			setQueueColor('Drama', '#3b82f6');

			deleteCollectionColor('Action');

			const colors = getQueueColors();
			expect(colors['Action']).toBeUndefined();
			expect(colors['Drama']).toBe('#3b82f6');
		});

		it('does nothing if the collection does not exist', () => {
			setQueueColor('Drama', '#3b82f6');

			deleteCollectionColor('Action');

			const colors = getQueueColors();
			expect(colors['Action']).toBeUndefined();
			expect(colors['Drama']).toBe('#3b82f6');
		});

		it('handles localStorage errors gracefully', () => {
			const setItemSpy = vi.spyOn(localStorageMock, 'setItem').mockImplementation(() => {
				throw new Error('storage full');
			});

			expect(() => {
				deleteCollectionColor('Action');
			}).not.toThrow();

			setItemSpy.mockRestore();
		});
	});

	describe('sharedListColor (#237)', () => {
		it('uses the stored override when one is set', () => {
			expect(sharedListColor({ id: 'coll-1', color: '#22c55e' })).toBe('#22c55e');
		});

		it('falls back to a deterministic hash of the id when unset', () => {
			const a = sharedListColor({ id: 'coll-1', color: null });
			const b = sharedListColor({ id: 'coll-1', color: null });
			expect(a).toBe(b);
			expect(a).toMatch(/^#[0-9a-f]{6}$/);
		});

		it('is not read from or written to localStorage', () => {
			const setItemSpy = vi.spyOn(localStorageMock, 'setItem');
			sharedListColor({ id: 'coll-2', color: null });
			expect(setItemSpy).not.toHaveBeenCalled();
			setItemSpy.mockRestore();
		});
	});
});

describe('memberColor (#338)', () => {
	const LIST_PALETTE = [
		'#ef4444',
		'#f97316',
		'#eab308',
		'#22c55e',
		'#06b6d4',
		'#3b82f6',
		'#8b5cf6',
		'#ec4899'
	];
	const ids = [
		'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
		'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
		'u1',
		'u2',
		'someone'
	];

	it('is a theme-following CSS variable, one of the eight member colors', () => {
		for (const id of ids) expect(memberColor(id)).toMatch(/^var\(--member-[0-7]\)$/);
		expect(MEMBER_COLOR_COUNT).toBe(8);
	});

	it('is stable for an account and spreads accounts across the palette', () => {
		expect(memberColor('someone')).toBe(memberColor('someone'));
		const many = new Set(Array.from({ length: 60 }, (_, i) => memberColor(`account-${i}`)));
		expect(many.size).toBeGreaterThan(4);
	});

	it('keeps the same hue order as the list palette, so a member’s hue did not move', () => {
		// The same hash picks the same slot in both palettes; only the shades changed.
		for (const id of ids) {
			const listSlot = LIST_PALETTE.indexOf(getOrAssignColor(id));
			expect(memberColor(id)).toBe(`var(--member-${listSlot})`);
		}
	});
});
