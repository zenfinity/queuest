// Makes the one secret web push needs (#378): a P-256 key pair, printed as a
// single-line JWK on stdout. That is the whole value of the Worker secret
// `VAPID_PRIVATE_KEY`; the public key a browser subscribes with is derived from
// it by the server, so there is nothing else to configure.
//
//   npm run --silent vapid:generate | npx wrangler pages secret put VAPID_PRIVATE_KEY --project-name queuest
//
// The key goes straight from here into wrangler's stdin, so it is never in a
// file, in shell history or on screen. Run it again to make a new one, but know
// that replacing a key stops every device's existing subscription from working
// (the push services tie a subscription to the key it was made with): each
// device has to turn "Notify this device" off and on again.
//
// Nothing is printed on stdout but the key, so it pipes cleanly. The public half
// goes to stderr, which is safe to show and handy to compare against
// GET /api/push after the deploy.
import { webcrypto } from 'node:crypto';
import process from 'node:process';

const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
	'sign',
	'verify'
]);
const { kty, crv, x, y, d } = await webcrypto.subtle.exportKey('jwk', pair.privateKey);

const publicKey = Buffer.concat([
	Buffer.from([4]),
	Buffer.from(x, 'base64url'),
	Buffer.from(y, 'base64url')
]).toString('base64url');

process.stdout.write(`${JSON.stringify({ kty, crv, x, y, d })}\n`);
process.stderr.write(`Public key (not secret): ${publicKey}\n`);
