import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
	HOLD_MS,
	holdKeyboard,
	holdKeyboardForClick,
	isFocusBridge,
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
