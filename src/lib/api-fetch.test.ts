import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const markSessionExpired = vi.fn(async () => {});
vi.mock('./sync', () => ({ markSessionExpired: () => markSessionExpired() }));

import { apiFetch, apiJson } from './api-fetch';
import { expectJsonRequest } from './test-fixtures';

const fetchMock = vi.fn();

beforeEach(() => {
	markSessionExpired.mockClear();
	fetchMock.mockReset();
	vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('apiFetch', () => {
	it('flags an expired sign-in on a 401, and hands the response back untouched', async () => {
		const res = new Response(null, { status: 401 });
		fetchMock.mockResolvedValue(res);
		expect(await apiFetch('/api/x')).toBe(res);
		expect(markSessionExpired).toHaveBeenCalledTimes(1);
	});

	it('does not for anything else', async () => {
		for (const status of [200, 403, 404, 500]) {
			fetchMock.mockResolvedValue(new Response(null, { status }));
			await apiFetch('/api/x');
		}
		expect(markSessionExpired).not.toHaveBeenCalled();
	});
});

describe('apiJson', () => {
	it('sends the body as JSON with the method, through apiFetch', async () => {
		fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

		await apiJson('/api/collections/abc', 'PATCH', { name: 'Movie night' });

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(url).toBe('/api/collections/abc');
		expect(expectJsonRequest(init, 'PATCH')).toEqual({ name: 'Movie night' });
	});

	it('hands the response back untouched, so the caller’s error handling still runs', async () => {
		const res = Response.json({ error: 'Only the owner can rename this list' }, { status: 403 });
		fetchMock.mockResolvedValue(res);
		expect(await apiJson('/api/x', 'PATCH', {})).toBe(res);
		expect(res.status).toBe(403);
	});

	it('flags an expired sign-in on a 401, as apiFetch does', async () => {
		fetchMock.mockResolvedValue(new Response(null, { status: 401 }));
		await apiJson('/api/x', 'POST', {});
		expect(markSessionExpired).toHaveBeenCalledTimes(1);
	});

	it('passes a network failure through, as fetch does', async () => {
		fetchMock.mockRejectedValue(new TypeError('offline'));
		await expect(apiJson('/api/x', 'POST', {})).rejects.toThrow('offline');
	});
});
