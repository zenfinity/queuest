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
// Three things make it hold:
//  - SvelteKit blurs the focused element just before it renders the next page, which would
//    put the keyboard away again, so the link that was tapped is marked keepfocus for that
//    one click (SvelteKit reads the attribute in its own click handler).
//  - The move waits for the keyboard (handOffTo). In an iPhone's Home Screen app the page
//    is there within about 40 ms and the keyboard takes about 170 ms to start; a move made
//    before it starts puts the keyboard off for good, and it never comes up. Waiting for
//    the keyboard itself, and not for a fixed time, holds for a slow connection (the page
//    arrives after the keyboard: the move is at once) and a fast one alike.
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

/** How long to wait for the keyboard before moving focus without it (a hardware keyboard shows none). */
export const KEYBOARD_WAIT_MS = 1500;

// The visible height shrinks by hundreds of pixels when the keyboard is up. The margin keeps
// the thin bar that a hardware keyboard leaves, and a browser's toolbars sliding in and out,
// from counting as one.
const KEYBOARD_MIN_PX = 100;

let bridge: HTMLInputElement | null = null;
// How tall the visible area was when the keyboard was asked for, before it was up.
let heightAtTap = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let cancelWait: (() => void) | undefined;

/** Whether this is the throwaway input, so the Add page can tell it from "something else has focus". */
export function isFocusBridge(el: Element | null): boolean {
	return el?.hasAttribute(MARK) ?? false;
}

/** Focus a throwaway input, which raises the keyboard. Call it inside a tap. */
export function holdKeyboard(): void {
	clearTimeout(timer);
	// A move still waiting for an earlier tap would otherwise release this one.
	cancelWait?.();
	if (!bridge?.isConnected) {
		heightAtTap = visibleHeight();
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
	cancelWait?.();
	bridge?.remove();
	bridge = null;
	heightAtTap = 0;
}

const visibleHeight = () => window.visualViewport?.height ?? window.innerHeight;

/**
 * Whether the on-screen keyboard is showing: it takes the bottom of the visible area.
 *
 * Measured against the taller of the window and the visible area as it was when the keyboard
 * was asked for. The window alone is not enough: in an iPhone's Home Screen app only the
 * visible area shrinks (797 to 401), but in a Safari tab the window shrinks with it (655 to
 * 373), so the two never differ and the keyboard would never be seen.
 */
export function keyboardIsUp(): boolean {
	const vv = window.visualViewport;
	return !!vv && vv.height < Math.max(window.innerHeight, heightAtTap) - KEYBOARD_MIN_PX;
}

/**
 * Give the Add page's search field the cursor, now that it exists.
 *
 * With nothing holding the keyboard (a desktop, or a tap that didn't raise one) that is
 * immediate, if nothing else has focus. With the throwaway input holding it, focus moves
 * only once the keyboard is up, or after KEYBOARD_WAIT_MS if it never comes (a hardware
 * keyboard, or a browser without visualViewport). Whatever the case the throwaway input is
 * gone afterwards, and anything typed into it while waiting goes into the field.
 */
export function handOffTo(input: HTMLInputElement): void {
	cancelWait?.();
	const active = document.activeElement;

	if (!isFocusBridge(active)) {
		if (!active || active === document.body) input.focus();
		releaseKeyboard();
		return;
	}

	// Only if the throwaway input still has focus: if the person has tapped elsewhere, the
	// cursor moving to the field now would be a surprise.
	const move = () => {
		if (input.isConnected && isFocusBridge(document.activeElement)) {
			const typed = bridge?.value ?? '';
			if (typed && !input.value) {
				input.value = typed;
				input.dispatchEvent(new Event('input', { bubbles: true }));
			}
			input.focus();
		}
		releaseKeyboard();
	};
	if (keyboardIsUp()) return move();

	const vv = window.visualViewport;
	const wait = setTimeout(finish, KEYBOARD_WAIT_MS);
	vv?.addEventListener('resize', check);
	cancelWait = stop;

	function check() {
		if (keyboardIsUp()) finish();
	}
	function stop() {
		vv?.removeEventListener('resize', check);
		clearTimeout(wait);
		cancelWait = undefined;
	}
	function finish() {
		stop();
		move();
	}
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
