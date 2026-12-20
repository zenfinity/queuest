import { describe, it, expect, vi } from 'vitest';
import { b64urlDecode, b64urlEncode } from '$lib/base64url';
import {
	encryptPayload,
	isAllowedPushEndpoint,
	isValidPushKeys,
	parseVapidKey,
	pushTopic,
	sendWebPush,
	vapidAuthorization,
	MAX_PAYLOAD_BYTES
} from './web-push';
import { concat, decrypt, ecdhPair, makeDevice, makeVapid } from './push-test-utils';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// ── RFC 8291, Appendix A ─────────────────────────────────────────────────────
// The spec's own worked example: fixed keys, salt and plaintext, and the exact
// bytes that must come out. Matching it is what says the HKDF labels, the key
// info order and the header layout are right, which nothing else here can.

describe('encryptPayload', () => {
	const AS_PRIVATE = 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw';
	const AS_PUBLIC =
		'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8';
	const UA_PRIVATE = 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94';
	const UA_PUBLIC =
		'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4';
	const AUTH = 'BTBZMqHH6r4Tts7J_aSIgg';
	const SALT = 'DGv6ra1nlYgDCS1FRnbzlw';
	const HEADER =
		'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8';
	const CIPHERTEXT =
		'8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ';

	it('produces the RFC’s own bytes for its own inputs', async () => {
		const body = await encryptPayload(
			encoder.encode('When I grow up, I want to be a watermelon'),
			{ p256dh: UA_PUBLIC, auth: AUTH },
			{ ephemeral: await ecdhPair(AS_PUBLIC, AS_PRIVATE), salt: b64urlDecode(SALT) }
		);
		const expected = concat(b64urlDecode(HEADER), b64urlDecode(CIPHERTEXT));
		expect(b64urlEncode(body)).toBe(b64urlEncode(expected));
		expect(body.length).toBe(86 + 58);
	});

	it('is read back by a receiver that follows the RFC the other way round', async () => {
		const device = await ecdhPair(UA_PUBLIC, UA_PRIVATE);
		const body = await encryptPayload(
			encoder.encode('round trip'),
			{ p256dh: UA_PUBLIC, auth: AUTH },
			{ ephemeral: await ecdhPair(AS_PUBLIC, AS_PRIVATE), salt: b64urlDecode(SALT) }
		);
		expect(await decrypt(body, device, b64urlDecode(UA_PUBLIC), b64urlDecode(AUTH))).toBe(
			'round trip'
		);
	});

	it('uses a fresh key and salt for every message', async () => {
		const device = await makeDevice();
		const a = await encryptPayload(encoder.encode('same'), device.keys);
		const b = await encryptPayload(encoder.encode('same'), device.keys);
		expect(b64urlEncode(a)).not.toBe(b64urlEncode(b));
		expect(await device.read(a)).toBe('same');
		expect(await device.read(b)).toBe('same');
	});

	it('writes a header a push service accepts: record size 4096, a 65-byte key id', async () => {
		const device = await makeDevice();
		const body = await encryptPayload(encoder.encode('x'), device.keys);
		expect([...body.slice(16, 20)]).toEqual([0, 0, 16, 0]);
		expect(body[20]).toBe(65);
		expect(body[21]).toBe(4);
	});

	it('refuses keys that are not a device’s, and payloads that do not fit one record', async () => {
		const device = await makeDevice();
		await expect(
			encryptPayload(encoder.encode('x'), { ...device.keys, auth: 'AAAA' })
		).rejects.toThrow('keys');
		await expect(
			encryptPayload(encoder.encode('x'), { ...device.keys, p256dh: 'AAAA' })
		).rejects.toThrow('keys');
		await expect(
			encryptPayload(new Uint8Array(MAX_PAYLOAD_BYTES + 1), device.keys)
		).rejects.toThrow('too large');
	});
});

// ── VAPID ────────────────────────────────────────────────────────────────────

describe('parseVapidKey', () => {
	it('reads a P-256 JWK and derives the public key a browser subscribes with', async () => {
		const { secret } = await makeVapid();
		const { kty, crv, x, y, d } = JSON.parse(secret);
		// Exactly the five fields scripts/generate-vapid-keys.mjs prints.
		const jwk = { kty, crv, x, y, d };
		const key = (await parseVapidKey(JSON.stringify(jwk)))!;
		const pub = b64urlDecode(key.publicKey);
		expect(pub.length).toBe(65);
		expect(pub[0]).toBe(4);
		expect(b64urlEncode(pub.slice(1, 33))).toBe(jwk.x);
		expect(b64urlEncode(pub.slice(33, 65))).toBe(jwk.y);
	});

	it('is null for anything else, so a bad secret turns push off instead of throwing', async () => {
		const { secret } = await makeVapid();
		const jwk = JSON.parse(secret);
		expect(await parseVapidKey(undefined)).toBeNull();
		expect(await parseVapidKey('')).toBeNull();
		expect(await parseVapidKey('not json')).toBeNull();
		expect(await parseVapidKey(JSON.stringify({ ...jwk, crv: 'P-384' }))).toBeNull();
		expect(await parseVapidKey(JSON.stringify({ ...jwk, kty: 'RSA' }))).toBeNull();
		expect(await parseVapidKey(JSON.stringify({ ...jwk, d: undefined }))).toBeNull();
		expect(await parseVapidKey(JSON.stringify({ ...jwk, x: 'AAAA' }))).toBeNull();
	});

	it('parses a secret once and hands every caller the same key, but follows a changed secret', async () => {
		const a = (await makeVapid()).secret;
		const b = (await makeVapid()).secret;
		const first = await parseVapidKey(a);
		expect(first).not.toBeNull();
		expect(await parseVapidKey(a)).toBe(first);
		// Same promise too, so two requests at once don't import it twice.
		expect(parseVapidKey(a)).toBe(parseVapidKey(a));
		const other = await parseVapidKey(b);
		expect(other).not.toBe(first);
		expect(other!.publicKey).not.toBe(first!.publicKey);
		// A bad value is remembered as bad, not as the previous good one.
		expect(await parseVapidKey('not json')).toBeNull();
		expect(await parseVapidKey(a)).not.toBeNull();
	});
});

describe('isValidPushKeys', () => {
	it('accepts what a browser gives: a 65-byte uncompressed point and a 16-byte secret', async () => {
		const { keys } = await makeDevice();
		expect(isValidPushKeys(keys)).toBe(true);
	});

	it('rejects keys of the wrong shape, and anything that is not base64url', async () => {
		const { keys } = await makeDevice();
		const point = b64urlDecode(keys.p256dh);
		const compressed = b64urlEncode(point.slice(0, 33));
		const notUncompressed = b64urlEncode(Uint8Array.of(2, ...point.slice(1)));
		expect(isValidPushKeys({ ...keys, p256dh: compressed })).toBe(false); // 33 bytes
		expect(isValidPushKeys({ ...keys, p256dh: notUncompressed })).toBe(false); // first byte not 4
		expect(isValidPushKeys({ ...keys, auth: b64urlEncode(new Uint8Array(15)) })).toBe(false);
		expect(isValidPushKeys({ ...keys, auth: b64urlEncode(new Uint8Array(17)) })).toBe(false);
		expect(isValidPushKeys({ p256dh: '!!!', auth: '!!!' })).toBe(false);
		expect(isValidPushKeys({ p256dh: '', auth: '' })).toBe(false);
	});

	it('is the rule encryptPayload holds a device to as well', async () => {
		const { keys } = await makeDevice();
		const bad = { ...keys, auth: b64urlEncode(new Uint8Array(15)) };
		await expect(encryptPayload(encoder.encode('x'), bad)).rejects.toThrow(/Invalid push/);
	});
});

describe('vapidAuthorization', () => {
	it('is a JWT for the push service’s own origin, signed by the key it names', async () => {
		const { key, verify } = await makeVapid();
		const now = Date.UTC(2026, 11, 19, 12, 0, 0);
		const header = await vapidAuthorization(
			key,
			'https://fcm.googleapis.com/fcm/send/abc123',
			'https://queuest.example',
			now
		);
		const match = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header);
		expect(match).not.toBeNull();
		const [, h, c, s, k] = match!;
		expect(k).toBe(key.publicKey);
		expect(JSON.parse(decoder.decode(b64urlDecode(h)))).toEqual({ typ: 'JWT', alg: 'ES256' });
		expect(JSON.parse(decoder.decode(b64urlDecode(c)))).toEqual({
			aud: 'https://fcm.googleapis.com',
			exp: Math.floor(now / 1000) + 12 * 3600,
			sub: 'https://queuest.example'
		});
		const sig = b64urlDecode(s);
		expect(sig.length).toBe(64);
		expect(
			await crypto.subtle.verify(
				{ name: 'ECDSA', hash: 'SHA-256' },
				verify,
				sig,
				encoder.encode(`${h}.${c}`)
			)
		).toBe(true);
	});
});

// ── Which endpoints may be sent to ───────────────────────────────────────────

describe('isAllowedPushEndpoint', () => {
	it('accepts the push services browsers use', () => {
		for (const url of [
			'https://fcm.googleapis.com/fcm/send/abc',
			'https://fcm.googleapis.com/wp/abc',
			'https://updates.push.services.mozilla.com/wpush/v2/abc',
			'https://web.push.apple.com/QAbc',
			'https://wns2-par02p.notify.windows.com/w/?token=abc'
		]) {
			expect(isAllowedPushEndpoint(url), url).toBe(true);
		}
	});

	it('refuses everything else: the Worker will not post to a URL someone chose', () => {
		for (const url of [
			'http://fcm.googleapis.com/fcm/send/abc',
			'https://fcm.googleapis.com.evil.example/x',
			'https://evilfcm.googleapis.com/x',
			'https://evil.example/fcm.googleapis.com',
			'https://example.com/push',
			'https://user:pw@fcm.googleapis.com/x',
			'https://fcm.googleapis.com:8443/x',
			'https://127.0.0.1/x',
			'https://localhost/x',
			'https://push.apple.com.example/x',
			'not a url',
			'',
			`https://fcm.googleapis.com/${'a'.repeat(1100)}`
		]) {
			expect(isAllowedPushEndpoint(url), url).toBe(false);
		}
		expect(isAllowedPushEndpoint(undefined)).toBe(false);
		expect(isAllowedPushEndpoint(42)).toBe(false);
	});
});

// ── The request, and what each answer means ──────────────────────────────────

describe('sendWebPush', () => {
	const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/device-1';

	async function setup(status: number | Error) {
		const vapid = await makeVapid();
		const device = await makeDevice();
		const calls: { url: string; init: RequestInit }[] = [];
		const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
			calls.push({ url: String(url), init: init! });
			if (status instanceof Error) throw status;
			return new Response(null, { status });
		}) as unknown as typeof fetch;
		const send = (payload = 'hello', extra: Partial<Parameters<typeof sendWebPush>[2]> = {}) =>
			sendWebPush({ endpoint: ENDPOINT, ...device.keys }, encoder.encode(payload), {
				vapid: vapid.key,
				subject: 'https://queuest.example',
				ttl: 3600,
				fetchImpl,
				now: Date.UTC(2026, 11, 19),
				...extra
			});
		return { send, calls, device, vapid };
	}

	it('posts one encrypted, VAPID-signed message to the endpoint', async () => {
		const { send, calls, device, vapid } = await setup(201);
		expect(await send('a removal request', { topic: 'abc', ttl: 600 })).toBe('sent');

		expect(calls).toHaveLength(1);
		expect(calls[0].url).toBe(ENDPOINT);
		const init = calls[0].init;
		const headers = init.headers as Record<string, string>;
		expect(init.method).toBe('POST');
		expect(headers['Content-Encoding']).toBe('aes128gcm');
		expect(headers['Content-Type']).toBe('application/octet-stream');
		expect(headers.TTL).toBe('600');
		expect(headers.Topic).toBe('abc');
		expect(headers.Authorization).toMatch(/^vapid t=.+, k=.+$/);
		expect(headers.Authorization).toContain(`k=${vapid.key.publicKey}`);
		// What reaches the push service is ciphertext: the words are not in it.
		const body = init.body as Uint8Array<ArrayBuffer>;
		expect(decoder.decode(body)).not.toContain('removal');
		expect(await device.read(body)).toBe('a removal request');
	});

	it('says gone for 404 and 410, so the caller can forget the subscription', async () => {
		expect(await (await setup(410)).send()).toBe('gone');
		expect(await (await setup(404)).send()).toBe('gone');
	});

	it('says failed, not gone, for anything that does not prove the device is gone', async () => {
		// 401/403 can be the Worker's own key being wrong; 429/5xx are the service's own trouble.
		for (const status of [400, 401, 403, 413, 429, 500, 503]) {
			expect(await (await setup(status)).send(), String(status)).toBe('failed');
		}
		expect(await (await setup(new Error('network down'))).send()).toBe('failed');
	});

	it('does not send to an endpoint that is not a push service, and says it is gone', async () => {
		const { calls, vapid, device } = await setup(201);
		const fetchImpl = vi.fn() as unknown as typeof fetch;
		const outcome = await sendWebPush(
			{ endpoint: 'https://evil.example/collect', ...device.keys },
			encoder.encode('x'),
			{ vapid: vapid.key, subject: 'https://queuest.example', ttl: 60, fetchImpl }
		);
		expect(outcome).toBe('gone');
		expect(fetchImpl).not.toHaveBeenCalled();
		expect(calls).toHaveLength(0);
	});

	it('is failed, not a throw, when the subscription’s own keys are unusable', async () => {
		const { vapid } = await setup(201);
		const fetchImpl = vi.fn() as unknown as typeof fetch;
		const outcome = await sendWebPush(
			{ endpoint: ENDPOINT, p256dh: 'AAAA', auth: 'AAAA' },
			encoder.encode('x'),
			{ vapid: vapid.key, subject: 'https://queuest.example', ttl: 60, fetchImpl }
		);
		expect(outcome).toBe('failed');
		expect(fetchImpl).not.toHaveBeenCalled();
	});
});

describe('pushTopic', () => {
	it('is stable, URL-safe and within the 32 characters RFC 8030 allows', async () => {
		const a = await pushTopic('removal_request', 'list-1');
		expect(a).toBe(await pushTopic('removal_request', 'list-1'));
		expect(a).not.toBe(await pushTopic('removal_request', 'list-2'));
		expect(a).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
	});
});
