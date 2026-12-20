import { describe, it, expect } from 'vitest';
import { MAX_TRACKED_KEYS, checkRateLimit, trackedKeyCountForTests } from './rate-limit';

describe('checkRateLimit (in memory)', () => {
	const T0 = Date.UTC(2026, 10, 21, 12, 0, 0);

	it('allows up to max requests per window, then refuses', async () => {
		for (let i = 0; i < 3; i++) expect(await checkRateLimit('k', 3, 60, T0)).toBe(true);
		expect(await checkRateLimit('k', 3, 60, T0)).toBe(false);
	});

	it('starts counting again in the next window', async () => {
		for (let i = 0; i < 2; i++) await checkRateLimit('k', 2, 60, T0);
		expect(await checkRateLimit('k', 2, 60, T0)).toBe(false);
		expect(await checkRateLimit('k', 2, 60, T0 + 60_000)).toBe(true);
	});

	it('keeps keys, and the same key with different windows, separate', async () => {
		await checkRateLimit('a', 1, 60, T0);
		expect(await checkRateLimit('a', 1, 60, T0)).toBe(false);
		expect(await checkRateLimit('b', 1, 60, T0)).toBe(true);
		expect(await checkRateLimit('a', 1, 300, T0)).toBe(true);
	});

	it('sweeps expired keys once many are tracked, without forgetting live ones', async () => {
		await checkRateLimit('live', 1, 300, T0);
		for (let i = 0; i < 5_000; i++) await checkRateLimit(`ip-${i}`, 5, 10, T0);
		// 20s later: every 10s window above has expired; 'live' (300s) hasn't.
		await checkRateLimit('trigger', 5, 10, T0 + 20_000);
		expect(await checkRateLimit('live', 1, 300, T0 + 20_000)).toBe(false);
	});

	it('does not walk the whole map again on every new key: sweeps are spaced out', async () => {
		for (let i = 0; i < 5_001; i++) await checkRateLimit(`old-${i}`, 5, 10, T0);
		// Swept once, 20s on, when all of those had expired.
		await checkRateLimit('a', 5, 10, T0 + 20_000);
		expect(trackedKeyCountForTests()).toBe(1);
		// 5,000 more that expire a second later...
		for (let i = 0; i < 5_000; i++) await checkRateLimit(`short-${i}`, 5, 1, T0 + 21_000);
		// ...5s after the last sweep: too soon, so they are still there,
		await checkRateLimit('b', 5, 10, T0 + 25_000);
		expect(trackedKeyCountForTests()).toBeGreaterThanOrEqual(5_000);
		// and 11s after it, they go.
		await checkRateLimit('c', 5, 10, T0 + 31_000);
		expect(trackedKeyCountForTests()).toBeLessThan(10);
	});

	it('never tracks more than its ceiling, whatever the keys: the oldest is forgotten first', async () => {
		await checkRateLimit('first', 1, 3600, T0);
		expect(await checkRateLimit('first', 1, 3600, T0)).toBe(false);
		for (let i = 0; i < MAX_TRACKED_KEYS + 5_000; i++) await checkRateLimit(`k-${i}`, 1, 3600, T0);
		expect(trackedKeyCountForTests()).toBeLessThanOrEqual(MAX_TRACKED_KEYS);
		// The newest are still counted...
		expect(await checkRateLimit(`k-${MAX_TRACKED_KEYS + 4_999}`, 1, 3600, T0)).toBe(false);
		// ...and the oldest is forgotten, so let through once more (the limiter is
		// approximate by design).
		expect(await checkRateLimit('first', 1, 3600, T0)).toBe(true);
	});

	it('a caller that keeps coming is not the one forgotten: a new window moves its key to the back', async () => {
		await checkRateLimit('hot', 1, 60, T0);
		for (let i = 0; i < MAX_TRACKED_KEYS - 1; i++) await checkRateLimit(`k-${i}`, 1, 3600, T0);
		expect(trackedKeyCountForTests()).toBe(MAX_TRACKED_KEYS);
		// Its next window starts, and a brand-new key arrives at a full map.
		await checkRateLimit('hot', 1, 60, T0 + 60_000);
		await checkRateLimit('new', 1, 3600, T0 + 60_000);
		expect(trackedKeyCountForTests()).toBe(MAX_TRACKED_KEYS);
		expect(await checkRateLimit('hot', 1, 60, T0 + 60_000)).toBe(false);
	});
});
