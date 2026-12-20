// Test-only helpers for web push (#378): the receiver's side of the encryption,
// written apart from the sender so a test reads what a phone would be shown,
// and the keys a device and the Worker would have. Imported by tests only.
import { expect } from 'vitest';
import { b64urlDecode, b64urlEncode } from '$lib/base64url';
import { parseVapidKey, type VapidKey } from './web-push';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let o = 0;
	for (const p of parts) {
		out.set(p, o);
		o += p.length;
	}
	return out;
}

export async function ecdhPair(publicB64: string, privateB64: string): Promise<CryptoKeyPair> {
	const pub = b64urlDecode(publicB64);
	const x = b64urlEncode(pub.slice(1, 33));
	const y = b64urlEncode(pub.slice(33, 65));
	const algorithm = { name: 'ECDH', namedCurve: 'P-256' };
	return {
		publicKey: await crypto.subtle.importKey(
			'jwk',
			{ kty: 'EC', crv: 'P-256', x, y },
			algorithm,
			true,
			[]
		),
		privateKey: await crypto.subtle.importKey(
			'jwk',
			{ kty: 'EC', crv: 'P-256', x, y, d: privateB64 },
			algorithm,
			false,
			['deriveBits']
		)
	};
}

async function hkdf(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, bits: number) {
	const key = await crypto.subtle.importKey('raw', ikm as Uint8Array<ArrayBuffer>, 'HKDF', false, [
		'deriveBits'
	]);
	return new Uint8Array(
		await crypto.subtle.deriveBits(
			{
				name: 'HKDF',
				hash: 'SHA-256',
				salt: salt as Uint8Array<ArrayBuffer>,
				info: info as Uint8Array<ArrayBuffer>
			},
			key,
			bits
		)
	);
}

export async function decrypt(
	body: Uint8Array,
	device: CryptoKeyPair,
	devicePublic: Uint8Array,
	authSecret: Uint8Array
): Promise<string> {
	const salt = body.slice(0, 16);
	const idLen = body[20];
	const asPublic = body.slice(21, 21 + idLen);
	const ciphertext = body.slice(21 + idLen);
	const senderKey = await crypto.subtle.importKey(
		'raw',
		asPublic,
		{ name: 'ECDH', namedCurve: 'P-256' },
		false,
		[]
	);
	const shared = new Uint8Array(
		await crypto.subtle.deriveBits({ name: 'ECDH', public: senderKey }, device.privateKey, 256)
	);
	const ikm = await hkdf(
		shared,
		authSecret,
		concat(encoder.encode('WebPush: info\0'), devicePublic, asPublic),
		256
	);
	const cek = await hkdf(ikm, salt, encoder.encode('Content-Encoding: aes128gcm\0'), 128);
	const nonce = await hkdf(ikm, salt, encoder.encode('Content-Encoding: nonce\0'), 96);
	const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
	const record = new Uint8Array(
		await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, aes, ciphertext)
	);
	// Strip the delimiter (0x02) and any zero padding before it.
	let end = record.length;
	while (end > 0 && record[end - 1] === 0) end--;
	expect(record[end - 1]).toBe(2);
	return decoder.decode(record.slice(0, end - 1));
}

/** A device: a fresh P-256 key and a 16-byte auth secret, as a browser makes. */
export async function makeDevice() {
	const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
		'deriveBits'
	])) as CryptoKeyPair;
	const publicRaw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
	const authSecret = crypto.getRandomValues(new Uint8Array(16));
	return {
		pair,
		publicRaw,
		authSecret,
		keys: { p256dh: b64urlEncode(publicRaw), auth: b64urlEncode(authSecret) },
		read: (body: Uint8Array) => decrypt(body, pair, publicRaw, authSecret)
	};
}

export async function makeVapid(): Promise<{ key: VapidKey; verify: CryptoKey; secret: string }> {
	const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
		'sign',
		'verify'
	])) as CryptoKeyPair;
	const secret = JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey));
	const key = (await parseVapidKey(secret))!;
	return { key, verify: pair.publicKey, secret };
}
