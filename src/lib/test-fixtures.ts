import { expect } from 'vitest';
import type { WatchlistItem } from './types';

/**
 * Shared `WatchlistItem` builder for tests. Was previously copy-pasted
 * (byte-identical apart from `runtime_minutes`) across db.test.ts,
 * progress.test.ts, and queue-actions.test.ts — a required field added to
 * `WatchlistItem` had to be threaded through all three independently. (#129)
 */
export function makeItem(overrides: Partial<WatchlistItem> = {}): WatchlistItem {
	return {
		id: 1,
		tmdb_id: 100,
		media_type: 'movie',
		title: 'Test Title',
		poster_path: null,
		overview: null,
		providers: [],
		runtime_minutes: 100,
		seasons: [],
		watched_seasons: [],
		added_at: '2026-01-01T00:00:00.000Z',
		watched_at: null,
		...overrides
	};
}

/**
 * db.addItem() generates `id`/`added_at`/`watched_at` itself, so tests that
 * insert a fresh item via the real db module pass a payload without them.
 */
export function makeNewItem(
	overrides: Partial<Omit<WatchlistItem, 'id' | 'added_at' | 'watched_at'>> = {}
): Omit<WatchlistItem, 'id' | 'added_at' | 'watched_at'> {
	const { id: _id, added_at: _added_at, watched_at: _watched_at, ...rest } = makeItem(overrides);
	return rest;
}

/**
 * Pins the one shape every JSON request from the client has (#386): the method,
 * a single `Content-Type: application/json` header, a body that is a JSON
 * string, and no other option (a stray one, `credentials` say, would change what
 * the browser sends). Returns the parsed body for the caller to check; pass
 * `extra` for the one option a caller adds on purpose (`keepalive`).
 */
export function expectJsonRequest(
	init: RequestInit | undefined,
	method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
	extra: string[] = []
): unknown {
	expect(init).toBeDefined();
	expect(Object.keys(init!).sort()).toEqual(['body', 'headers', 'method', ...extra].sort());
	expect(init!.method).toBe(method);
	expect(init!.headers).toEqual({ 'Content-Type': 'application/json' });
	expect(typeof init!.body).toBe('string');
	return JSON.parse(init!.body as string);
}
