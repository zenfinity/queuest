/** The methods a request with a JSON body is sent with. */
export type JsonMethod = 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/**
 * Request options for sending `body` as JSON (#386): the method, the one
 * header and the stringified body, which used to be typed out at every call
 * site. It is just options, so it works with any `fetch`, including the
 * injected ones (`push.ts`'s `env.api`) and a plain `fetch` where a 401 must
 * not flag an expired sign-in (signing in); add what else a call needs by
 * spreading it: `{ ...jsonInit('POST', body), keepalive: true }`.
 */
export function jsonInit(method: JsonMethod, body: unknown): RequestInit {
	return {
		method,
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body)
	};
}

/**
 * The message from a failed API response. API routes return `{ error: string }`
 * JSON bodies on failure (see lib/server/api.ts); anything else (not JSON, no
 * `error`) gets `fallback`.
 */
export async function errorMessageOf(res: Response, fallback: string): Promise<string> {
	try {
		const data: unknown = await res.json();
		if (
			data &&
			typeof data === 'object' &&
			typeof (data as { error?: unknown }).error === 'string'
		) {
			return (data as { error: string }).error;
		}
	} catch {
		// non-JSON body
	}
	return fallback;
}

/** Throws when the response failed, with the server's message (or the status text). */
export async function throwIfNotOk(res: Response): Promise<void> {
	if (res.ok) return;
	throw new Error(await errorMessageOf(res, res.statusText));
}

/** True for the DOMException IndexedDB throws when a unique-index write collides with an existing row. */
export function isConstraintError(e: unknown): boolean {
	return e instanceof DOMException && e.name === 'ConstraintError';
}
