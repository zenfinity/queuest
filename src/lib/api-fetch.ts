import { jsonInit, type JsonMethod } from './http';
import { markSessionExpired } from './sync';

/**
 * `fetch` for requests that need this device's account session. Identical,
 * except a 401 also flags the app-wide "sign-in expired" status (#320), so a
 * dead session shows up as a banner and a prompt to sign in again instead of
 * the shared-list calls quietly returning nothing. The response is returned
 * untouched, so every caller's existing error handling still runs.
 */
export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
	const res = await fetch(input, init);
	if (res.status === 401) void markSessionExpired();
	return res;
}

/**
 * `apiFetch` with a JSON body (#386): `apiJson('/api/x', 'POST', { a: 1 })`.
 * The response comes back untouched, as from `apiFetch`, so every caller's own
 * error handling still runs. For a call that must not flag an expired sign-in,
 * or that goes through an injected `fetch`, use `jsonInit` with that `fetch`.
 */
export function apiJson(url: string, method: JsonMethod, body: unknown): Promise<Response> {
	return apiFetch(url, jsonInit(method, body));
}
