import { describe, expect, it } from 'vitest';
import { errorMessageOf, throwIfNotOk } from './http';

const json = (body: unknown, status = 400) => new Response(JSON.stringify(body), { status });

describe('errorMessageOf', () => {
	it('reads the { error } an API route answers with', async () => {
		expect(await errorMessageOf(json({ error: 'Too many requests' }, 429), 'fallback')).toBe(
			'Too many requests'
		);
	});

	it('uses the fallback for a body that is not JSON, or has no error string', async () => {
		expect(await errorMessageOf(new Response('<html>', { status: 502 }), 'fallback')).toBe(
			'fallback'
		);
		expect(await errorMessageOf(json({ message: 'x' }), 'fallback')).toBe('fallback');
		expect(await errorMessageOf(json({ error: 42 }), 'fallback')).toBe('fallback');
		expect(await errorMessageOf(json(null), 'fallback')).toBe('fallback');
		expect(await errorMessageOf(new Response(null, { status: 500 }), 'fallback')).toBe('fallback');
	});
});

describe('throwIfNotOk', () => {
	it('passes a good response through', async () => {
		await expect(throwIfNotOk(new Response(null, { status: 204 }))).resolves.toBeUndefined();
	});

	it('throws the server’s message when there is one', async () => {
		await expect(throwIfNotOk(json({ error: 'Not a member' }, 403))).rejects.toThrow(
			'Not a member'
		);
	});

	it('throws the status text when there is no message', async () => {
		const res = new Response('<html>', { status: 502, statusText: 'Bad Gateway' });
		await expect(throwIfNotOk(res)).rejects.toThrow('Bad Gateway');
	});
});
