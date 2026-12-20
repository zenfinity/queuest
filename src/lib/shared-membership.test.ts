import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SharedCollection } from './collection-actions';
import type { CollectionItem } from './collection-sync';

const loadCollectionItems = vi.fn();
vi.mock('./collection-actions', () => ({
	loadCollectionItems: (...args: unknown[]) => loadCollectionItems(...args)
}));

import { loadSharedMembership } from './shared-membership';

const ALICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BOB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function coll(id: string, over: Partial<SharedCollection> = {}): SharedCollection {
	return {
		id,
		name: `List ${id}`,
		color: null,
		ownerUserId: ALICE,
		role: 'owner',
		wrappedKey: 'k',
		dekVersion: 1,
		memberDekVersion: 1,
		...over
	};
}

function item(tmdb_id: number, over: Record<string, unknown> = {}): CollectionItem {
	return { tmdb_id, media_type: 'movie', ...over } as unknown as CollectionItem;
}

const asked = (who: string) => ({ [who]: { state: 'asked', at: '2026-01-01T00:00:00.000Z' } });

/** Each list id answers with its items; a list in `failing` reports an error and returns nothing. */
function serve(byId: Record<string, CollectionItem[]>, failing: string[] = []) {
	loadCollectionItems.mockImplementation(
		async (c: SharedCollection, deps: { setError: (e: string) => void }) => {
			if (failing.includes(c.id)) {
				deps.setError('Could not load this collection.');
				return { items: [], ballots: {} };
			}
			return { items: byId[c.id] ?? [], ballots: {} };
		}
	);
}

beforeEach(() => {
	// A block, not an arrow that returns the mock: vitest would take a returned
	// function for a teardown and call it after each test.
	loadCollectionItems.mockReset();
});

describe('loadSharedMembership', () => {
	it('groups the shared lists each title is on, keyed by the title, in list order', async () => {
		serve({ a: [item(1), item(2)], b: [item(2)] });

		const { membership } = await loadSharedMembership([coll('a'), coll('b')], {
			a: '#111111',
			b: '#222222'
		});

		expect(membership.get('movie:1')).toEqual([{ id: 'a', name: 'List a', color: '#111111' }]);
		expect(membership.get('movie:2')).toEqual([
			{ id: 'a', name: 'List a', color: '#111111' },
			{ id: 'b', name: 'List b', color: '#222222' }
		]);
		expect(membership.has('movie:3')).toBe(false);
	});

	it('keeps a movie and a show with the same TMDB id apart', async () => {
		serve({ a: [item(5), { ...item(5), media_type: 'tv' } as CollectionItem] });
		const { membership } = await loadSharedMembership([coll('a')], {});
		expect([...membership.keys()].sort()).toEqual(['movie:5', 'tv:5']);
	});

	it('uses the color it was given for a list, and the list’s own when it has none', async () => {
		serve({ a: [item(1)], b: [item(1)] });

		const { membership } = await loadSharedMembership(
			[coll('a'), coll('b', { color: '#abcdef' })],
			{ a: '#123456' }
		);

		const chips = membership.get('movie:1')!;
		expect(chips.find((c) => c.id === 'a')!.color).toBe('#123456');
		expect(chips.find((c) => c.id === 'b')!.color).toBe('#abcdef');
	});

	it('hands back the lists that loaded, with their items, for the watched-state reconcile', async () => {
		const a = coll('a');
		const items = [item(1)];
		serve({ a: items });

		const { loaded } = await loadSharedMembership([a], {});

		expect(loaded).toEqual([{ collection: a, items }]);
	});

	it('skips a list that fails to open and still loads the rest, without raising anything', async () => {
		serve({ a: [item(1)], c: [item(3)] }, ['b']);

		const result = await loadSharedMembership([coll('a'), coll('b'), coll('c')], {});

		expect(result.loaded.map((l) => l.collection.id)).toEqual(['a', 'c']);
		expect([...result.membership.keys()].sort()).toEqual(['movie:1', 'movie:3']);
		expect(Object.keys(result.requestCounts).sort()).toEqual(['a', 'c']);
	});

	it('opens every list in turn, quietly: no busy flag, no error shown', async () => {
		serve({ a: [], b: [] });
		await loadSharedMembership([coll('a'), coll('b')], {});

		expect(loadCollectionItems).toHaveBeenCalledTimes(2);
		const [, deps] = loadCollectionItems.mock.calls[0] as [
			SharedCollection,
			{ setBusy: (b: boolean) => void; setError: (e: string) => void }
		];
		expect(() => {
			deps.setBusy(true);
			deps.setError('x');
		}).not.toThrow();
	});

	describe('removal requests waiting on the owner (#376)', () => {
		it('counts, per list the account owns, the titles that have a request waiting', async () => {
			serve({
				mine: [
					item(1, { removal_requests: asked(BOB) }),
					item(2, { removal_requests: asked(BOB) }),
					item(3)
				]
			});

			const { requestCounts } = await loadSharedMembership([coll('mine')], {});

			expect(requestCounts).toEqual({ mine: 2 });
		});

		it('counts a title once however many members asked, and not one that is already removed', async () => {
			serve({
				mine: [
					item(1, { removal_requests: { ...asked(BOB), ...asked('c') } }),
					item(2, { removal_requests: asked(BOB), deleted_at: '2026-01-02T00:00:00.000Z' })
				]
			});

			expect((await loadSharedMembership([coll('mine')], {})).requestCounts).toEqual({ mine: 1 });
		});

		it('says 0 for an owned list with none, and says nothing for a list the account does not own', async () => {
			serve({
				mine: [item(1)],
				theirs: [item(1, { removal_requests: asked(BOB) })]
			});

			const { requestCounts } = await loadSharedMembership(
				[coll('mine'), coll('theirs', { role: 'member', ownerUserId: BOB })],
				{}
			);

			expect(requestCounts).toEqual({ mine: 0 });
		});

		it('says nothing for an owned list that failed to open: that is not a count of zero', async () => {
			serve({}, ['mine']);
			expect((await loadSharedMembership([coll('mine')], {})).requestCounts).toEqual({});
		});
	});

	it('is empty for an account with no shared lists', async () => {
		const result = await loadSharedMembership([], {});
		expect(result.membership.size).toBe(0);
		expect(result.loaded).toEqual([]);
		expect(result.requestCounts).toEqual({});
		expect(loadCollectionItems).not.toHaveBeenCalled();
	});
});
