import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('$env/dynamic/private', () => ({ env: { TMDB_API_KEY: 'test-key' } }));

vi.mock('$lib/server/api', () => ({
	apiError: (status: number, message: string) =>
		new Response(JSON.stringify({ error: message }), { status }),
	checkSameOrigin: (request: Request) => {
		const fetchSite = request.headers.get('sec-fetch-site');
		if (fetchSite && fetchSite !== 'same-origin') {
			return new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 });
		}
		return null;
	}
}));

const rate = vi.hoisted(() => ({ allowed: true }));
vi.mock('$lib/server/rate-limit', () => ({ checkRateLimit: async () => rate.allowed }));

const tmdb = vi.hoisted(() => ({ getTitleBasics: vi.fn() }));
vi.mock('$lib/tmdb', () => tmdb);

const hydrate = vi.hoisted(() => ({ hydrateSearchResult: vi.fn() }));
vi.mock('$lib/server/search-hydrate', () => hydrate);

import { GET } from '../title/+server';

type GetEvent = Parameters<typeof GET>[0];

function call(query: string, headers: Record<string, string> = {}) {
	return GET({
		url: new URL(`https://example.com/api/title?${query}`),
		request: new Request('https://example.com', {
			headers: { 'sec-fetch-site': 'same-origin', ...headers }
		}),
		getClientAddress: () => '1.2.3.4'
	} as unknown as GetEvent);
}

describe('GET /api/title', () => {
	beforeEach(() => {
		rate.allowed = true;
		tmdb.getTitleBasics.mockReset();
		hydrate.hydrateSearchResult.mockReset();
	});

	it('returns the title, hydrated like a search result', async () => {
		tmdb.getTitleBasics.mockResolvedValue({ id: 42, media_type: 'movie', title: 'Up' });
		hydrate.hydrateSearchResult.mockResolvedValue({ id: 42, title: 'Up', providers: [] });
		const res = await call('type=movie&id=42');
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ id: 42, title: 'Up' });
		expect(tmdb.getTitleBasics).toHaveBeenCalledWith(42, 'movie', 'test-key');
	});

	it.each([
		['type=anime&id=1'],
		['type=movie'],
		['type=movie&id=abc'],
		['type=tv&id=-3'],
		['type=tv&id=0'],
		['type=tv&id=1.5'],
		['type=tv&id=12345678901']
	])('rejects %s without asking TMDB', async (query) => {
		const res = await call(query);
		expect(res.status).toBe(400);
		expect(tmdb.getTitleBasics).not.toHaveBeenCalled();
	});

	it('refuses a cross-site request', async () => {
		const res = await call('type=movie&id=1', { 'sec-fetch-site': 'cross-site' });
		expect(res.status).toBe(403);
		expect(tmdb.getTitleBasics).not.toHaveBeenCalled();
	});

	it('is rate limited', async () => {
		rate.allowed = false;
		const res = await call('type=movie&id=1');
		expect(res.status).toBe(429);
		expect(tmdb.getTitleBasics).not.toHaveBeenCalled();
	});

	it('says so when TMDB has no such title', async () => {
		tmdb.getTitleBasics.mockResolvedValue(null);
		expect((await call('type=tv&id=9')).status).toBe(404);
	});

	it('answers 502 when TMDB can’t be reached', async () => {
		tmdb.getTitleBasics.mockRejectedValue(new Error('network'));
		expect((await call('type=tv&id=9')).status).toBe(502);
	});
});
