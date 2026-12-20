import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
	HOLD_MS,
	KEYBOARD_WAIT_MS,
	handOffTo,
	holdKeyboard,
	holdKeyboardForClick,
	isFocusBridge,
	keyboardIsUp,
	releaseKeyboard
} from './focus-bridge';

// The keyboard on a phone when Add opens (#402). Whether iOS Safari really raises the
// keyboard can't be tested here (it can't be reproduced outside an iPhone); what can be
// pinned is the mechanism that has to be in place for it: a throwaway input focused in
// the tap, SvelteKit told to leave focus alone for that one click, and the input gone again.

const FROM = new URL('/app', 'https://queuest.test');
const bridgeInDom = () => document.querySelector('input[data-focus-bridge]');

/** A link in the page, and a click on it (or on something inside it). */
function link(href: string, attrs: Record<string, string> = {}) {
	const a = document.createElement('a');
	// Against the page the click is "on", not jsdom's own address.
	a.setAttribute('href', new URL(href, FROM).href);
	for (const [k, v] of Object.entries(attrs)) a.setAttribute(k, v);
	const inner = document.createElement('span');
	a.append(inner);
	document.body.append(a);
	return { a, inner };
}

const listener = (e: MouseEvent) => holdKeyboardForClick(e, FROM);
// After the capture phase, so the click still looks unhandled to the listener above; it
// only stops jsdom trying to follow the link.
const noNavigate = (e: Event) => e.preventDefault();

/** A real click, which reaches the document's capture listener the way the layout's does. */
function tap(target: Element, init: MouseEventInit = {}) {
	target.dispatchEvent(
		new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init })
	);
}

function setDevice({ touch, online }: { touch: boolean; online: boolean }) {
	vi.stubGlobal(
		'matchMedia',
		vi.fn((q: string) => ({ matches: touch && q.includes('any-pointer: coarse') }))
	);
	vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online);
}

beforeEach(() => {
	vi.useFakeTimers();
	document.body.innerHTML = '';
	setDevice({ touch: true, online: true });
	document.addEventListener('click', listener, { capture: true });
	document.addEventListener('click', noNavigate);
});

afterEach(() => {
	document.removeEventListener('click', listener, { capture: true });
	document.removeEventListener('click', noNavigate);
	releaseKeyboard();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('the throwaway input', () => {
	it('is focused as soon as it is held, and is recognisable as the bridge', () => {
		holdKeyboard();
		const el = bridgeInDom();
		expect(el).not.toBeNull();
		expect(document.activeElement).toBe(el);
		expect(isFocusBridge(el)).toBe(true);
		expect(isFocusBridge(document.body)).toBe(false);
		expect(isFocusBridge(null)).toBe(false);
	});

	it('is a search field the same size as the real one wants, and invisible', () => {
		holdKeyboard();
		const el = bridgeInDom() as HTMLInputElement;
		expect(el.type).toBe('search');
		// Under 16px iOS zooms the page in on focus.
		expect(el.style.fontSize).toBe('16px');
		expect(el.style.opacity).toBe('0');
		expect(el.tabIndex).toBe(-1);
	});

	it('is one input however many times it is held', () => {
		holdKeyboard();
		holdKeyboard();
		expect(document.querySelectorAll('input[data-focus-bridge]')).toHaveLength(1);
	});

	it('goes when released, and focus goes with it', () => {
		holdKeyboard();
		releaseKeyboard();
		expect(bridgeInDom()).toBeNull();
		expect(document.activeElement).toBe(document.body);
	});

	it('goes by itself if no page ever takes it over', () => {
		holdKeyboard();
		vi.advanceTimersByTime(HOLD_MS - 1);
		expect(bridgeInDom()).not.toBeNull();
		vi.advanceTimersByTime(1);
		expect(bridgeInDom()).toBeNull();
	});

	it('is held again from the moment of the latest tap', () => {
		holdKeyboard();
		vi.advanceTimersByTime(HOLD_MS - 1);
		holdKeyboard();
		vi.advanceTimersByTime(HOLD_MS - 1);
		expect(bridgeInDom()).not.toBeNull();
	});
});

describe('a tap on a link to Add', () => {
	it('raises the keyboard in the tap, from anywhere inside the link', () => {
		const { inner } = link('/add');
		tap(inner);
		expect(bridgeInDom()).not.toBeNull();
		expect(document.activeElement).toBe(bridgeInDom());
	});

	it('also for a list’s own "+ Add"', () => {
		const { a } = link('/add?list=Weekend%20Picks');
		tap(a);
		expect(bridgeInDom()).not.toBeNull();
	});

	it('tells SvelteKit to keep focus for this click only', () => {
		const { a } = link('/add');
		tap(a);
		// SvelteKit reads it in its own click handler, which runs after this one.
		expect(a.hasAttribute('data-sveltekit-keepfocus')).toBe(true);
		vi.advanceTimersByTime(0);
		expect(a.hasAttribute('data-sveltekit-keepfocus')).toBe(false);
	});

	it.each([
		['a link to a search', '/add?q=batman'],
		['onboarding', '/add?onboarding=1'],
		['another page', '/lists'],
		['Add on another site', 'https://example.com/add']
	])('does nothing for %s', (_what, href) => {
		const { a } = link(href);
		tap(a);
		expect(bridgeInDom()).toBeNull();
		expect(a.hasAttribute('data-sveltekit-keepfocus')).toBe(false);
	});

	it.each([
		['a middle click', { button: 1 }],
		['a right click', { button: 2 }],
		['a command-click (a new tab)', { metaKey: true }],
		['a control-click', { ctrlKey: true }],
		['a shift-click (a new window)', { shiftKey: true }],
		['an alt-click (a download)', { altKey: true }]
	])('does nothing for %s: it is not an arrival on this page', (_what, init) => {
		const { a } = link('/add');
		tap(a, init);
		expect(bridgeInDom()).toBeNull();
	});

	it('does nothing for a link that opens elsewhere or downloads', () => {
		tap(link('/add', { target: '_blank' }).a);
		expect(bridgeInDom()).toBeNull();
		tap(link('/add', { download: '' }).a);
		expect(bridgeInDom()).toBeNull();
	});

	it('does nothing for a click that something already handled', () => {
		// Something earlier in the capture phase has dealt with it.
		const first = (e: Event) => e.preventDefault();
		document.addEventListener('click', first, { capture: true });
		document.removeEventListener('click', listener, { capture: true });
		document.addEventListener('click', listener, { capture: true });
		tap(link('/add').a);
		document.removeEventListener('click', first, { capture: true });
		expect(bridgeInDom()).toBeNull();
	});

	it('does nothing for a click that is not on a link', () => {
		const button = document.createElement('button');
		document.body.append(button);
		tap(button);
		expect(bridgeInDom()).toBeNull();
	});

	it('does nothing on a device with a mouse: there the page’s own focus is enough', () => {
		setDevice({ touch: false, online: true });
		tap(link('/add').a);
		expect(bridgeInDom()).toBeNull();
	});

	it('does nothing offline: the field is disabled then, and the cursor waits for the connection', () => {
		setDevice({ touch: true, online: false });
		tap(link('/add').a);
		expect(bridgeInDom()).toBeNull();
	});

	it('does nothing where matchMedia does not exist', () => {
		vi.stubGlobal('matchMedia', undefined);
		tap(link('/add').a);
		expect(bridgeInDom()).toBeNull();
	});
});

// What the keyboard looks like to a page: the visible area gets shorter and a resize
// event says so (797 to 401 on an iPhone in the Home Screen app). jsdom has no
// visualViewport, so this stands in for it.
const SCREEN = 800;
function fakeKeyboard() {
	const vv = Object.assign(new EventTarget(), { height: SCREEN });
	vi.stubGlobal('visualViewport', vv);
	vi.stubGlobal('innerHeight', SCREEN);
	return {
		vv,
		/** The keyboard comes up (or goes) and the page is told. */
		resizeTo(height: number) {
			vv.height = height;
			vv.dispatchEvent(new Event('resize'));
		}
	};
}

/** The Add page's search field, there once the page has loaded. */
function realField() {
	const input = document.createElement('input');
	input.type = 'search';
	document.body.append(input);
	return input;
}

/** Every focus change from now on, as `in:<what>` / `out:<what>->`, to see a gap or a bounce. */
function recordFocus() {
	const name = (el: EventTarget | null) =>
		!(el instanceof HTMLInputElement) ? 'nothing' : isFocusBridge(el) ? 'bridge' : 'field';
	const log: string[] = [];
	const onIn = (e: Event) => log.push(`in:${name(e.target)}`);
	const onOut = (e: Event) =>
		log.push(`out:${name(e.target)}->${name((e as FocusEvent).relatedTarget)}`);
	document.addEventListener('focusin', onIn, true);
	document.addEventListener('focusout', onOut, true);
	return {
		log,
		stop() {
			document.removeEventListener('focusin', onIn, true);
			document.removeEventListener('focusout', onOut, true);
		}
	};
}

describe('handing the keyboard to the real field', () => {
	it('knows the keyboard is up when the visible area is much shorter than the window', () => {
		const kb = fakeKeyboard();
		expect(keyboardIsUp()).toBe(false);
		kb.resizeTo(SCREEN - 99);
		expect(keyboardIsUp()).toBe(false); // the thin bar a hardware keyboard leaves
		kb.resizeTo(401);
		expect(keyboardIsUp()).toBe(true);
	});

	it('sees the keyboard in a Safari tab, where the window shrinks along with the visible area', () => {
		// Seen on an iPhone: 655 high before, 373 after, for both. Against the window alone the
		// keyboard was never "up", and focus only moved when the fallback ran out.
		const kb = fakeKeyboard();
		holdKeyboard();
		const field = realField();
		handOffTo(field);
		vi.stubGlobal('innerHeight', 401);
		kb.resizeTo(401);

		expect(document.activeElement).toBe(field);
		expect(bridgeInDom()).toBeNull();
	});

	it('measures from how tall the page was at the first tap, not at a second one', () => {
		const kb = fakeKeyboard();
		holdKeyboard();
		vi.stubGlobal('innerHeight', 401);
		kb.resizeTo(401);
		holdKeyboard(); // a second tap, with the keyboard already up
		const field = realField();
		handOffTo(field);

		expect(document.activeElement).toBe(field);
	});

	it('forgets that height once the throwaway input is gone', () => {
		const kb = fakeKeyboard();
		holdKeyboard();
		releaseKeyboard();
		vi.stubGlobal('innerHeight', 401);
		kb.resizeTo(401);

		expect(keyboardIsUp()).toBe(false);
	});

	it('says no where there is no visualViewport', () => {
		vi.stubGlobal('visualViewport', undefined);
		expect(keyboardIsUp()).toBe(false);
	});

	it('keeps the throwaway input until the keyboard is up, however long that takes', () => {
		// The bug on an iPhone: the page was there before the keyboard had started, and
		// moving focus then put the keyboard off for good.
		const kb = fakeKeyboard();
		holdKeyboard();
		const field = realField();
		handOffTo(field);

		expect(isFocusBridge(document.activeElement)).toBe(true);
		vi.advanceTimersByTime(KEYBOARD_WAIT_MS - 1);
		expect(isFocusBridge(document.activeElement)).toBe(true);
		expect(bridgeInDom()).not.toBeNull();
		expect(field).not.toBe(document.activeElement);

		kb.resizeTo(401);
		expect(document.activeElement).toBe(field);
	});

	it('then moves straight to the field, with no moment of nothing focused', () => {
		const kb = fakeKeyboard();
		holdKeyboard();
		const field = realField();
		const focus = recordFocus();
		handOffTo(field);
		kb.resizeTo(401);
		focus.stop();

		expect(focus.log).toEqual(['out:bridge->field', 'in:field']);
		expect(bridgeInDom()).toBeNull();
	});

	it('moves at once if the page arrives after the keyboard is already up (a slow connection)', () => {
		const kb = fakeKeyboard();
		holdKeyboard();
		kb.resizeTo(401);
		const field = realField();
		handOffTo(field);

		expect(document.activeElement).toBe(field);
		expect(bridgeInDom()).toBeNull();
	});

	it('ignores a resize that is not a keyboard', () => {
		const kb = fakeKeyboard();
		holdKeyboard();
		const field = realField();
		handOffTo(field);
		kb.resizeTo(SCREEN - 40);

		expect(isFocusBridge(document.activeElement)).toBe(true);
	});

	it('moves anyway after a while if the keyboard never shows (a hardware keyboard)', () => {
		fakeKeyboard();
		holdKeyboard();
		const field = realField();
		handOffTo(field);
		vi.advanceTimersByTime(KEYBOARD_WAIT_MS);

		expect(document.activeElement).toBe(field);
		expect(bridgeInDom()).toBeNull();
	});

	it('moves after a while where there is no visualViewport to ask', () => {
		vi.stubGlobal('visualViewport', undefined);
		holdKeyboard();
		const field = realField();
		handOffTo(field);
		expect(isFocusBridge(document.activeElement)).toBe(true);
		vi.advanceTimersByTime(KEYBOARD_WAIT_MS);

		expect(document.activeElement).toBe(field);
	});

	it('moves once, and stops listening and waiting afterwards', () => {
		const kb = fakeKeyboard();
		const remove = vi.spyOn(kb.vv, 'removeEventListener');
		holdKeyboard();
		const field = realField();
		handOffTo(field);
		kb.resizeTo(401);
		expect(remove).toHaveBeenCalledWith('resize', expect.any(Function));

		// Focus has moved on from the field, so another move would be seen.
		const other = realField();
		other.focus();
		kb.resizeTo(300);
		vi.advanceTimersByTime(KEYBOARD_WAIT_MS);
		expect(document.activeElement).toBe(other);
	});

	it('does not take focus from something the person tapped meanwhile', () => {
		const kb = fakeKeyboard();
		holdKeyboard();
		const field = realField();
		const other = realField();
		handOffTo(field);
		other.focus();
		kb.resizeTo(401);

		expect(document.activeElement).toBe(other);
		expect(bridgeInDom()).toBeNull();
	});

	it('does not take focus if the person put the keyboard away meanwhile', () => {
		const kb = fakeKeyboard();
		holdKeyboard();
		const field = realField();
		handOffTo(field);
		(document.activeElement as HTMLElement).blur();
		kb.resizeTo(401);

		expect(document.activeElement).toBe(document.body);
		expect(bridgeInDom()).toBeNull();
	});

	it('lets go if the page is gone by the time the keyboard is up', () => {
		const kb = fakeKeyboard();
		holdKeyboard();
		const field = realField();
		handOffTo(field);
		field.remove();
		kb.resizeTo(401);

		expect(bridgeInDom()).toBeNull();
		expect(document.activeElement).toBe(document.body);
	});

	it('gives up quietly if the safety timeout takes the throwaway input mid-wait (a very slow page)', () => {
		const kb = fakeKeyboard();
		const remove = vi.spyOn(kb.vv, 'removeEventListener');
		holdKeyboard();
		vi.advanceTimersByTime(HOLD_MS - 500);
		const field = realField();
		handOffTo(field);
		expect(remove).not.toHaveBeenCalled();
		vi.advanceTimersByTime(500);
		expect(bridgeInDom()).toBeNull();
		// Nothing left waiting for a keyboard that this move no longer has a use for.
		expect(remove).toHaveBeenCalledWith('resize', expect.any(Function));
		kb.resizeTo(401);
		vi.advanceTimersByTime(KEYBOARD_WAIT_MS);

		expect(document.activeElement).not.toBe(field);
	});

	it('is not undone by an older wait when a newer tap has raised the keyboard again', () => {
		fakeKeyboard();
		holdKeyboard();
		handOffTo(realField());
		holdKeyboard(); // a second tap, before the first move
		vi.advanceTimersByTime(KEYBOARD_WAIT_MS);

		expect(bridgeInDom()).not.toBeNull();
		expect(isFocusBridge(document.activeElement)).toBe(true);
	});

	it('carries what was typed into the throwaway input over to the field, as typing', () => {
		const kb = fakeKeyboard();
		holdKeyboard();
		const field = realField();
		const onInput = vi.fn();
		field.addEventListener('input', onInput);
		handOffTo(field);
		(bridgeInDom() as HTMLInputElement).value = 'arr';
		kb.resizeTo(401);

		expect(field.value).toBe('arr');
		expect(onInput).toHaveBeenCalledTimes(1);
	});

	it('does not overwrite what the field already holds', () => {
		const kb = fakeKeyboard();
		holdKeyboard();
		const field = realField();
		field.value = 'dune';
		handOffTo(field);
		(bridgeInDom() as HTMLInputElement).value = 'arr';
		kb.resizeTo(401);

		expect(field.value).toBe('dune');
	});

	describe('with no throwaway input (a desktop, or a tap that raised no keyboard)', () => {
		it('focuses the field at once', () => {
			fakeKeyboard();
			const field = realField();
			handOffTo(field);
			expect(document.activeElement).toBe(field);
		});

		it('leaves alone something else that has focus', () => {
			fakeKeyboard();
			const other = realField();
			other.focus();
			const field = realField();
			handOffTo(field);
			expect(document.activeElement).toBe(other);
		});
	});
});
