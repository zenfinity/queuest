// One place for "copy this text". `navigator.clipboard` is missing or rejects in
// plenty of real situations (an insecure origin, a webview, a permissions
// policy, Safari outside a user gesture), and the callers that used it bare
// either did nothing or threw an unhandled rejection with no feedback (#318).
// Tries the async API first, then the legacy execCommand route, and says
// whether either worked so a caller can tell the person instead of guessing.

function legacyCopy(text: string): boolean {
	if (typeof document === 'undefined' || typeof document.execCommand !== 'function') return false;
	const area = document.createElement('textarea');
	area.value = text;
	area.setAttribute('readonly', '');
	// Off-screen rather than display:none — a hidden element can't be selected.
	area.style.position = 'fixed';
	area.style.top = '0';
	area.style.left = '-9999px';
	area.style.opacity = '0';
	document.body.appendChild(area);
	try {
		area.select();
		area.setSelectionRange(0, text.length);
		return document.execCommand('copy');
	} catch {
		return false;
	} finally {
		area.remove();
	}
}

/** Copies `text` to the clipboard; resolves true if it landed, false if both
 * the async clipboard API and the legacy fallback were unavailable or refused. */
export async function copyText(text: string): Promise<boolean> {
	try {
		if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {
		// fall through to the legacy path
	}
	return legacyCopy(text);
}
