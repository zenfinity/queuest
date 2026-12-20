/**
 * Sending a Web Push message from a Worker (#378), on WebCrypto alone: no
 * library, nothing that needs Node. Three standards, each small:
 *
 *  - RFC 8292 (VAPID): the Worker proves who it is to the push service with a
 *    short-lived ES256 JWT, signed by a key only the Worker holds.
 *  - RFC 8291 + 8188 (aes128gcm): the payload is encrypted to the device's own
 *    key, so the push service that carries it (Google, Mozilla, Apple, ...) can
 *    see that a message exists, its size and when, never what it says.
 *  - RFC 8030: the HTTP request itself, and what its status means.
 *
 * Everything here takes its clock, its randomness and its `fetch` as arguments
 * so the one thing that can't be eyeballed, the bytes, is pinned to the RFC's
 * own worked example in the tests.
 */
import { b64urlDecode, b64urlEncode } from '$lib/base64url';

const encoder = new TextEncoder();

/** Concatenates byte arrays into one. */
function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

// ── VAPID key ────────────────────────────────────────────────────────────────

/** The Worker's signing key, plus the public half in the form a browser's
 *  `applicationServerKey` and the push service both want (65-byte uncompressed
 *  point, base64url). */
export interface VapidKey {
	privateKey: CryptoKey;
	publicKey: string;
}

/**
 * Reads the `VAPID_PRIVATE_KEY` secret: one P-256 key as a JWK (`{kty, crv, x,
 * y, d}`), which `scripts/generate-vapid-keys.mjs` prints. A JWK carries its own
 * public half, so the public key is derived here instead of being a second
 * setting that could drift from the first. Resolves to null for anything that
 * isn't one, so a bad secret means "push is off", not a 500.
 *
 * Remembers the last secret it was given: a secret doesn't change while an
 * isolate lives, so the routes that read it (Settings and the notify signal) share
 * one parse and import instead of repeating them on every request.
 */
export function parseVapidKey(raw: string | undefined): Promise<VapidKey | null> {
	if (lastVapid && lastVapid.raw === raw) return lastVapid.key;
	const key = importVapidKey(raw);
	lastVapid = { raw, key };
	return key;
}

let lastVapid: { raw: string | undefined; key: Promise<VapidKey | null> } | undefined;

async function importVapidKey(raw: string | undefined): Promise<VapidKey | null> {
	if (!raw) return null;
	try {
		const jwk = JSON.parse(raw) as Record<string, unknown>;
		const { kty, crv, x, y, d } = jwk;
		if (kty !== 'EC' || crv !== 'P-256') return null;
		if (typeof x !== 'string' || typeof y !== 'string' || typeof d !== 'string') return null;
		const xb = b64urlDecode(x);
		const yb = b64urlDecode(y);
		if (xb.length !== 32 || yb.length !== 32) return null;
		const privateKey = await crypto.subtle.importKey(
			'jwk',
			{ kty, crv, x, y, d },
			{ name: 'ECDSA', namedCurve: 'P-256' },
			false,
			['sign']
		);
		return { privateKey, publicKey: b64urlEncode(concat(Uint8Array.of(4), xb, yb)) };
	} catch {
		return null;
	}
}

const JWT_LIFETIME_SECONDS = 12 * 60 * 60; // RFC 8292 allows up to 24h

/**
 * The `Authorization` header: `vapid t=<jwt>, k=<public key>`. The JWT's `aud`
 * is the push service's origin (so the token is useless anywhere else), and its
 * `sub` is a way for the service to reach whoever runs this, which is the app's
 * own origin here, not a person's address.
 */
export async function vapidAuthorization(
	key: VapidKey,
	endpoint: string,
	subject: string,
	nowMs: number
): Promise<string> {
	const header = b64urlEncode(encoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
	const claims = b64urlEncode(
		encoder.encode(
			JSON.stringify({
				aud: new URL(endpoint).origin,
				exp: Math.floor(nowMs / 1000) + JWT_LIFETIME_SECONDS,
				sub: subject
			})
		)
	);
	const signingInput = `${header}.${claims}`;
	// WebCrypto's ECDSA output is already the raw r||s (64 bytes) a JWS wants.
	const signature = new Uint8Array(
		await crypto.subtle.sign(
			{ name: 'ECDSA', hash: 'SHA-256' },
			key.privateKey,
			encoder.encode(signingInput)
		)
	);
	return `vapid t=${signingInput}.${b64urlEncode(signature)}, k=${key.publicKey}`;
}

// ── Payload encryption (RFC 8291, aes128gcm) ─────────────────────────────────

/** A device's half of the key agreement, as `PushSubscription.toJSON()` gives it. */
export interface PushKeys {
	/** The device's P-256 public key: 65 bytes, base64url. */
	p256dh: string;
	/** The device's 16-byte authentication secret, base64url. */
	auth: string;
}

/** Are these the shapes the encryption needs: a 65-byte uncompressed P-256 point
 *  (first byte 4) and a 16-byte auth secret, both base64url? Checked when a
 *  device registers, so a bad one is refused then, and again when sending, for
 *  any row that predates the rule. */
export function isValidPushKeys(keys: PushKeys): boolean {
	try {
		const pub = b64urlDecode(keys.p256dh);
		return pub.length === 65 && pub[0] === 4 && b64urlDecode(keys.auth).length === 16;
	} catch {
		return false;
	}
}

const RECORD_SIZE = 4096;
/** One record: the payload, a 1-byte delimiter and a 16-byte GCM tag must fit,
 *  after the 86-byte header. Anything near this is not a notification. */
export const MAX_PAYLOAD_BYTES = 3800;

function u32(n: number): Uint8Array {
	return Uint8Array.of((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
}

async function hkdf(
	ikm: Uint8Array<ArrayBuffer>,
	salt: Uint8Array<ArrayBuffer>,
	info: Uint8Array<ArrayBuffer>,
	bits: number
): Promise<Uint8Array<ArrayBuffer>> {
	const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
	return new Uint8Array(
		await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bits)
	);
}

/**
 * Encrypts `plaintext` to a device and returns the request body: the 86-byte
 * header (salt, record size, the sender's one-off public key) followed by one
 * AES-128-GCM record. `ephemeral` and `salt` exist so a test can reproduce the
 * RFC's worked example; in use both are random, per message.
 */
export async function encryptPayload(
	plaintext: Uint8Array,
	keys: PushKeys,
	options: { ephemeral?: CryptoKeyPair; salt?: Uint8Array<ArrayBuffer> } = {}
): Promise<Uint8Array<ArrayBuffer>> {
	if (plaintext.length > MAX_PAYLOAD_BYTES) throw new Error('Push payload too large');
	if (!isValidPushKeys(keys)) throw new Error('Invalid push subscription keys');
	const uaPublic = b64urlDecode(keys.p256dh);
	const authSecret = b64urlDecode(keys.auth);

	const sender =
		options.ephemeral ??
		((await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
			'deriveBits'
		])) as CryptoKeyPair);
	const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', sender.publicKey));
	const uaKey = await crypto.subtle.importKey(
		'raw',
		uaPublic,
		{ name: 'ECDH', namedCurve: 'P-256' },
		false,
		[]
	);
	const shared = new Uint8Array(
		await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, sender.privateKey, 256)
	);

	// RFC 8291 §3.4: mix the auth secret into the ECDH secret...
	const keyInfo = concat(encoder.encode('WebPush: info\0'), uaPublic, asPublic);
	const ikm = await hkdf(shared, authSecret, keyInfo, 256);
	// ...then RFC 8188: derive this message's key and nonce from a fresh salt.
	const salt = options.salt ?? crypto.getRandomValues(new Uint8Array(16));
	const cek = await hkdf(ikm, salt, encoder.encode('Content-Encoding: aes128gcm\0'), 128);
	const nonce = await hkdf(ikm, salt, encoder.encode('Content-Encoding: nonce\0'), 96);

	// 0x02 marks the last (here: only) record; no padding.
	const record = concat(plaintext, Uint8Array.of(2));
	const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
	const ciphertext = new Uint8Array(
		await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, record)
	);

	return concat(salt, u32(RECORD_SIZE), Uint8Array.of(asPublic.length), asPublic, ciphertext);
}

// ── Where a subscription may point ───────────────────────────────────────────

/** The push services browsers actually use. A subscription's endpoint is
 *  supplied by whoever registers it, and the Worker will POST to it with a
 *  token signed by its own key, so it may only be one of these, never an
 *  arbitrary URL. Matched on the whole hostname, so `evil-fcm.googleapis.com.x`
 *  does not pass. */
const PUSH_HOSTS: readonly { host: string; subdomains: boolean }[] = [
	{ host: 'fcm.googleapis.com', subdomains: false }, // Chrome, Edge-on-Android, Brave, Opera, Samsung
	{ host: 'push.services.mozilla.com', subdomains: true }, // Firefox (updates.push.services.mozilla.com)
	{ host: 'push.apple.com', subdomains: true }, // Safari, and Home Screen apps on iOS (web.push.apple.com)
	{ host: 'notify.windows.com', subdomains: true } // Edge on Windows (WNS)
];

/** The longest endpoint URL accepted, wherever one comes in. */
export const MAX_ENDPOINT_LENGTH = 1024;

export function isAllowedPushEndpoint(endpoint: unknown): endpoint is string {
	if (typeof endpoint !== 'string' || endpoint.length > MAX_ENDPOINT_LENGTH) return false;
	let url: URL;
	try {
		url = new URL(endpoint);
	} catch {
		return false;
	}
	if (url.protocol !== 'https:' || url.username || url.password) return false;
	if (url.port && url.port !== '443') return false;
	const host = url.hostname.toLowerCase();
	return PUSH_HOSTS.some((h) => host === h.host || (h.subdomains && host.endsWith(`.${h.host}`)));
}

// ── Sending ──────────────────────────────────────────────────────────────────

/** What a send came to, in the only terms the caller needs:
 *  - `sent`: the push service took it.
 *  - `gone`: it says (404/410) this subscription no longer exists, so forget it.
 *  - `failed`: anything else (down, throttling, a refusal). The subscription
 *    stays; nothing says it is dead.
 */
export type PushOutcome = 'sent' | 'gone' | 'failed';

export interface SendOptions {
	vapid: VapidKey;
	/** An https URL or `mailto:` the push service can contact. */
	subject: string;
	/** Seconds the service may hold the message for an offline device. Required:
	 *  how long an alert stays worth showing is the caller's call (see
	 *  `PUSH_TTL_SECONDS`), not a default here. */
	ttl: number;
	/** A later message with the same topic replaces an undelivered earlier one
	 *  (RFC 8030 §5.4): up to 32 characters of base64url. */
	topic?: string;
	fetchImpl?: typeof fetch;
	now?: number;
	timeoutMs?: number;
}

/**
 * Encrypts `payload` to one subscription and posts it. Never throws: a device
 * that can't be reached is an outcome, not an error, since one dead device must
 * not stop the next one being sent to. The endpoint is never logged: it is a
 * capability to wake that device.
 */
export async function sendWebPush(
	subscription: { endpoint: string } & PushKeys,
	payload: Uint8Array,
	options: SendOptions
): Promise<PushOutcome> {
	// Rows are validated when written; this is for any that predate the rule.
	if (!isAllowedPushEndpoint(subscription.endpoint)) return 'gone';

	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 8000);
	try {
		const body = await encryptPayload(payload, subscription);
		const headers: Record<string, string> = {
			Authorization: await vapidAuthorization(
				options.vapid,
				subscription.endpoint,
				options.subject,
				options.now ?? Date.now()
			),
			'Content-Encoding': 'aes128gcm',
			'Content-Type': 'application/octet-stream',
			TTL: String(options.ttl)
		};
		if (options.topic) headers.Topic = options.topic;

		const res = await (options.fetchImpl ?? fetch)(subscription.endpoint, {
			method: 'POST',
			headers,
			body,
			signal: controller.signal
		});
		if (res.status === 404 || res.status === 410) return 'gone';
		return res.ok ? 'sent' : 'failed';
	} catch {
		return 'failed';
	} finally {
		clearTimeout(timer);
	}
}

/** A stable, URL-safe topic (max 32 chars) for "this event on this list". */
export async function pushTopic(...parts: string[]): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', encoder.encode(parts.join('\0')));
	return b64urlEncode(new Uint8Array(digest) as Uint8Array<ArrayBuffer>).slice(0, 24);
}
