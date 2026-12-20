/**
 * Fixed-window request counter, kept in memory in each running Worker
 * isolate. No KV reads or writes, no network calls.
 *
 * This replaced a KV-backed counter that did a KV read and a KV write on
 * every API request it let through. On the Workers free tier that's 1,000
 * writes a day for the whole app, which normal use was already halfway
 * through. Cloudflare's Rate Limiting binding would be the natural
 * replacement, but it isn't available to Pages projects.
 *
 * Tradeoff: counts are per isolate, and Cloudflare runs many isolates
 * across many locations, so a determined client spread across them gets
 * more than `max`. That's acceptable for what this guards: almost every
 * limited endpoint needs a signed-in account, and the point is stopping a
 * runaway client or a casual flood from running up costs, not strict
 * accounting. The hard backstop against one IP flooding `/api/*` is a
 * Cloudflare WAF rate-limiting rule configured in the dashboard, which
 * stops requests before they reach this code at all.
 */

interface Bucket {
	window: number;
	count: number;
}

const buckets = new Map<string, Bucket>();
/** Above this many tracked keys, expired buckets are swept so a stream of
 * one-off keys (for example many IPs) can't grow the map without bound. */
const SWEEP_THRESHOLD = 5_000;
/** A sweep walks every key, so it runs at most this often (an expired bucket
 * left in the map is harmless: the next request for its key replaces it). */
const SWEEP_INTERVAL_SECONDS = 10;
/** The most keys ever tracked, whatever they are. Past it the oldest is
 * forgotten to make room, which lets that one caller through once more: this is
 * an approximate limiter (see above), and a bounded map matters more than an
 * exact count for a key nobody has touched in a while. */
export const MAX_TRACKED_KEYS = 20_000;

let lastSweepSeconds = 0;

function sweep(nowSeconds: number): void {
	for (const [key, bucket] of buckets) {
		const windowSeconds = Number(key.slice(key.lastIndexOf('|') + 1));
		if (bucket.window !== Math.floor(nowSeconds / windowSeconds)) buckets.delete(key);
	}
}

/** Called before a new key is added: sweeps if it's time, then evicts the oldest
 * key if the map is still full. */
function makeRoom(nowSeconds: number): void {
	if (buckets.size < SWEEP_THRESHOLD) return;
	// `nowSeconds < lastSweepSeconds` covers a clock that stepped backwards.
	if (nowSeconds - lastSweepSeconds >= SWEEP_INTERVAL_SECONDS || nowSeconds < lastSweepSeconds) {
		lastSweepSeconds = nowSeconds;
		sweep(nowSeconds);
	}
	if (buckets.size >= MAX_TRACKED_KEYS) {
		// A Map iterates in insertion order, so the first key is the oldest.
		const oldest = buckets.keys().next();
		if (!oldest.done) buckets.delete(oldest.value);
	}
}

/**
 * Returns true and counts the request if `key` is under `max` requests in
 * the current `windowSeconds` window, otherwise false. Async only so the
 * signature matches the KV version it replaced; it never awaits anything.
 */
export async function checkRateLimit(
	key: string,
	max: number,
	windowSeconds: number,
	now: number = Date.now()
): Promise<boolean> {
	const nowSeconds = now / 1000;
	const window = Math.floor(nowSeconds / windowSeconds);
	// The window size is part of the key, so two limits that happen to share a
	// name but differ in window never share a bucket (and sweep can read it).
	const bucketKey = `${key}|${windowSeconds}`;
	const bucket = buckets.get(bucketKey);
	if (bucket && bucket.window === window) {
		if (bucket.count >= max) return false;
		bucket.count++;
		return true;
	}
	// A key starting a new window goes to the back of the map, so "oldest" means
	// the one that has gone longest without a window of its own, not the first
	// one ever seen: a caller that keeps coming isn't the one evicted.
	if (bucket) buckets.delete(bucketKey);
	else makeRoom(nowSeconds);
	buckets.set(bucketKey, { window, count: 1 });
	return true;
}

/** Test-only: forget every count, so tests don't leak limits into each other. */
export function resetRateLimitsForTests(): void {
	buckets.clear();
	lastSweepSeconds = 0;
}

/** Test-only: how many keys are being tracked. */
export function trackedKeyCountForTests(): number {
	return buckets.size;
}
