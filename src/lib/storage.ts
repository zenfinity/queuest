// Typed-read helpers for localStorage with validation
// Ensures parsed JSON matches the expected type/shape, not just that parsing didn't throw

/**
 * A stored string, or `fallback` when there is none or storage can't be read.
 * Not validated: the value is whatever was last written, cast to `T`, so a
 * caller that needs one of a fixed set should check it (these are the sort and
 * view preferences, which only the app itself writes). (#387: the Queue and
 * Lists pages each had this as `loadPref`.)
 */
export function readString<T extends string>(key: string, fallback: T): T {
	try {
		return (localStorage.getItem(key) as T) ?? fallback;
	} catch {
		return fallback;
	}
}

export function readNumber(key: string, fallback: number): number {
	try {
		const v = localStorage.getItem(key);
		if (!v) return fallback;
		const parsed = JSON.parse(v);
		return typeof parsed === 'number' ? parsed : fallback;
	} catch {
		return fallback;
	}
}

export function readBoolean(key: string, fallback: boolean): boolean {
	try {
		const v = localStorage.getItem(key);
		if (!v) return fallback;
		const parsed = JSON.parse(v);
		return typeof parsed === 'boolean' ? parsed : fallback;
	} catch {
		return fallback;
	}
}

export function readRecord(key: string, fallback: Record<string, string>): Record<string, string> {
	try {
		const v = localStorage.getItem(key);
		if (!v) return fallback;
		const parsed = JSON.parse(v);
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback;
		// Validate all values are strings
		for (const [, val] of Object.entries(parsed)) {
			if (typeof val !== 'string') return fallback;
		}
		return parsed as Record<string, string>;
	} catch {
		return fallback;
	}
}
