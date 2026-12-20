import 'fake-indexeddb/auto';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { generateShareKey, importDek, KEYPAIR_ALGORITHM } from './crypto';
import { ensureKeypair } from './keypair';
import { expectJsonRequest } from './test-fixtures';

afterEach(() => vi.unstubAllGlobals());

describe('ensureKeypair', () => {
	it('publishes a new keypair: the public key, and the private key wrapped under the personal DEK', async () => {
		const personalDek = await importDek(await generateShareKey(), false);
		let published: { publicKey: string; wrappedPrivateKey: string; algorithm: string } | null =
			null;
		const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
			if (!init) return Response.json({ keypair: null });
			published = JSON.parse(init.body as string);
			return Response.json({ keypair: published, created: true });
		});
		vi.stubGlobal('fetch', fetchMock);

		const publicKey = await ensureKeypair(personalDek);

		expect(fetchMock).toHaveBeenCalledTimes(2);
		const [getUrl, getInit] = fetchMock.mock.calls[0] as [string, RequestInit | undefined];
		expect(getUrl).toBe('/api/auth/keys');
		expect(getInit).toBeUndefined();
		const [putUrl, putInit] = fetchMock.mock.calls[1] as [string, RequestInit];
		expect(putUrl).toBe('/api/auth/keys');
		const body = expectJsonRequest(putInit, 'POST') as Record<string, string>;
		expect(Object.keys(body).sort()).toEqual(['algorithm', 'publicKey', 'wrappedPrivateKey']);
		expect(body.algorithm).toBe(KEYPAIR_ALGORITHM);
		expect(body.wrappedPrivateKey).toBeTruthy();
		expect(publicKey).toBe(body.publicKey);
	});
});
