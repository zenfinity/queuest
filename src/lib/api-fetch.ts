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
