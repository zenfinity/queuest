/**
 * What a shared list's id looks like: a v4 uuid, which is what the server mints
 * with `crypto.randomUUID()` when a list is created. One definition for both
 * sides that check one: the server, for an id that arrives in a request, and the
 * push payload (so the service worker), for one it was sent. It lives outside
 * `server/` because the service worker imports it too.
 */
const COLLECTION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidCollectionId(id: unknown): id is string {
	return typeof id === 'string' && COLLECTION_ID_RE.test(id);
}
