import { describe, it, expect, beforeEach, vi } from 'vitest';
import { getLastExport, markExported, describeLastBackup, STALE_AFTER_DAYS } from './backup-status';

const store = new Map<string, string>();
beforeEach(() => {
	store.clear();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => store.get(k) ?? null,
		setItem: (k: string, v: string) => void store.set(k, v)
	});
});

const NOW = new Date('2026-12-02T12:00:00.000Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

describe('last backup storage', () => {
	it('is null until something has been exported', () => {
		expect(getLastExport()).toBeNull();
	});

	it('remembers the time of the last export', () => {
		markExported(NOW);
		expect(getLastExport()).toBe(NOW.toISOString());
	});

	it('ignores a garbled stored value rather than showing nonsense', () => {
		store.set('sq:last-export', 'not-a-date');
		expect(getLastExport()).toBeNull();
	});

	it('survives storage being unavailable', () => {
		vi.stubGlobal('localStorage', {
			getItem: () => {
				throw new Error('denied');
			},
			setItem: () => {
				throw new Error('denied');
			}
		});
		expect(getLastExport()).toBeNull();
		expect(() => markExported()).not.toThrow();
	});
});

describe('describeLastBackup', () => {
	it('says Never, and flags it, when there is no backup', () => {
		expect(describeLastBackup(null, NOW)).toEqual({ text: 'Never', stale: true });
	});

	it.each([
		[0, 'Today'],
		[1, 'Yesterday'],
		[12, '12 days ago'],
		[29, '29 days ago'],
		[30, '1 month ago'],
		[75, '2 months ago'],
		[240, '8 months ago'],
		[365, '1 year ago'],
		[800, '2 years ago']
	])('%i days ago reads as "%s"', (days, text) => {
		expect(describeLastBackup(daysAgo(days), NOW).text).toBe(text);
	});

	it('only flags a backup as stale past the threshold', () => {
		expect(describeLastBackup(daysAgo(STALE_AFTER_DAYS - 1), NOW).stale).toBe(false);
		expect(describeLastBackup(daysAgo(STALE_AFTER_DAYS), NOW).stale).toBe(true);
		expect(describeLastBackup(daysAgo(2), NOW).stale).toBe(false);
	});
});
