import { describe, it, expect } from 'vitest';
import {
	LIST_NAME_MAX,
	NOTIFY_KINDS,
	buildPushPayload,
	clickTarget,
	describePush,
	isNotifyKind,
	listUrl,
	parsePushPayload
} from './push-payload';

const LIST = '11111111-1111-4111-8111-111111111111';

describe('buildPushPayload', () => {
	it('is the kind, the list’s name and the list’s id, and nothing else', () => {
		const payload = buildPushPayload('removal_request', 'Movie night', LIST);
		expect(payload).toEqual({ v: 1, kind: 'removal_request', list: 'Movie night', listId: LIST });
		expect(Object.keys(payload).sort()).toEqual(['kind', 'list', 'listId', 'v']);
	});

	it('trims and caps the name, so a long one stays a short notification', () => {
		expect(buildPushPayload('removal_request', '  Movie night  ', LIST).list).toBe('Movie night');
		const long = buildPushPayload('removal_request', 'x'.repeat(500), LIST);
		expect(long.list).toHaveLength(LIST_NAME_MAX);
	});

	it('stays far inside what one push record can carry, whatever the name', () => {
		const bytes = new TextEncoder().encode(
			JSON.stringify(buildPushPayload('removal_request', '🎬'.repeat(500), LIST))
		);
		expect(bytes.length).toBeLessThan(1000);
	});
});

describe('isNotifyKind', () => {
	it('knows the kinds there are words for', () => {
		for (const kind of NOTIFY_KINDS) expect(isNotifyKind(kind)).toBe(true);
		for (const other of ['new_season', '', null, undefined, 3, {}]) {
			expect(isNotifyKind(other)).toBe(false);
		}
	});
});

describe('parsePushPayload', () => {
	const good = { v: 1, kind: 'removal_request', list: 'Movie night', listId: LIST };

	it('reads what buildPushPayload wrote', () => {
		expect(parsePushPayload(good)).toEqual(good);
	});

	it('drops any field it did not expect instead of carrying it', () => {
		const read = parsePushPayload({ ...good, title: 'Secret', requester: 'bob@example.com' });
		expect(read).toEqual(good);
		expect(JSON.stringify(read)).not.toContain('Secret');
	});

	it('is null for anything that is not exactly this: a push comes from outside the worker', () => {
		for (const bad of [
			null,
			undefined,
			'text',
			42,
			[],
			{},
			{ ...good, v: 2 },
			{ ...good, kind: 'new_season' },
			{ ...good, list: 7 },
			{ ...good, listId: 7 },
			{ ...good, listId: '../../settings' },
			{ ...good, listId: `${LIST}/../x` },
			// a uuid, but not the kind lists have (v4): the one rule for a list id
			{ ...good, listId: '11111111-1111-1111-8111-111111111111' },
			{ ...good, list: undefined }
		]) {
			expect(parsePushPayload(bad), JSON.stringify(bad)).toBeNull();
		}
	});
});

describe('describePush', () => {
	it('says a removal request in the list, and opens that list', () => {
		const view = describePush(buildPushPayload('removal_request', 'Movie night', LIST));
		expect(view.title).toBe('Queuest');
		expect(view.body).toBe('A removal request in Movie night');
		expect(view.url).toBe(`/lists?shared=${LIST}`);
	});

	it('says nothing about a title or a person: it has neither to say', () => {
		const view = describePush(buildPushPayload('removal_request', 'Movie night', LIST));
		expect(Object.keys(view).sort()).toEqual(['body', 'tag', 'title', 'url']);
	});

	it('tags by list and kind, so a burst about one list is one notification', () => {
		const a = describePush(buildPushPayload('removal_request', 'Movie night', LIST));
		const again = describePush(buildPushPayload('removal_request', 'Movie night', LIST));
		const other = describePush(
			buildPushPayload('removal_request', 'Other', '22222222-2222-4222-8222-222222222222')
		);
		expect(a.tag).toBe(again.tag);
		expect(a.tag).not.toBe(other.tag);
	});

	it('copes with a list that has no name', () => {
		expect(describePush(buildPushPayload('removal_request', '   ', LIST)).body).toBe(
			'A removal request on a list'
		);
	});

	it('still shows something for a push it cannot read, because a silent one costs the permission', () => {
		const view = describePush(null);
		expect(view.title).toBe('Queuest');
		expect(view.body.length).toBeGreaterThan(0);
		expect(view.url).toBe('/lists');
	});
});

describe('listUrl', () => {
	it('opens the shared list, which the Lists page reveals and scrolls to', () => {
		expect(listUrl(LIST)).toBe(`/lists?shared=${LIST}`);
	});
});

describe('clickTarget', () => {
	it('opens the notification’s own path, under the app’s base', () => {
		expect(clickTarget({ url: `/lists?shared=${LIST}` }, '')).toBe(`/lists?shared=${LIST}`);
		expect(clickTarget({ url: '/lists' }, '/queuest')).toBe('/queuest/lists');
	});

	it('only ever opens a path on this origin', () => {
		for (const url of [
			'https://evil.example/',
			'//evil.example/path',
			'/\\evil.example/path',
			'javascript:alert(1)',
			'lists',
			'',
			42,
			null,
			undefined
		]) {
			expect(clickTarget({ url }, ''), String(url)).toBe('/lists');
		}
		expect(clickTarget(undefined, '')).toBe('/lists');
		expect(clickTarget('x', '')).toBe('/lists');
	});
});
