import { describe, it, expect, vi } from 'vitest';

vi.mock('$lib/server/api', () => ({
	apiError: (status: number, message: string) =>
		new Response(JSON.stringify({ error: message }), { status })
}));

const { GET } = await import('../+server');
type GetEvent = Parameters<typeof GET>[0];

const event = (user: { id: string; email: string } | null) =>
	({ locals: { user } }) as unknown as GetEvent;

describe('GET /api/auth/me', () => {
	it('401s when signed out', async () => {
		const res = await GET(event(null));
		expect(res.status).toBe(401);
	});

	it('returns the session’s own id and email, uncached', async () => {
		const res = await GET(event({ id: 'user-1', email: 'a@example.com' }));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ id: 'user-1', email: 'a@example.com' });
		expect(res.headers.get('Cache-Control')).toBe('no-store');
	});
});
