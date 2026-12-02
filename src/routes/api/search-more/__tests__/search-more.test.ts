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

const checkRateLimit = vi.fn();
vi.mock('$lib/server/rate-limit', () => ({
	checkRateLimit: (...args: unknown[]) => checkRateLimit(...args)
}));

const searchMultiPage = vi.fn();
const hydrateMedia = vi.fn();
vi.mock('$lib/tmdb', () => ({
	SEARCH_RESULTS_CAP: 8,
	searchMultiPage: (...args: unknown[]) => searchMultiPage(...args),
	hydrateMedia: (...args: unknown[]) => hydrateMedia(...args)
}));

const { GET } = await import('../+server');
type GetEvent = Parameters<typeof GET>[0];

function event(query: string, site = 'same-origin'): GetEvent {
	return {
		url: new URL(`https://example.com/api/search-more${query}`),
		request: new Request('https://example.com', { headers: { 'sec-fetch-site': site } }),
		getClientAddress: () => '127.0.0.1'
	} as unknown as GetEvent;
}

const raw = (id: number) => ({
	id,
	media_type: 'movie',
	title: `Movie ${id}`,
	release_date: '2020-05-05'
});

describe('GET /api/search-more (#319)', () => {
	beforeEach(() => {
		searchMultiPage.mockReset();
		hydrateMedia
			.mockReset()
			.mockResolvedValue({ providers: [], runtime_minutes: 100, seasons: [] });
		checkRateLimit.mockReset().mockResolvedValue(true);
	});

	it('rejects cross-site requests', async () => {
		expect((await GET(event('?q=a', 'cross-site'))).status).toBe(403);
		expect(searchMultiPage).not.toHaveBeenCalled();
	});

	it('returns nothing for an empty query without calling TMDB', async () => {
		const res = await GET(event('?q='));
		expect(await res.json()).toEqual({ results: [], hasMore: false });
		expect(searchMultiPage).not.toHaveBeenCalled();
	});

	it.each(['-1', '1.5', 'abc', '1000'])('rejects offset %s', async (offset) => {
		const res = await GET(event(`?q=batman&offset=${offset}`));
		expect(res.status).toBe(400);
	});

	it('hydrates the window it was asked for and says whether more remain', async () => {
		searchMultiPage.mockResolvedValue({ results: [raw(9), raw(10)], hasMore: true });

		const res = await GET(event('?q=batman&offset=8'));
		const body = (await res.json()) as {
			results: Array<{ id: number; year: string }>;
			hasMore: boolean;
		};

		expect(searchMultiPage).toHaveBeenCalledWith('batman', 'test-key', 8, 8);
		expect(body.results.map((r) => r.id)).toEqual([9, 10]);
		expect(body.results[0].year).toBe('2020');
		expect(body.hasMore).toBe(true);
	});

	it('is rate limited', async () => {
		checkRateLimit.mockResolvedValue(false);
		expect((await GET(event('?q=batman'))).status).toBe(429);
		expect(searchMultiPage).not.toHaveBeenCalled();
	});

	it('answers 502 when TMDB fails', async () => {
		searchMultiPage.mockRejectedValue(new Error('boom'));
		expect((await GET(event('?q=batman'))).status).toBe(502);
	});
});
