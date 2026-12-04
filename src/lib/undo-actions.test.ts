import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';
import { generateKeypair, importPrivateKey, generateShareKey, importDek } from './crypto';
import {
	addItem,
	getAll,
	getAllIncludingDeleted,
	getItemByTmdbId,
	replaceAll,
	setNote,
	setSyncDek,
	setUserPrivateKey
} from './db';
import { clearPersonalActivity, readPersonalActivity, recordActivity } from './activity-log';
import type { ActivityEntry } from './activity';
import { loadCollectionItems } from './collection-actions';
import { setQueueColor, getQueueColors } from './queue-colors';
import {
	addItemToCollection,
	removeItemFromCollection,
	removeQueueItem,
	toggleSeasonProgress,
	toggleWatched
} from './queue-actions';
import { undoPersonalEntry, undoSharedEntry } from './undo-actions';
import { activeQueueTags } from './types';

// The test environment's localStorage is not a full one, so list colors get a store of their own.
const localStorageMock = (() => {
	let store: Record<string, string> = {};
	return {
		getItem: (key: string) => store[key] ?? null,
		setItem: (key: string, value: string) => {
			store[key] = value;
		},
		removeItem: (key: string) => {
			delete store[key];
		},
		clear: () => {
			store = {};
		}
	};
})();
vi.stubGlobal('localStorage', localStorageMock);

vi.mock('./keypair', () => ({ ensureKeypair: vi.fn() }));
import { ensureKeypair } from './keypair';

const ALICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BOB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const COLL = '11111111-1111-4111-8111-111111111111';

const deps = { setItems: () => {}, setBusy: () => {}, setError: () => {} };
const noop = { setBusy: () => {}, setError: () => {} };

let alice: Awaited<ReturnType<typeof generateKeypair>>;
let collectionDek: string;
let aliceWrapped: string;

beforeEach(async () => {
	vi.restoreAllMocks();
	alice = await generateKeypair();
	collectionDek = await generateShareKey();
	const { wrapKeyForMember } = await import('./crypto');
	aliceWrapped = await wrapKeyForMember(collectionDek, alice.publicKey);
	await setUserPrivateKey(await importPrivateKey(alice.privateKeyPkcs8));
	await setSyncDek(await importDek(await generateShareKey(), false));
	vi.mocked(ensureKeypair).mockResolvedValue(alice.publicKey);
	await replaceAll([], { silent: true });
	await clearPersonalActivity();
	localStorage.clear();
});

const movie = (tmdb_id: number, over: Record<string, unknown> = {}) => ({
	tmdb_id,
	media_type: 'movie' as const,
	title: `Movie ${tmdb_id}`,
	poster_path: null,
	overview: null,
	providers: [],
	runtime_minutes: 100,
	seasons: [],
	watched_seasons: [],
	...over
});

const show = (tmdb_id: number) =>
	movie(tmdb_id, {
		media_type: 'tv' as const,
		title: `Show ${tmdb_id}`,
		seasons: [1, 2, 3].map((n) => ({ season_number: n, episode_count: 8, runtime_minutes: 400 }))
	});

/** The whole log, newest first. */
const log = () => readPersonalActivity();
/** The entry that undid another. */
const undoOf = async (id: string) => (await log()).find((e) => e.undoes === id) as ActivityEntry;
/** Entries are ordered by time to the millisecond, so actions that follow each other need a gap. */
const tick = () => new Promise((r) => setTimeout(r, 4));
const last = async (kind: string) => (await log()).find((e) => e.kind === kind) as ActivityEntry;

// ── Your own queue ───────────────────────────────────────────────────────────

describe('undoing an action on your own queue (#345)', () => {
	it('a watched mark is taken back, as a new entry that says what it undid', async () => {
		const item = await addItem(movie(1));
		await toggleWatched(item, deps);
		const marked = await last('watched');
		expect((await getItemByTmdbId(1, 'movie'))?.watched_at).toBeTruthy();

		await tick();
		expect(await undoPersonalEntry(marked)).toEqual({ ok: true });

		expect((await getItemByTmdbId(1, 'movie'))?.watched_at).toBeNull();
		const entries = await log();
		expect(entries).toHaveLength(2);
		expect(await undoOf(marked.id)).toMatchObject({
			kind: 'watched',
			key: 'movie:1',
			undoes: marked.id,
			from: { watched: true },
			to: { watched: false }
		});
		// The first entry is untouched.
		expect(entries[1]).toEqual(marked);
	});

	it('is not done twice', async () => {
		const item = await addItem(movie(1));
		await toggleWatched(item, deps);
		const marked = await last('watched');
		await undoPersonalEntry(marked);

		expect(await undoPersonalEntry(marked)).toEqual({ ok: false, reason: 'Already undone' });
		expect(await log()).toHaveLength(2);
	});

	it('is the redo when the undo is undone', async () => {
		const item = await addItem(movie(1));
		await toggleWatched(item, deps);
		const marked = await last('watched');
		await tick();
		await undoPersonalEntry(marked);
		const undid = await undoOf(marked.id);
		await tick();

		expect(await undoPersonalEntry(undid)).toEqual({ ok: true });
		expect((await getItemByTmdbId(1, 'movie'))?.watched_at).toBeTruthy();
	});

	it('does not overwrite a newer change: nothing is written and the reason comes back', async () => {
		const item = await addItem(movie(1));
		await toggleWatched(item, deps);
		const marked = await last('watched');
		await tick();
		// Unwatched again by hand since.
		await toggleWatched((await getItemByTmdbId(1, 'movie'))!, deps);
		const before = await getAll();
		const entriesBefore = await log();

		expect(await undoPersonalEntry(marked)).toEqual({ ok: false, reason: 'Changed since' });

		expect(await getAll()).toEqual(before);
		expect(await log()).toEqual(entriesBefore);
	});

	it('season progress goes back to what it was', async () => {
		const item = await addItem(show(7));
		await toggleSeasonProgress(item, 1, deps);
		await tick();
		await toggleSeasonProgress((await getItemByTmdbId(7, 'tv'))!, 2, deps);
		const second = (await log()).find((e) => e.to?.seasons?.length === 2) as ActivityEntry;
		expect(second).toMatchObject({
			kind: 'seasons',
			from: { seasons: [1] },
			to: { seasons: [1, 2] }
		});

		await tick();
		expect(await undoPersonalEntry(second)).toEqual({ ok: true });

		expect((await getItemByTmdbId(7, 'tv'))?.watched_seasons).toEqual([1]);
		expect(await undoOf(second.id)).toMatchObject({
			kind: 'seasons',
			undoes: second.id,
			from: { seasons: [1, 2] },
			to: { seasons: [1] }
		});
	});

	it('an earlier season change is blocked once a later one has moved on', async () => {
		const item = await addItem(show(7));
		await toggleSeasonProgress(item, 1, deps);
		const first = (await log())[0];
		await tick();
		await toggleSeasonProgress((await getItemByTmdbId(7, 'tv'))!, 2, deps);

		expect(await undoPersonalEntry(first)).toEqual({ ok: false, reason: 'Changed since' });
	});

	it('an add is taken back by removing the title, which is itself undoable', async () => {
		const item = await addItem(movie(3));
		await recordActivity([{ kind: 'added', key: 'movie:3', title: item.title }]);
		const added = (await log())[0];

		await tick();
		expect(await undoPersonalEntry(added)).toEqual({ ok: true });

		expect(await getAll()).toEqual([]);
		const removed = await undoOf(added.id);
		expect(removed).toMatchObject({ kind: 'removed', key: 'movie:3', undoes: added.id });

		// ...and that is the way back.
		await tick();
		expect(await undoPersonalEntry(removed)).toEqual({ ok: true });
		expect((await getAll()).map((i) => i.tmdb_id)).toEqual([3]);
	});

	it('an add is blocked once the title has been watched, since undoing it would take that away', async () => {
		const item = await addItem(movie(3));
		await recordActivity([{ kind: 'added', key: 'movie:3', title: item.title }]);
		const added = (await log())[0];
		await tick();
		await toggleWatched(item, deps);

		expect(await undoPersonalEntry(added)).toEqual({ ok: false, reason: 'Changed since' });
		expect(await getAll()).toHaveLength(1);
	});

	it('a removal puts the title back with its note, its lists, its place and its progress', async () => {
		const item = await addItem(
			movie(4, { queue_tags: { Crime: { at: '2026-01-01T00:00:00.000Z', rank: 3 } } })
		);
		await setNote(item.id, 'rewatch with Sam');
		await toggleWatched((await getItemByTmdbId(4, 'movie'))!, deps);
		const before = (await getItemByTmdbId(4, 'movie'))!;

		await removeQueueItem(before, deps);
		expect(await getAll()).toEqual([]);
		const removed = await last('removed');
		expect(removed.from).toEqual({ watched: true, seasons: [] });

		await tick();
		expect(await undoPersonalEntry(removed)).toEqual({ ok: true });

		const back = (await getItemByTmdbId(4, 'movie'))!;
		expect(back.deleted_at).toBeNull();
		expect(back.notes).toBe('rewatch with Sam');
		expect(back.watched_at).toBe(before.watched_at);
		expect(back.queue_tags?.Crime).toEqual(before.queue_tags?.Crime);
		expect(back.sort_order).toBe(before.sort_order);
		// It is a new write, so it wins a sync merge against the copy that is still removed.
		expect(Date.parse(back.updated_at!)).toBeGreaterThan(Date.parse(before.updated_at!));
		expect(await undoOf(removed.id)).toMatchObject({
			kind: 'added',
			key: 'movie:4',
			undoes: removed.id
		});
	});

	it('a removal is blocked when the title was added again since', async () => {
		const item = await addItem(movie(4));
		await removeQueueItem(item, deps);
		const removed = await last('removed');
		await tick();
		const { reviveItem } = await import('./db');
		await reviveItem(item.id, movie(4));
		await recordActivity([{ kind: 'added', key: 'movie:4', title: 'Movie 4' }]);

		expect(await undoPersonalEntry(removed)).toEqual({ ok: false, reason: 'Added again since' });
	});

	it('a removal is blocked, not faked, once the row has been swept', async () => {
		const item = await addItem(movie(4));
		await removeQueueItem(item, deps);
		const removed = await last('removed');
		await replaceAll([], { silent: true });

		expect(await undoPersonalEntry(removed)).toEqual({
			ok: false,
			reason: 'Can’t be restored any more'
		});
	});

	it('adding to a list and taking out of it are each undone', async () => {
		const item = await addItem(movie(5));
		await addItemToCollection(item, 'Crime', deps);
		const tagged = await last('tagged');
		expect(activeQueueTags((await getItemByTmdbId(5, 'movie'))!)).toEqual(['Crime']);

		await tick();
		expect(await undoPersonalEntry(tagged)).toEqual({ ok: true });
		expect(activeQueueTags((await getItemByTmdbId(5, 'movie'))!)).toEqual([]);
		expect(await undoOf(tagged.id)).toMatchObject({
			kind: 'untagged',
			list: 'Crime',
			undoes: tagged.id
		});

		// Out of it by hand, then undo that.
		await tick();
		await addItemToCollection((await getItemByTmdbId(5, 'movie'))!, 'Crime', deps);
		await tick();
		await removeItemFromCollection((await getItemByTmdbId(5, 'movie'))!, 'Crime', deps);
		const untagged = (await log()).find((e) => e.kind === 'untagged' && !e.undoes) as ActivityEntry;
		await tick();
		expect(await undoPersonalEntry(untagged)).toEqual({ ok: true });
		expect(activeQueueTags((await getItemByTmdbId(5, 'movie'))!)).toEqual(['Crime']);
	});

	it('renaming a personal list back moves its titles and its color', async () => {
		const item = await addItem(
			movie(6, { queue_tags: { 'Movie night': { at: '2026-01-01T00:00:00.000Z' } } })
		);
		setQueueColor('Movie night', '#123456');
		await recordActivity([
			{
				kind: 'list-renamed',
				list: 'Movie night',
				from: { name: 'Weekend' },
				to: { name: 'Movie night' }
			}
		]);
		const entry = (await log())[0];

		await tick();
		expect(await undoPersonalEntry(entry)).toEqual({ ok: true });

		const row = (await getItemByTmdbId(item.tmdb_id, 'movie'))!;
		expect(activeQueueTags(row)).toEqual(['Weekend']);
		expect(getQueueColors().Weekend).toBe('#123456');
		expect(getQueueColors()['Movie night']).toBeUndefined();
		expect(await undoOf(entry.id)).toMatchObject({
			kind: 'list-renamed',
			from: { name: 'Movie night' },
			to: { name: 'Weekend' },
			undoes: entry.id
		});
	});

	it('what can not be undone is refused, not attempted', async () => {
		await recordActivity([{ kind: 'imported', count: 40 }]);
		expect(await undoPersonalEntry((await log())[0])).toEqual({
			ok: false,
			reason: 'Can’t be undone'
		});
	});

	it('never writes to a title that is not the entry’s', async () => {
		const a = await addItem(movie(1));
		const b = await addItem(movie(2));
		await toggleWatched(a, deps);
		await toggleWatched(b, deps);
		const first = (await log()).find((e) => e.key === 'movie:1')!;

		await undoPersonalEntry(first);

		const rows = await getAllIncludingDeleted();
		expect(rows.find((r) => r.tmdb_id === 1)?.watched_at).toBeNull();
		expect(rows.find((r) => r.tmdb_id === 2)?.watched_at).toBeTruthy();
	});
});

// ── A shared list ────────────────────────────────────────────────────────────

describe('undoing an action on a shared list (#345)', () => {
	type Payload = { items: Record<string, unknown>[]; activity?: ActivityEntry[] };

	/** One shared list's blob, answering the way the server does. */
	function stub(opts: {
		items?: Record<string, unknown>[];
		activity?: ActivityEntry[];
		title?: Record<string, unknown> | 'missing';
		onPull?: (pull: number, payload: Payload) => void;
	}) {
		let version = 1;
		let pulls = 0;
		let puts = 0;
		let payload: Payload = { items: opts.items ?? [], activity: opts.activity ?? [] };
		const patches: { name: string }[] = [];
		const mock = vi.fn(async (url: string, init?: RequestInit) => {
			const u = String(url);
			if (u.endsWith('/members')) {
				return Response.json({
					members: [
						{ userId: ALICE, email: 'alice@example.com', role: 'owner', dekVersion: 1 },
						{ userId: BOB, email: 'bob@example.com', role: 'member', dekVersion: 1 }
					]
				});
			}
			if (u.startsWith('/api/title')) {
				if (opts.title === 'missing') return new Response('{}', { status: 404 });
				return Response.json(opts.title);
			}
			if (u.includes('/blob') && (!init || init.method === undefined)) {
				pulls++;
				opts.onPull?.(pulls, payload);
				const { gzip } = await import('./gzip');
				const { encryptBytesWithDek } = await import('./crypto');
				const dek = await importDek(collectionDek, false);
				const compressed = await gzip(new TextEncoder().encode(JSON.stringify(payload)));
				return new Response(await encryptBytesWithDek(compressed, dek), {
					headers: { 'X-Sync-Version': String(version), 'X-Collection-Dek-Version': '1' }
				});
			}
			if (u.includes('/blob') && init?.method === 'PUT') {
				puts++;
				const { gunzip } = await import('./gzip');
				const { decryptBytesWithDek } = await import('./crypto');
				const dek = await importDek(collectionDek, false);
				const body = await new Response(init.body as BodyInit).arrayBuffer();
				payload = JSON.parse(
					new TextDecoder().decode(await gunzip(await decryptBytesWithDek(body, dek)))
				);
				version++;
				return Response.json({ version });
			}
			if (init?.method === 'PATCH') {
				const { name } = JSON.parse(String(init.body)) as { name: string };
				patches.push({ name });
				return Response.json({ id: COLL, name });
			}
			throw new Error(`unexpected request: ${u}`);
		});
		return { mock, payload: () => payload, puts: () => puts, patches };
	}

	async function signInAs(email: string) {
		const { disableSync, enableSyncWithDek } = await import('./sync');
		await disableSync();
		await enableSyncWithDek(await generateShareKey(), email);
		await setUserPrivateKey(await importPrivateKey(alice.privateKeyPkcs8));
	}

	function collection(over = {}) {
		return {
			id: COLL,
			name: 'Date night',
			color: null as string | null,
			ownerUserId: ALICE,
			role: 'owner' as const,
			wrappedKey: aliceWrapped,
			dekVersion: 1,
			memberDekVersion: 1,
			...over
		};
	}

	const item = (tmdb_id: number, over: Record<string, unknown> = {}) => ({
		tmdb_id,
		media_type: 'tv',
		title: `Show ${tmdb_id}`,
		poster_path: null,
		overview: null,
		providers: [],
		runtime_minutes: 100,
		seasons: [],
		watched_seasons: [],
		added_at: '2026-08-01T00:00:00.000Z',
		watched_at: null,
		updated_at: '2026-08-01T00:00:00.000Z',
		added_by_account_id: ALICE,
		...over
	});

	const entry = (
		over: Partial<ActivityEntry> & Pick<ActivityEntry, 'id' | 'kind'>
	): ActivityEntry => ({
		at: new Date(Date.now() - 60_000).toISOString(),
		actor: BOB,
		key: 'tv:5',
		title: 'Show 5',
		...over
	});

	beforeEach(async () => {
		await signInAs('alice@example.com');
	});

	const watchedAt = '2026-08-02T00:00:00.000Z';
	const watchedItem = () => item(5, { shared_watch: { watched: true, at: watchedAt } });

	it('takes back a member’s watched mark, whoever made it, and logs it under your name', async () => {
		const marked = entry({
			id: 'e1',
			kind: 'watched',
			from: { watched: false },
			to: { watched: true }
		});
		const s = stub({ items: [watchedItem()], activity: [marked] });
		vi.stubGlobal('fetch', s.mock);

		expect(await undoSharedEntry(collection(), marked)).toEqual({ ok: true });

		const [written] = s.payload().items as { shared_watch: { watched: boolean; at: string } }[];
		expect(written.shared_watch.watched).toBe(false);
		// Stamped after what it replaced, so it wins the merge.
		expect(Date.parse(written.shared_watch.at)).toBeGreaterThan(Date.parse(watchedAt));
		expect(s.payload().activity).toHaveLength(2);
		expect(s.payload().activity?.[0]).toMatchObject({
			kind: 'watched',
			actor: ALICE,
			key: 'tv:5',
			undoes: 'e1',
			from: { watched: true },
			to: { watched: false }
		});
		// The member's entry is still there, as it was.
		expect(s.payload().activity?.find((e) => e.id === 'e1')).toEqual(marked);
	});

	it('brings your queue row, and not just the list, back to the old state', async () => {
		const queued = await addItem(show(5));
		const { setWatched } = await import('./db');
		await setWatched(queued.id, true);
		const marked = entry({
			id: 'e1',
			kind: 'watched',
			from: { watched: false },
			to: { watched: true }
		});
		vi.stubGlobal('fetch', stub({ items: [watchedItem()], activity: [marked] }).mock);

		await undoSharedEntry(collection(), marked);

		expect((await getItemByTmdbId(5, 'tv'))?.watched_at).toBeNull();
	});

	it('restores the season progress', async () => {
		const set = entry({
			id: 'e2',
			kind: 'seasons',
			from: { seasons: [1] },
			to: { seasons: [1, 2] }
		});
		const s = stub({
			items: [item(5, { shared_seasons: { seasons: [1, 2], at: watchedAt } })],
			activity: [set]
		});
		vi.stubGlobal('fetch', s.mock);

		expect(await undoSharedEntry(collection(), set)).toEqual({ ok: true });

		expect(
			(s.payload().items[0] as { shared_seasons: { seasons: number[] } }).shared_seasons.seasons
		).toEqual([1]);
		expect(s.payload().activity?.[0]).toMatchObject({ kind: 'seasons', undoes: 'e2' });
	});

	it('refuses, writing nothing, when someone has changed the title since', async () => {
		const marked = entry({
			id: 'e1',
			kind: 'watched',
			from: { watched: false },
			to: { watched: true }
		});
		// The list says unwatched again: another member unmarked it.
		const s = stub({
			items: [item(5, { shared_watch: { watched: false, at: '2026-08-03T00:00:00.000Z' } })],
			activity: [marked]
		});
		vi.stubGlobal('fetch', s.mock);

		expect(await undoSharedEntry(collection(), marked)).toEqual({
			ok: false,
			reason: 'Changed since'
		});
		expect(s.puts()).toBe(0);
	});

	it('refuses when the change lands between reading the list and writing it', async () => {
		const marked = entry({
			id: 'e1',
			kind: 'watched',
			from: { watched: false },
			to: { watched: true }
		});
		const s = stub({
			items: [watchedItem()],
			activity: [marked],
			// The first pull is the check; by the second, which is the write's, it has moved.
			onPull: (pull, payload) => {
				if (pull === 2) {
					payload.items = [
						item(5, { shared_watch: { watched: false, at: '2026-08-04T00:00:00.000Z' } })
					];
				}
			}
		});
		vi.stubGlobal('fetch', s.mock);

		expect(await undoSharedEntry(collection(), marked)).toEqual({
			ok: false,
			reason: 'Changed since'
		});
		expect(s.puts()).toBe(0);
	});

	it('an add is taken back by removing it, by the owner', async () => {
		const added = entry({ id: 'e3', kind: 'added' });
		const s = stub({ items: [item(5), item(6)], activity: [added] });
		vi.stubGlobal('fetch', s.mock);

		expect(await undoSharedEntry(collection(), added)).toEqual({ ok: true });

		expect(s.payload().items.map((i) => i.tmdb_id)).toEqual([6]);
		expect(s.payload().activity?.[0]).toMatchObject({
			kind: 'removed',
			actor: ALICE,
			undoes: 'e3',
			from: { watched: false, seasons: [] }
		});
	});

	it('a member can not remove a title, so can not undo an add either', async () => {
		const added = entry({ id: 'e3', kind: 'added', actor: ALICE });
		const s = stub({ items: [item(5)], activity: [added] });
		vi.stubGlobal('fetch', s.mock);
		await signInAs('bob@example.com');

		expect(await undoSharedEntry(collection({ role: 'member' }), added)).toEqual({
			ok: false,
			reason: 'Only the owner removes titles'
		});
		expect(s.puts()).toBe(0);
	});

	it('a removal puts the title back from TMDB, with the watched state the entry kept', async () => {
		const removed = entry({
			id: 'e4',
			kind: 'removed',
			from: { watched: true, seasons: [1, 2] }
		});
		const s = stub({
			items: [item(6)],
			activity: [removed],
			title: {
				id: 5,
				media_type: 'tv',
				title: 'Show 5',
				poster_path: '/p.jpg',
				overview: 'A show.',
				year: '2022',
				providers: [],
				rentable: false,
				runtime_minutes: 400,
				seasons: [],
				release: null,
				genres: ['Drama'],
				cast: [],
				director: null,
				director_id: null,
				creator: null,
				imdb_id: null,
				backdrop_path: null
			}
		});
		vi.stubGlobal('fetch', s.mock);
		// A member can put a title back; only taking one away is the owner's.
		await signInAs('bob@example.com');

		expect(await undoSharedEntry(collection({ role: 'member' }), removed)).toEqual({ ok: true });

		const restored = s.payload().items.find((i) => i.tmdb_id === 5) as Record<string, unknown>;
		expect(restored).toMatchObject({
			media_type: 'tv',
			title: 'Show 5',
			poster_path: '/p.jpg',
			added_by_account_id: BOB,
			shared_watch: { watched: true },
			shared_seasons: { seasons: [1, 2] }
		});
		expect(s.payload().items).toHaveLength(2);
		expect(s.payload().activity?.[0]).toMatchObject({
			kind: 'added',
			actor: BOB,
			key: 'tv:5',
			undoes: 'e4'
		});
		expect(s.mock).toHaveBeenCalledWith('/api/title?type=tv&id=5');
	});

	it('a removal is left alone, with a reason, when the title can’t be looked up', async () => {
		const removed = entry({ id: 'e4', kind: 'removed', from: { watched: false, seasons: [] } });
		const s = stub({ items: [], activity: [removed], title: 'missing' });
		vi.stubGlobal('fetch', s.mock);

		expect(await undoSharedEntry(collection(), removed)).toEqual({
			ok: false,
			reason: 'Couldn’t look that title up. Try again.'
		});
		expect(s.puts()).toBe(0);
	});

	it('a removal is refused when the title is back on the list', async () => {
		const removed = entry({ id: 'e4', kind: 'removed', from: { watched: false, seasons: [] } });
		const s = stub({ items: [item(5)], activity: [removed] });
		vi.stubGlobal('fetch', s.mock);

		expect(await undoSharedEntry(collection(), removed)).toEqual({
			ok: false,
			reason: 'Added again since'
		});
		expect(s.puts()).toBe(0);
	});

	it('does nothing for an entry that has already been undone', async () => {
		const marked = entry({
			id: 'e1',
			kind: 'watched',
			from: { watched: false },
			to: { watched: true }
		});
		const undid = entry({
			id: 'e9',
			actor: ALICE,
			kind: 'watched',
			from: { watched: true },
			to: { watched: false },
			undoes: 'e1'
		});
		const s = stub({ items: [item(5)], activity: [undid, marked] });
		vi.stubGlobal('fetch', s.mock);

		expect(await undoSharedEntry(collection(), marked)).toEqual({
			ok: false,
			reason: 'Already undone'
		});
		expect(s.puts()).toBe(0);
	});

	it('renaming a shared list you own back goes through the same rename, and is logged as an undo', async () => {
		const s = stub({});
		vi.stubGlobal('fetch', s.mock);
		await recordActivity([
			{
				kind: 'list-renamed',
				list: 'Movie night',
				from: { name: 'Date night' },
				to: { name: 'Movie night' }
			}
		]);
		const renamed = (await log())[0];
		const owned = collection({ name: 'Movie night' });

		expect(await undoPersonalEntry(renamed, [owned])).toEqual({ ok: true });

		expect(s.patches).toEqual([{ name: 'Date night' }]);
		expect(await undoOf(renamed.id)).toMatchObject({
			kind: 'list-renamed',
			from: { name: 'Movie night' },
			to: { name: 'Date night' },
			undoes: renamed.id
		});
	});

	it('a list you are only a member of can not be renamed back', async () => {
		const s = stub({});
		vi.stubGlobal('fetch', s.mock);
		await recordActivity([
			{
				kind: 'list-renamed',
				list: 'Movie night',
				from: { name: 'Date night' },
				to: { name: 'Movie night' }
			}
		]);
		const renamed = (await log())[0];

		expect(
			await undoPersonalEntry(renamed, [collection({ name: 'Movie night', role: 'member' })])
		).toMatchObject({ ok: false });
		expect(s.patches).toEqual([]);
	});

	it('loads the same state the check reads', async () => {
		// Guards the shape both halves rely on: a list the UI loaded is a list undo can read.
		const s = stub({ items: [watchedItem()] });
		vi.stubGlobal('fetch', s.mock);
		const { items } = await loadCollectionItems(collection(), noop);
		expect(items).toHaveLength(1);
	});
});
