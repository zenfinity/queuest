import { describe, it, expect, vi, beforeEach } from 'vitest';

const getAll = vi.fn();
const getServices = vi.fn();
const getQueueName = vi.fn();
const getQueueColors = vi.fn();

// Spreads the real module rather than listing every export, so a new named
// export from db.ts (e.g. NOTE_MAX_LENGTH) doesn't silently resolve to
// `undefined` here — same bug class already hit once in page-server.test.ts's
// $lib/tmdb mock (#200 era), where a missing export broke every test in the
// file with a generic error instead of a clear one.
vi.mock('./db', async (importOriginal) => {
	const actual = await importOriginal<typeof import('./db')>();
	return {
		...actual,
		getAll: (...args: unknown[]) => getAll(...args),
		getServices: (...args: unknown[]) => getServices(...args)
	};
});

vi.mock('./queue-colors', () => ({
	getQueueName: (...args: unknown[]) => getQueueName(...args),
	getQueueColors: (...args: unknown[]) => getQueueColors(...args)
}));

const {
	SYNCED_KEYS,
	LOCAL_KEYS,
	APP_STATE_VERSION,
	serializeAppState,
	deserializeAppState,
	parseBackupItemPublic
} = await import('./app-state');

beforeEach(() => {
	getAll.mockReset();
	getServices.mockReset();
	getQueueName.mockReset();
	getQueueColors.mockReset();
	vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
});

describe('the synced/local key partition', () => {
	it('SYNCED_KEYS and LOCAL_KEYS do not overlap', () => {
		const overlap = SYNCED_KEYS.filter((k) => (LOCAL_KEYS as readonly string[]).includes(k));
		expect(overlap).toEqual([]);
	});

	it('covers exactly the 18 real sq: keys', () => {
		expect(SYNCED_KEYS.length + LOCAL_KEYS.length).toBe(18);
	});

	it('every sq: string literal in the source tree belongs to exactly one set', () => {
		const allKeys = new Set([...SYNCED_KEYS, ...LOCAL_KEYS]);
		const found = new Set<string>();

		// Vite-native source scan (no @types/node dependency for a single test).
		// This module is the one place allowed to declare the keys themselves,
		// so it's excluded, along with test files.
		const modules = import.meta.glob('/src/**/*.{ts,svelte}', {
			query: '?raw',
			import: 'default',
			eager: true
		}) as Record<string, string>;

		for (const [path, content] of Object.entries(modules)) {
			if (path.endsWith('.test.ts')) continue;
			if (path.endsWith('/lib/app-state.ts')) continue;
			const matches = content.matchAll(/'(sq:[a-zA-Z0-9:_-]*)'/g);
			for (const m of matches) found.add(m[1]);
		}

		expect(found.size).toBeGreaterThan(0); // sanity: the scan actually found something
		for (const key of found) {
			expect(allKeys.has(key as (typeof SYNCED_KEYS)[number] | (typeof LOCAL_KEYS)[number])).toBe(
				true
			);
		}
	});
});

describe('serializeAppState', () => {
	it('builds a version-2 snapshot from items, services, and localStorage prefs', async () => {
		getAll.mockResolvedValue([{ id: 1, title: 'Arrival' }]);
		getServices.mockResolvedValue([{ provider_id: 8 }]);
		getQueueName.mockReturnValue('My Queue');
		getQueueColors.mockReturnValue({ Horror: '#ef4444' });

		const snapshot = await serializeAppState();

		expect(snapshot.version).toBe(APP_STATE_VERSION);
		expect(snapshot.items).toEqual([{ id: 1, title: 'Arrival' }]);
		expect(snapshot.services).toEqual([{ provider_id: 8 }]);
		expect(snapshot.prefs.queueName).toBe('My Queue');
		expect(snapshot.prefs.queueColors).toEqual({ Horror: '#ef4444' });
		// No sq: keys in the stub localStorage -> defaults
		expect(snapshot.prefs.weeklyHours).toBe(10);
		expect(snapshot.prefs.weeksPerMonth).toBe(4);
		expect(snapshot.prefs.budget).toBe(40);
		expect(snapshot.prefs.sort).toBe('added');
		expect(snapshot.prefs.sortDir).toBe('desc');
		expect(snapshot.prefs.view).toBe('grid');
		expect(snapshot.prefs.cancelAlerts).toBe(false);
		expect(snapshot.prefs.theme).toBe('dark');
	});

	it('reads real localStorage values when present', async () => {
		getAll.mockResolvedValue([]);
		getServices.mockResolvedValue([]);
		getQueueName.mockReturnValue('My Queue');
		getQueueColors.mockReturnValue({});
		const store: Record<string, string> = {
			'sq:theme': 'light',
			'sq:sort': 'title',
			'sq:sortDir': 'asc',
			'sq:view': 'list',
			'sq:budget:weekly': '15',
			'sq:budget:weeks': '3',
			'sq:cancel-alerts': 'true'
		};
		vi.stubGlobal('localStorage', {
			getItem: (k: string) => store[k] ?? null,
			setItem: () => {},
			removeItem: () => {}
		});

		const snapshot = await serializeAppState();

		expect(snapshot.prefs.theme).toBe('light');
		expect(snapshot.prefs.sort).toBe('title');
		expect(snapshot.prefs.sortDir).toBe('asc');
		expect(snapshot.prefs.view).toBe('list');
		expect(snapshot.prefs.weeklyHours).toBe(15);
		expect(snapshot.prefs.weeksPerMonth).toBe(3);
		expect(snapshot.prefs.budget).toBe(45);
		expect(snapshot.prefs.cancelAlerts).toBe(true);
	});
});

describe('deserializeAppState', () => {
	it('accepts the legacy pre-versioning bare-array format', () => {
		const backup = [
			{
				id: 1,
				tmdb_id: 100,
				media_type: 'movie' as const,
				title: 'Movie 1',
				poster_path: null,
				overview: null,
				providers: [],
				runtime_minutes: 100,
				seasons: [],
				watched_seasons: [],
				added_at: '2026-01-01T00:00:00Z',
				watched_at: null
			}
		];
		const result = deserializeAppState(backup);
		expect(result.items).toHaveLength(1);
		expect(result.items[0].tmdb_id).toBe(100);
	});

	it('accepts the current version with the full prefs shape', () => {
		const backup = {
			version: APP_STATE_VERSION,
			items: [
				{
					tmdb_id: 200,
					media_type: 'tv' as const,
					title: 'Show',
					poster_path: null,
					overview: null,
					providers: [],
					runtime_minutes: 2000,
					seasons: [],
					watched_seasons: [],
					added_at: '2026-01-01T00:00:00Z',
					watched_at: null
				}
			],
			prefs: {
				theme: 'dark',
				weeklyHours: 15,
				weeksPerMonth: 4,
				queueName: 'My Queue',
				sort: 'added',
				sortDir: 'desc',
				view: 'grid',
				cancelAlerts: true,
				// #242 — a pre-#242 backup/synced client can still carry this
				// field; deserializeAppState should silently drop it rather
				// than error or resurrect the removed Settings toggle.
				hintsDisabled: true
			},
			services: [{ provider_id: 8, provider_name: 'Netflix', logo_path: '/netflix.png' }]
		};
		const result = deserializeAppState(backup);
		expect(result.items).toHaveLength(1);
		expect(result.prefs?.theme).toBe('dark');
		expect(result.prefs?.weeklyHours).toBe(15);
		expect(result.prefs?.sortDir).toBe('desc');
		expect(result.prefs?.cancelAlerts).toBe(true);
		expect(result.prefs).not.toHaveProperty('hintsDisabled');
		expect(result.services).toHaveLength(1);
	});

	it('accepts version 1 (missing sortDir/cancelAlerts is fine)', () => {
		const result = deserializeAppState({ version: 1, items: [], prefs: { sort: 'title' } });
		expect(result.prefs?.sort).toBe('title');
		expect(result.prefs?.sortDir).toBeUndefined();
	});

	it('rejects an unsupported future version', () => {
		expect(() => deserializeAppState({ version: APP_STATE_VERSION + 1, items: [] })).toThrow(
			'Unsupported'
		);
	});

	it('preserves real added_at/watched_at from the payload', () => {
		const result = deserializeAppState({
			items: [
				{
					tmdb_id: 1,
					media_type: 'movie',
					title: 'Arrival',
					added_at: '2024-03-01T00:00:00.000Z',
					watched_at: '2024-04-01T00:00:00.000Z'
				}
			]
		});
		expect(result.items[0].added_at).toBe('2024-03-01T00:00:00.000Z');
		expect(result.items[0].watched_at).toBe('2024-04-01T00:00:00.000Z');
	});

	it('falls back to a fresh added_at and unwatched state when the payload has neither', () => {
		const result = deserializeAppState({
			items: [{ tmdb_id: 1, media_type: 'movie', title: 'Arrival' }]
		});
		expect(typeof result.items[0].added_at).toBe('string');
		expect(result.items[0].watched_at).toBeNull();
	});

	it('preserves a deleted_at tombstone from the payload', () => {
		const result = deserializeAppState({
			items: [
				{
					tmdb_id: 1,
					media_type: 'movie',
					title: 'Arrival',
					deleted_at: '2024-05-01T00:00:00.000Z'
				}
			]
		});
		expect(result.items[0].deleted_at).toBe('2024-05-01T00:00:00.000Z');
	});

	it('accepts "lanes" as a valid view (ViewKey, not the pre-rename "gantt")', () => {
		const result = deserializeAppState({ items: [], prefs: { view: 'lanes' } });
		expect(result.prefs?.view).toBe('lanes');
	});

	it('rejects the stale pre-rename "gantt" view value', () => {
		const result = deserializeAppState({ items: [], prefs: { view: 'gantt' } });
		expect(result.prefs?.view).toBeUndefined();
	});

	it('filters out invalid items', () => {
		const backup = {
			items: [
				{ tmdb_id: 1, media_type: 'movie', title: 'Valid', poster_path: null },
				{ tmdb_id: 2, media_type: 'invalid', title: 'Invalid' },
				{ title: 'No tmdb_id', poster_path: null }
			]
		};
		const result = deserializeAppState(backup);
		expect(result.items).toHaveLength(1);
	});

	it('ignores invalid prefs', () => {
		const backup = {
			items: [],
			prefs: {
				theme: 'invalid_theme',
				weeklyHours: -5,
				unknownKey: 'should be dropped'
			}
		};
		const result = deserializeAppState(backup);
		expect(result.prefs?.theme).toBeUndefined();
		expect(result.prefs?.weeklyHours).toBeUndefined();
		expect((result.prefs as Record<string, unknown> | undefined)?.unknownKey).toBeUndefined();
	});

	it('clamps queueColors', () => {
		const longKey = 'a'.repeat(200);
		const longVal = '#'.repeat(100);
		const backup = {
			items: [],
			prefs: {
				queueColors: {
					[longKey]: '#ff0000',
					tag: longVal
				}
			}
		};
		const result = deserializeAppState(backup);
		const colors = result.prefs?.queueColors ?? {};
		const keys = Object.keys(colors);
		expect(keys.some((k) => k.length === 100)).toBe(true);
		const values = Object.values(colors);
		expect(values.some((v) => v.length === 50)).toBe(true);
	});

	it('validates poster_path with the same regex as share payloads', () => {
		const result = deserializeAppState({
			items: [
				{
					tmdb_id: 1,
					media_type: 'movie',
					title: 'Arrival',
					poster_path: 'javascript:alert(1)'
				}
			]
		});
		expect(result.items[0].poster_path).toBeNull();
	});

	it('drops provider entries missing required fields instead of trusting them', () => {
		const result = deserializeAppState({
			items: [
				{
					tmdb_id: 1,
					media_type: 'movie',
					title: 'Arrival',
					providers: [
						{ provider_id: 8, provider_name: 'Netflix', logo_path: '/n.png' },
						{ provider_id: null, provider_name: 'Bad', logo_path: '/b.png' }
					]
				}
			]
		});
		expect(result.items[0].providers).toHaveLength(1);
		expect(result.items[0].providers[0].provider_name).toBe('Netflix');
	});

	it('throws on non-object input', () => {
		expect(() => deserializeAppState(null)).toThrow('Invalid');
		expect(() => deserializeAppState('string')).toThrow('Invalid');
	});

	it('preserves a well-formed imdb_id and rejects a malformed one', () => {
		const good = deserializeAppState({
			items: [{ tmdb_id: 1, media_type: 'movie', title: 'Arrival', imdb_id: 'tt2543164' }]
		});
		expect(good.items[0].imdb_id).toBe('tt2543164');

		const bad = deserializeAppState({
			items: [{ tmdb_id: 1, media_type: 'movie', title: 'Arrival', imdb_id: 'javascript:alert(1)' }]
		});
		expect(bad.items[0].imdb_id).toBeNull();
	});

	it('is safe from prototype pollution — a backup item is rebuilt from an allowlist, not spread', () => {
		const maliciousItem = JSON.parse(
			'{"tmdb_id":1,"media_type":"movie","title":"Arrival","__proto__":{"polluted":true},"constructor":{"polluted":true},"unknownField":"dropped"}'
		);
		const result = deserializeAppState({ items: [maliciousItem] });
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
		expect((result.items[0] as unknown as Record<string, unknown>).polluted).toBeUndefined();
		expect((result.items[0] as unknown as Record<string, unknown>).unknownField).toBeUndefined();
	});
});

describe('deserializeAppState migrates version 2 (pre-#274 scalar queue_tag) payloads', () => {
	it("translates a single item's legacy queue_tag into an equivalent queue_tags entry", () => {
		const result = deserializeAppState({
			version: 2,
			items: [{ tmdb_id: 1, media_type: 'movie', title: 'Arrival', queue_tag: 'Horror' }]
		});
		expect(result.items).toHaveLength(1);
		expect(result.items[0].queue_tags?.Horror).toBeTruthy();
		expect(result.items[0].queue_tags?.Horror?.deleted).toBeUndefined();
	});

	it('collapses two v2 rows sharing tmdb_id+media_type but different queue_tags into one item with both tags active', () => {
		const result = deserializeAppState({
			version: 2,
			items: [
				{ tmdb_id: 1, media_type: 'movie', title: 'Arrival', queue_tag: 'Horror' },
				{ tmdb_id: 1, media_type: 'movie', title: 'Arrival', queue_tag: 'Comedy' }
			]
		});
		expect(result.items).toHaveLength(1);
		expect(result.items[0].queue_tags?.Horror).toBeTruthy();
		expect(result.items[0].queue_tags?.Comedy).toBeTruthy();
	});

	it('still parses a v2 item with no queue_tag at all', () => {
		const result = deserializeAppState({
			version: 2,
			items: [{ tmdb_id: 1, media_type: 'movie', title: 'Arrival' }]
		});
		expect(result.items).toHaveLength(1);
		expect(result.items[0].queue_tags).toBeUndefined();
	});

	it('counts a genuinely invalid item as rejected, not the row collapsing', () => {
		const result = deserializeAppState({
			version: 2,
			items: [
				{ tmdb_id: 1, media_type: 'movie', title: 'Arrival', queue_tag: 'Horror' },
				{ tmdb_id: 1, media_type: 'movie', title: 'Arrival', queue_tag: 'Comedy' }, // collapses, not rejected
				{ tmdb_id: 2, media_type: 'movie' } // missing title -> genuinely rejected
			]
		});
		expect(result.items).toHaveLength(1);
		expect(result.rejectedItemCount).toBe(1);
	});
});

describe('watch / added_by_account_id (#188 — collection blob fields)', () => {
	function backupWith(itemOverrides: Record<string, unknown>) {
		return {
			version: APP_STATE_VERSION,
			items: [
				{
					tmdb_id: 1,
					media_type: 'movie',
					title: 'T',
					poster_path: null,
					overview: null,
					providers: [],
					runtime_minutes: 90,
					seasons: [],
					watched_seasons: [],
					added_at: '2026-01-01T00:00:00Z',
					watched_at: null,
					...itemOverrides
				}
			],
			prefs: {}
		};
	}

	it('round-trips a valid watch map and added_by_account_id', () => {
		const result = deserializeAppState(
			backupWith({
				watch: { 'account-1': '2026-08-01T00:00:00.000Z' },
				added_by_account_id: 'account-1'
			})
		);
		expect(result.items[0].watch).toEqual({ 'account-1': '2026-08-01T00:00:00.000Z' });
		expect(result.items[0].added_by_account_id).toBe('account-1');
	});

	it('round-trips a per-account in_library map and drops bad entries', () => {
		const result = deserializeAppState(
			backupWith({
				in_library: { 'account-1': '2026-08-01T00:00:00.000Z', 'account-2': 'nope' }
			})
		);
		expect({ ...result.items[0].in_library }).toEqual({
			'account-1': '2026-08-01T00:00:00.000Z'
		});
	});

	it('accepts a null added_by_account_id', () => {
		const result = deserializeAppState(backupWith({ added_by_account_id: null }));
		expect(result.items[0].added_by_account_id).toBeNull();
	});

	it('drops watch entries with a malformed value', () => {
		const result = deserializeAppState(
			backupWith({ watch: { 'account-1': 'not-a-date', 'account-2': '2026-08-01T00:00:00.000Z' } })
		);
		expect(result.items[0].watch).toEqual({ 'account-2': '2026-08-01T00:00:00.000Z' });
	});

	it('drops watch entries whose key is not account-id shaped', () => {
		const result = deserializeAppState(
			backupWith({
				watch: {
					'valid-id': '2026-08-01T00:00:00.000Z',
					'has spaces': '2026-08-01T00:00:00.000Z',
					'': '2026-08-01T00:00:00.000Z'
				}
			})
		);
		expect(result.items[0].watch).toEqual({ 'valid-id': '2026-08-01T00:00:00.000Z' });
	});

	// The prototype-pollution defense this module is built around — a
	// null-prototype output object plus explicit rejection of the dangerous
	// key names, so an untrusted collection blob cannot touch Object.prototype
	// through a crafted "watch" map.
	it('rejects __proto__/constructor/prototype as watch keys without polluting Object.prototype', () => {
		const before = ({} as Record<string, unknown>).polluted;
		const result = deserializeAppState(
			backupWith({
				watch: {
					__proto__: '2026-08-01T00:00:00.000Z',
					constructor: '2026-08-01T00:00:00.000Z',
					prototype: '2026-08-01T00:00:00.000Z',
					legit: '2026-08-01T00:00:00.000Z'
				}
			})
		);
		expect(result.items[0].watch).toEqual({ legit: '2026-08-01T00:00:00.000Z' });
		expect(({} as Record<string, unknown>).polluted).toBe(before);
	});

	it('caps the watch map at 50 entries', () => {
		const watch: Record<string, string> = {};
		for (let i = 0; i < 80; i++) watch[`account-${i}`] = '2026-08-01T00:00:00.000Z';
		const result = deserializeAppState(backupWith({ watch }));
		expect(Object.keys(result.items[0].watch ?? {})).toHaveLength(50);
	});

	it('omits watch entirely when the map has no valid entries', () => {
		const result = deserializeAppState(backupWith({ watch: { 'bad key!': 'x' } }));
		expect(result.items[0].watch).toBeUndefined();
	});

	it('ignores a non-object watch value rather than throwing', () => {
		const result = deserializeAppState(backupWith({ watch: 'not-an-object' }));
		expect(result.items[0].watch).toBeUndefined();
	});

	it('rejects a malformed added_by_account_id rather than passing it through', () => {
		const result = deserializeAppState(backupWith({ added_by_account_id: 'has spaces!' }));
		expect(result.items[0].added_by_account_id).toBeUndefined();
	});
});

describe('shared_watch / shared_seasons (#342 — list-wide state)', () => {
	function parse(extra: Record<string, unknown>) {
		const result = deserializeAppState({
			version: APP_STATE_VERSION,
			items: [
				{
					tmdb_id: 1,
					media_type: 'tv',
					title: 'T',
					poster_path: null,
					overview: null,
					providers: [],
					runtime_minutes: 45,
					seasons: [],
					watched_seasons: [],
					added_at: '2026-01-01T00:00:00Z',
					watched_at: null,
					...extra
				}
			],
			prefs: {}
		});
		return result.items[0];
	}
	const AT = '2026-08-01T00:00:00.000Z';

	it('round-trips a watched state, including an unwatch', () => {
		expect(parse({ shared_watch: { watched: true, at: AT } }).shared_watch).toEqual({
			watched: true,
			at: AT
		});
		expect(parse({ shared_watch: { watched: false, at: AT } }).shared_watch).toEqual({
			watched: false,
			at: AT
		});
	});

	it('drops a watched state with no boolean or no valid stamp', () => {
		for (const bad of [
			{ watched: 'yes', at: AT },
			{ watched: true, at: 'soon' },
			{ watched: true },
			{ at: AT },
			[true, AT],
			'watched',
			null
		]) {
			expect('shared_watch' in parse({ shared_watch: bad })).toBe(false);
		}
	});

	it('round-trips a season list, sorted and de-duplicated, and keeps an empty one', () => {
		expect(parse({ shared_seasons: { seasons: [3, 1, 3, 2], at: AT } }).shared_seasons).toEqual({
			seasons: [1, 2, 3],
			at: AT
		});
		expect(parse({ shared_seasons: { seasons: [], at: AT } }).shared_seasons).toEqual({
			seasons: [],
			at: AT
		});
	});

	it('filters season numbers to whole numbers in range and caps the list', () => {
		const out = parse({
			shared_seasons: { seasons: [0, 1.5, -1, 2, 1001, 'x', null, 3], at: AT }
		}).shared_seasons;
		expect(out?.seasons).toEqual([0, 2, 3]);
		const long = Array.from({ length: 300 }, (_, i) => i);
		expect(
			parse({ shared_seasons: { seasons: long, at: AT } }).shared_seasons?.seasons
		).toHaveLength(100);
	});

	it('drops a season list with no valid stamp or no list', () => {
		for (const bad of [{ seasons: [1], at: 'soon' }, { seasons: 'x', at: AT }, { at: AT }, 'x']) {
			expect('shared_seasons' in parse({ shared_seasons: bad })).toBe(false);
		}
	});

	it('leaves both absent when the payload has neither, as from an older build', () => {
		const item = parse({});
		expect('shared_watch' in item).toBe(false);
		expect('shared_seasons' in item).toBe(false);
	});
});

describe('watched_state_at / watched_seasons_at (#342 — state-change stamps)', () => {
	function parse(extra: Record<string, unknown>) {
		const result = deserializeAppState({
			version: APP_STATE_VERSION,
			items: [
				{
					tmdb_id: 1,
					media_type: 'tv',
					title: 'T',
					poster_path: null,
					overview: null,
					providers: [],
					runtime_minutes: 45,
					seasons: [],
					watched_seasons: [1],
					added_at: '2026-01-01T00:00:00Z',
					watched_at: null,
					...extra
				}
			],
			prefs: {}
		});
		return result.items[0];
	}
	const AT = '2026-08-01T00:00:00.000Z';

	it('round-trips valid stamps', () => {
		const item = parse({ watched_state_at: AT, watched_seasons_at: AT });
		expect(item.watched_state_at).toBe(AT);
		expect(item.watched_seasons_at).toBe(AT);
	});

	it('leaves them absent when the payload has none, as from an older build', () => {
		const item = parse({});
		expect('watched_state_at' in item).toBe(false);
		expect('watched_seasons_at' in item).toBe(false);
	});

	it('drops a stamp that is not a date', () => {
		const item = parse({ watched_state_at: 'soon', watched_seasons_at: 42 });
		expect('watched_state_at' in item).toBe(false);
		expect('watched_seasons_at' in item).toBe(false);
	});
});

describe('current_season / current_episode (#134 — episode position)', () => {
	function parse(extra: Record<string, unknown>) {
		const result = deserializeAppState({
			version: APP_STATE_VERSION,
			items: [
				{
					tmdb_id: 1,
					media_type: 'tv',
					title: 'T',
					poster_path: null,
					overview: null,
					providers: [],
					runtime_minutes: 45,
					seasons: [],
					watched_seasons: [],
					added_at: '2026-01-01T00:00:00Z',
					watched_at: null,
					...extra
				}
			],
			prefs: {}
		});
		return result.items[0];
	}

	it('round-trips a position', () => {
		const item = parse({ current_season: 3, current_episode: 4 });
		expect([item.current_season, item.current_episode]).toEqual([3, 4]);
	});

	it('leaves it absent when the payload has none, as from an older build', () => {
		const item = parse({});
		expect('current_season' in item).toBe(false);
		expect('current_episode' in item).toBe(false);
	});

	it('keeps neither half of a position that is incomplete or not a count', () => {
		for (const extra of [
			{ current_season: 3 },
			{ current_episode: 4 },
			{ current_season: 3, current_episode: 0 },
			{ current_season: 0, current_episode: 4 },
			{ current_season: 'three', current_episode: '4' },
			{ current_season: null, current_episode: null }
		]) {
			const item = parse(extra);
			expect('current_season' in item).toBe(false);
			expect('current_episode' in item).toBe(false);
		}
	});

	it('clamps an absurd position instead of storing it as is', () => {
		const item = parse({ current_season: 1e9, current_episode: 1e9 });
		expect(item.current_season).toBe(1000);
		expect(item.current_episode).toBe(10000);
	});

	it('keeps the stamp when it is a date, and drops it otherwise', () => {
		expect(parse({ current_episode_at: '2026-08-01T00:00:00.000Z' }).current_episode_at).toBe(
			'2026-08-01T00:00:00.000Z'
		);
		expect('current_episode_at' in parse({ current_episode_at: 'soon' })).toBe(false);
		expect('current_episode_at' in parse({})).toBe(false);
	});
});

describe('shared_episode (#134 — a list’s place inside a season)', () => {
	const AT = '2026-08-01T00:00:00.000Z';
	function parse(shared_episode: unknown) {
		return parseBackupItemPublic({
			tmdb_id: 1,
			media_type: 'tv',
			title: 'T',
			poster_path: null,
			overview: null,
			providers: [],
			runtime_minutes: 45,
			seasons: [],
			watched_seasons: [],
			added_at: '2026-01-01T00:00:00Z',
			watched_at: null,
			shared_episode
		})!;
	}

	it('round-trips a place and its stamp', () => {
		expect(parse({ season: 2, episode: 4, at: AT }).shared_episode).toEqual({
			season: 2,
			episode: 4,
			at: AT
		});
	});

	it('keeps a stamped "no place": it is how stepping back wins a merge', () => {
		expect(parse({ at: AT }).shared_episode).toEqual({ at: AT });
	});

	it('drops an entry with no usable stamp, or with only half a place', () => {
		for (const bad of [
			{ season: 2, episode: 4 },
			{ season: 2, episode: 4, at: 'soon' },
			{ season: 2, at: AT },
			{ episode: 4, at: AT },
			{ season: 0, episode: 4, at: AT },
			{ season: 2, episode: 0, at: AT },
			{ season: 'two', episode: 'four', at: AT },
			'2:4',
			[],
			null
		]) {
			expect('shared_episode' in parse(bad)).toBe(false);
		}
	});

	it('clamps an absurd place instead of storing it as is', () => {
		const e = parse({ season: 1e9, episode: 1e9, at: AT }).shared_episode!;
		expect([e.season, e.episode]).toEqual([1000, 10000]);
	});

	it('is absent when the list has none, as from an older build', () => {
		expect('shared_episode' in parse(undefined)).toBe(false);
	});
});

describe('removal_requests (#376 — members asking the owner to remove a title)', () => {
	const AT = '2026-12-01T00:00:00.000Z';
	const ACCOUNT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
	function parse(removal_requests: unknown) {
		return parseBackupItemPublic({
			tmdb_id: 1,
			media_type: 'movie',
			title: 'T',
			poster_path: null,
			overview: null,
			providers: [],
			runtime_minutes: 100,
			seasons: [],
			watched_seasons: [],
			added_at: '2026-01-01T00:00:00Z',
			watched_at: null,
			removal_requests
		})!;
	}

	it('round-trips each of the three states with its stamp', () => {
		for (const state of ['asked', 'kept', 'withdrawn']) {
			expect(parse({ [ACCOUNT]: { state, at: AT } }).removal_requests).toEqual({
				[ACCOUNT]: { state, at: AT }
			});
		}
	});

	it('drops an entry it could not read or merge, and keeps the good ones beside it', () => {
		const good = '11111111-1111-4111-8111-111111111111';
		const parsed = parse({
			[good]: { state: 'asked', at: AT },
			[ACCOUNT]: { state: 'removed', at: AT },
			['b'.repeat(8)]: { state: 'asked', at: 'soon' },
			['c'.repeat(8)]: { state: 'asked' },
			['d'.repeat(8)]: 'asked',
			['e'.repeat(8)]: null
		}).removal_requests;
		expect(Object.keys(parsed ?? {})).toEqual([good]);
	});

	it('refuses keys that could reach the prototype, or that are not account ids', () => {
		const parsed = parse(
			JSON.parse(
				`{"__proto__":{"state":"asked","at":"${AT}"},"constructor":{"state":"asked","at":"${AT}"},"not an id!":{"state":"asked","at":"${AT}"}}`
			)
		);
		expect('removal_requests' in parsed).toBe(false);
		expect(({} as Record<string, unknown>).state).toBeUndefined();
	});

	it('is absent when there is nothing usable, and for a malformed value', () => {
		expect('removal_requests' in parse(undefined)).toBe(false);
		expect('removal_requests' in parse({})).toBe(false);
		expect('removal_requests' in parse([])).toBe(false);
		expect('removal_requests' in parse('asked')).toBe(false);
		expect('removal_requests' in parse(null)).toBe(false);
	});

	it('caps how many accounts one title can carry', () => {
		const many = Object.fromEntries(
			Array.from({ length: 80 }, (_, i) => [`acct${i}`, { state: 'asked', at: AT }])
		);
		expect(Object.keys(parse(many).removal_requests ?? {}).length).toBe(50);
	});
});

describe('season_watch (#329 — per-member season progress)', () => {
	function parse(season_watch: unknown) {
		const result = deserializeAppState({
			version: APP_STATE_VERSION,
			items: [
				{
					tmdb_id: 1,
					media_type: 'tv',
					title: 'T',
					poster_path: null,
					overview: null,
					providers: [],
					runtime_minutes: 45,
					seasons: [],
					watched_seasons: [],
					added_at: '2026-01-01T00:00:00Z',
					watched_at: null,
					season_watch
				}
			],
			prefs: {}
		});
		return result.items[0].season_watch;
	}
	const AT = '2026-08-01T00:00:00.000Z';

	it('round-trips a valid map, sorting and de-duplicating the seasons', () => {
		expect({ ...parse({ 'account-1': { seasons: [3, 1, 3, 2], at: AT } }) }).toEqual({
			'account-1': { seasons: [1, 2, 3], at: AT }
		});
	});

	it('keeps an empty list: it is how clearing progress is recorded', () => {
		expect({ ...parse({ 'account-1': { seasons: [], at: AT } }) }).toEqual({
			'account-1': { seasons: [], at: AT }
		});
	});

	it('drops entries with no valid stamp or no season list', () => {
		const out = parse({
			'account-1': { seasons: [1], at: 'not-a-date' },
			'account-2': { seasons: 'x', at: AT },
			'account-3': { seasons: [2], at: AT }
		});
		expect(Object.keys({ ...out })).toEqual(['account-3']);
	});

	it('filters season numbers to whole numbers in range', () => {
		const out = parse({ 'account-1': { seasons: [0, 1.5, -1, 2, 1001, 'x', null, 3], at: AT } });
		expect(out!['account-1'].seasons).toEqual([0, 2, 3]);
	});

	it('rejects dangerous or malformed account keys and a non-object map', () => {
		expect(parse({ __proto__: { seasons: [1], at: AT } })).toBeUndefined();
		expect(parse({ constructor: { seasons: [1], at: AT } })).toBeUndefined();
		expect(parse({ 'bad key!': { seasons: [1], at: AT } })).toBeUndefined();
		expect(parse([{ seasons: [1], at: AT }])).toBeUndefined();
		expect(parse('nope')).toBeUndefined();
	});

	it('caps how many accounts and seasons one payload can carry', () => {
		const many = Object.fromEntries(
			Array.from({ length: 80 }, (_, i) => [`a${i}`, { seasons: [1], at: AT }])
		);
		expect(Object.keys({ ...parse(many) })).toHaveLength(50);
		const longList = Array.from({ length: 300 }, (_, i) => i);
		expect(
			parse({ 'account-1': { seasons: longList, at: AT } })!['account-1'].seasons
		).toHaveLength(100);
	});
});

describe('queue_tags (#274)', () => {
	function backupWith(itemOverrides: Record<string, unknown>) {
		return {
			version: APP_STATE_VERSION,
			items: [
				{
					tmdb_id: 1,
					media_type: 'movie',
					title: 'T',
					poster_path: null,
					overview: null,
					providers: [],
					runtime_minutes: 90,
					seasons: [],
					watched_seasons: [],
					added_at: '2026-01-01T00:00:00.000Z',
					watched_at: null,
					...itemOverrides
				}
			]
		};
	}

	it('round-trips a well-formed queue_tags map', () => {
		const result = deserializeAppState(
			backupWith({
				queue_tags: {
					Horror: { at: '2026-08-01T00:00:00.000Z', rank: 2 },
					Comedy: { at: '2026-08-02T00:00:00.000Z', deleted: true }
				}
			})
		);
		expect(result.items[0].queue_tags).toEqual({
			Horror: { at: '2026-08-01T00:00:00.000Z', rank: 2 },
			Comedy: { at: '2026-08-02T00:00:00.000Z', deleted: true }
		});
	});

	it('drops an entry missing the required at timestamp', () => {
		const result = deserializeAppState(backupWith({ queue_tags: { Horror: { rank: 1 } } }));
		expect(result.items[0].queue_tags).toBeUndefined();
	});

	it('accepts deleted only as the literal true, not a truthy string', () => {
		const result = deserializeAppState(
			backupWith({ queue_tags: { Horror: { at: '2026-08-01T00:00:00.000Z', deleted: 'yes' } } })
		);
		expect(result.items[0].queue_tags?.Horror.deleted).toBeUndefined();
	});

	it('rejects __proto__/constructor/prototype as list names without polluting Object.prototype', () => {
		const before = ({} as Record<string, unknown>).polluted;
		const result = deserializeAppState(
			backupWith({
				queue_tags: {
					__proto__: { at: '2026-08-01T00:00:00.000Z' },
					constructor: { at: '2026-08-01T00:00:00.000Z' },
					Legit: { at: '2026-08-01T00:00:00.000Z' }
				}
			})
		);
		expect(result.items[0].queue_tags).toEqual({ Legit: { at: '2026-08-01T00:00:00.000Z' } });
		expect(({} as Record<string, unknown>).polluted).toBe(before);
	});

	it('caps queue_tags at 50 lists', () => {
		const queue_tags: Record<string, unknown> = {};
		for (let i = 0; i < 80; i++) queue_tags[`List ${i}`] = { at: '2026-08-01T00:00:00.000Z' };
		const result = deserializeAppState(backupWith({ queue_tags }));
		expect(Object.keys(result.items[0].queue_tags ?? {})).toHaveLength(50);
	});

	it('truncates a list name past 40 characters rather than rejecting it', () => {
		const longName = 'x'.repeat(60);
		const result = deserializeAppState(
			backupWith({ queue_tags: { [longName]: { at: '2026-08-01T00:00:00.000Z' } } })
		);
		expect(Object.keys(result.items[0].queue_tags ?? {})).toEqual([longName.slice(0, 40)]);
	});

	it('omits queue_tags entirely when the map has no valid entries', () => {
		const result = deserializeAppState(
			backupWith({ queue_tags: { Horror: { at: 'not-a-date' } } })
		);
		expect(result.items[0].queue_tags).toBeUndefined();
	});

	it('ignores a non-object queue_tags value rather than throwing', () => {
		const result = deserializeAppState(backupWith({ queue_tags: 'not-an-object' }));
		expect(result.items[0].queue_tags).toBeUndefined();
	});
});

describe('hints (#289)', () => {
	it('round-trips a well-formed hints map', () => {
		const result = deserializeAppState({
			items: [],
			prefs: {
				hints: {
					gantt: { usedAt: '2026-09-01T00:00:00.000Z' },
					suggest: { dismissedAt: '2026-08-15T00:00:00.000Z', showCount: 1 }
				}
			}
		});
		expect(result.prefs?.hints).toEqual({
			gantt: { usedAt: '2026-09-01T00:00:00.000Z' },
			suggest: { dismissedAt: '2026-08-15T00:00:00.000Z', showCount: 1 }
		});
	});

	it('keeps the backup nudge’s state, which is how a dismissal follows the account (#258)', () => {
		const result = deserializeAppState({
			items: [],
			prefs: { hints: { backup: { usedAt: '2026-12-02T00:00:00.000Z' } } }
		});
		expect(result.prefs?.hints).toEqual({ backup: { usedAt: '2026-12-02T00:00:00.000Z' } });
	});

	it('drops an id outside the known hint set', () => {
		const result = deserializeAppState({
			items: [],
			prefs: { hints: { notAHint: { dismissedAt: '2026-08-15T00:00:00.000Z' } } }
		});
		expect(result.prefs?.hints).toBeUndefined();
	});

	it('drops a malformed dismissedAt/usedAt date rather than trusting it', () => {
		const result = deserializeAppState({
			items: [],
			prefs: { hints: { gantt: { dismissedAt: 'not-a-date', usedAt: 'also-not-a-date' } } }
		});
		expect(result.prefs?.hints).toBeUndefined();
	});

	it('keeps showCount alongside a dropped malformed date on the same entry', () => {
		const result = deserializeAppState({
			items: [],
			prefs: { hints: { suggest: { dismissedAt: 'not-a-date', showCount: 2 } } }
		});
		expect(result.prefs?.hints).toEqual({ suggest: { showCount: 2 } });
	});

	it('omits hints entirely when the map has no valid entries', () => {
		const result = deserializeAppState({ items: [], prefs: { hints: {} } });
		expect(result.prefs?.hints).toBeUndefined();
	});

	it('ignores a non-object hints value rather than throwing', () => {
		const result = deserializeAppState({ items: [], prefs: { hints: 'not-an-object' } });
		expect(result.prefs?.hints).toBeUndefined();
	});
});

describe('notes (#155)', () => {
	function backupWith(itemOverrides: Record<string, unknown>) {
		return {
			version: APP_STATE_VERSION,
			items: [
				{
					tmdb_id: 1,
					media_type: 'movie',
					title: 'T',
					poster_path: null,
					overview: null,
					providers: [],
					runtime_minutes: 90,
					seasons: [],
					watched_seasons: [],
					added_at: '2026-01-01T00:00:00Z',
					watched_at: null,
					...itemOverrides
				}
			],
			prefs: {}
		};
	}

	it('round-trips a note', () => {
		const result = deserializeAppState(backupWith({ notes: 'watch with the group' }));
		expect(result.items[0].notes).toBe('watch with the group');
	});

	it('omits notes when absent', () => {
		const result = deserializeAppState(backupWith({}));
		expect(result.items[0].notes).toBeUndefined();
	});

	it('drops an empty-string note rather than keeping it', () => {
		const result = deserializeAppState(backupWith({ notes: '' }));
		expect(result.items[0].notes).toBeUndefined();
	});

	it('round-trips in_library_at and drops an invalid one', () => {
		const ok = deserializeAppState(backupWith({ in_library_at: '2026-03-01T00:00:00.000Z' }));
		expect(ok.items[0].in_library_at).toBe('2026-03-01T00:00:00.000Z');
		const bad = deserializeAppState(backupWith({ in_library_at: 'yes' }));
		expect(bad.items[0].in_library_at).toBeUndefined();
	});

	it('ignores a non-string notes value rather than throwing', () => {
		const result = deserializeAppState(backupWith({ notes: 12345 }));
		expect(result.items[0].notes).toBeUndefined();
	});

	it('caps a note at NOTE_MAX_LENGTH', async () => {
		const { NOTE_MAX_LENGTH } = await import('./db');
		const result = deserializeAppState(backupWith({ notes: 'x'.repeat(NOTE_MAX_LENGTH + 500) }));
		expect(result.items[0].notes).toHaveLength(NOTE_MAX_LENGTH);
	});
});
