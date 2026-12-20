// The keyboard when Add opens, on a phone (#402).
//
// The Add page puts the cursor in its search field when it opens. On a desktop that is
// enough. iOS Safari raises the keyboard only for focus that is set inside the tap itself,
// and the page doesn't exist yet at that moment: it is loaded after the tap, so its own
// focus() is too late and the field gets neither the cursor nor the keyboard.
//
// The usual way round it, used here: in the tap, focus a throwaway input (that raises the
// keyboard), keep that focus through the navigation, and when the Add page's real field
// exists, move focus to it. Focus moving from one input to another leaves the keyboard up.
//
// Two things make it hold:
//  - SvelteKit blurs the focused element just before it renders the next page, which would
//    put the keyboard away again, so the link that was tapped is marked keepfocus for that
//    one click (SvelteKit reads the attribute in its own click handler).
//  - The input is removed as soon as the real one has focus, and after HOLD_MS if no page
//    ever claims it (a navigation that never finished), so it can't linger.
//
// Only on a touch device, and only when online (offline the field is disabled and takes
// focus later, so a keyboard raised now would be put away again). A desktop never sees it.

import { opensAddForSearch } from './add-actions';

const MARK = 'data-focus-bridge';
const KEEP_FOCUS = 'data-sveltekit-keepfocus';

/** Longest the throwaway input keeps focus when nothing takes it over. */
export const HOLD_MS = 4000;

let bridge: HTMLInputElement | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Whether this is the throwaway input, so the Add page can tell it from "something else has focus". */
export function isFocusBridge(el: Element | null): boolean {
	return el?.hasAttribute(MARK) ?? false;
}

/** Focus a throwaway input, which raises the keyboard. Call it inside a tap. */
export function holdKeyboard(): void {
	clearTimeout(timer);
	if (!bridge?.isConnected) {
		const input = document.createElement('input');
		// The same kind of field as the real one, so the keyboard doesn't change shape when focus moves.
		input.type = 'search';
		input.setAttribute(MARK, '');
		input.setAttribute('aria-label', 'Search');
		input.tabIndex = -1;
		input.autocomplete = 'off';
		// Out of the way and invisible, but at 16px: iOS zooms the page into a smaller field.
		Object.assign(input.style, {
			position: 'fixed',
			top: '0',
			left: '0',
			width: '1px',
			height: '1px',
			padding: '0',
			border: '0',
			opacity: '0',
			fontSize: '16px',
			pointerEvents: 'none'
		});
		document.body.append(input);
		bridge = input;
	}
	bridge.focus({ preventScroll: true });
	timer = setTimeout(releaseKeyboard, HOLD_MS);
}

/** Remove the throwaway input. Call it after the real field has taken focus. */
export function releaseKeyboard(): void {
	clearTimeout(timer);
	bridge?.remove();
	bridge = null;
}

/**
 * A click listener for the whole document, in the capture phase so it runs before
 * SvelteKit's own: if the click is a plain tap on a link that opens Add for searching,
 * raise the keyboard now (see the top of this file).
 */
export function holdKeyboardForClick(e: MouseEvent, from: URL = new URL(location.href)): void {
	if (e.defaultPrevented || e.button !== 0) return;
	if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
	if (!(e.target instanceof Element)) return;
	const link = e.target.closest('a[href]');
	if (!(link instanceof HTMLAnchorElement)) return;
	if ((link.target && link.target !== '_self') || link.hasAttribute('download')) return;
	if (!opensAddForSearch(link.href, from)) return;
	if (!navigator.onLine) return;
	if (!window.matchMedia?.('(any-pointer: coarse)').matches) return;

	holdKeyboard();
	// Only for this click: SvelteKit has read it by the time this timeout runs.
	link.setAttribute(KEEP_FOCUS, '');
	setTimeout(() => link.removeAttribute(KEEP_FOCUS));
}
