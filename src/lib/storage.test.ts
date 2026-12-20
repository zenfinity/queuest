import { describe, it, expect, vi, afterEach } from 'vitest';
import { readString } from './storage';

function stubStorage(values: Record<string, string>) {
	vi.stubGlobal('localStorage', { getItem: (k: string) => values[k] ?? null });
}

afterEach(() => vi.unstubAllGlobals());

describe('readString', () => {
	it('is what was stored', () => {
		stubStorage({ 'sq:sort': 'title' });
		expect(readString('sq:sort', 'added')).toBe('title');
	});

	it('is the fallback when nothing is stored', () => {
		stubStorage({});
		expect(readString('sq:sort', 'added')).toBe('added');
	});

	it('is the fallback when storage cannot be read (private mode, no storage at all)', () => {
		vi.stubGlobal('localStorage', {
			getItem: () => {
				throw new Error('SecurityError');
			}
		});
		expect(readString('sq:view', 'grid')).toBe('grid');
		vi.stubGlobal('localStorage', undefined);
		expect(readString('sq:view', 'grid')).toBe('grid');
	});

	it('does not check the value against the type: an empty string is a value, not a miss', () => {
		stubStorage({ 'sq:view': '' });
		expect(readString('sq:view', 'grid')).toBe('');
	});
});
