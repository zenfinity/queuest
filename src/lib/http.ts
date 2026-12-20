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
