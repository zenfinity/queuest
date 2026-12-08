import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
	getLastExport,
	markExported,
	describeLastBackup,
	backupNudgeDue,
	NUDGE_MIN_TITLES,
	STALE_AFTER_DAYS
} from './backup-status';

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

describe('backupNudgeDue (#258)', () => {
	const unwatched = (n: number) => Array.from({ length: n }, () => ({ watched_at: null }));

	it('is quiet for a queue with nothing much in it', () => {
		expect(backupNudgeDue({ items: [], lastExport: null })).toBe(false);
		expect(backupNudgeDue({ items: unwatched(NUDGE_MIN_TITLES - 1), lastExport: null })).toBe(
			false
		);
	});

	it('is due once the queue is big enough', () => {
		expect(backupNudgeDue({ items: unwatched(NUDGE_MIN_TITLES), lastExport: null })).toBe(true);
	});

	it('is due for any watched history, however small the queue', () => {
		expect(
			backupNudgeDue({
				items: [{ watched_at: null }, { watched_at: '2026-12-01T00:00:00.000Z' }],
				lastExport: null
			})
		).toBe(true);
	});

	it('is never due once this device has made a backup, however big the queue', () => {
		expect(backupNudgeDue({ items: unwatched(200), lastExport: '2026-01-01T00:00:00.000Z' })).toBe(
			false
		);
		// A backup that has gone stale is the amber line in Settings, not a second nudge.
		expect(
			backupNudgeDue({
				items: [{ watched_at: '2026-12-01T00:00:00.000Z' }],
				lastExport: new Date(NOW.getTime() - 400 * 86_400_000).toISOString()
			})
		).toBe(false);
	});
});
