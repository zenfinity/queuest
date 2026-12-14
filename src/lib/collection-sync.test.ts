import { describe, it, expect, vi, beforeEach } from 'vitest';
import { generateShareKey, importDek } from './crypto';
import { gzip } from './gzip';
import {
	mergeCollectionWatch,
	mergeCollectionSeasonWatch,
	mergeCollectionItem,
	mergeCollectionItems,
	mergeCollectionBallots,
	syncCollectionItems,
	syncCollectionBallots,
	fetchCollectionState,
	diffItemsToActivity,
	MAX_BALLOT_SIZE,
	CollectionKeyRotatedError,
	CollectionUpdateRequiredError,
	COLLECTION_FORMAT,
	mergeSharedWatch,
	mergeSharedSeasons,
	mergeSharedEpisode,
	mergeRemovalRequests,
	removalRequestWins,
	sharedEpisodePosition,
	sharedEpisodeView,
	queueEpisodeFromShared,
	clearTickedEpisode,
	effectiveSharedWatch,
	effectiveSharedSeasons,
	isSharedWatched,
	sharedSeasonList,
	stampAfter,
	type CollectionItem,
	type BallotEntry
} from './collection-sync';
import { ACTIVITY_MAX_ENTRIES, type ActivityEntry } from './activity';

const reportFailure = vi.fn();
vi.mock('./report-failure', () => ({
	reportFailure: (...args: unknown[]) => reportFailure(...args)
}));

beforeEach(() => {
	reportFailure.mockReset();
});

const ALICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BOB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const COLL = '11111111-1111-4111-8111-111111111111';

function item(over: Partial<CollectionItem> = {}): CollectionItem {
	return {
		tmdb_id: 42,
		media_type: 'movie',
		title: 'The Princess Bride',
		poster_path: null,
		overview: null,
		providers: [],
		runtime_minutes: 98,
		seasons: [],
		watched_seasons: [],
		added_at: '2026-08-01T00:00:00.000Z',
		watched_at: null,
		updated_at: '2026-08-01T00:00:00.000Z',
		...over
	};
}

describe('mergeCollectionWatch', () => {
	it('unions marks from both sides', () => {
		const merged = mergeCollectionWatch(
			{ [ALICE]: '2026-08-01T00:00:00Z' },
			{ [BOB]: '2026-08-02T00:00:00Z' }
		);
		expect(merged).toEqual({ [ALICE]: '2026-08-01T00:00:00Z', [BOB]: '2026-08-02T00:00:00Z' });
	});

	// The bug #188 exists to fix: whole-item LWW would drop one of these.
	it('does not let one member’s mark clobber another’s', () => {
		const local = { [ALICE]: '2026-08-01T00:00:00Z' };
		const remote = { [BOB]: '2026-08-01T00:00:01Z' };
		const merged = mergeCollectionWatch(local, remote)!;
		expect(merged[ALICE]).toBeTruthy();
		expect(merged[BOB]).toBeTruthy();
	});

	it('takes the newer mark within the same account’s own entry', () => {
		const merged = mergeCollectionWatch(
			{ [ALICE]: '2026-08-01T00:00:00Z' },
			{ [ALICE]: '2026-08-02T00:00:00Z' }
		)!;
		expect(merged[ALICE]).toBe('2026-08-02T00:00:00Z');
	});

	it('handles either side being absent', () => {
		expect(mergeCollectionWatch(undefined, { [ALICE]: 'x' })).toEqual({ [ALICE]: 'x' });
		expect(mergeCollectionWatch({ [ALICE]: 'x' }, undefined)).toEqual({ [ALICE]: 'x' });
		expect(mergeCollectionWatch(undefined, undefined)).toBeUndefined();
	});
});

function ballot(items: string[], updatedAt: string): BallotEntry {
	return { items, updatedAt };
}

describe('mergeCollectionBallots', () => {
	it('unions ballots from both sides', () => {
		const merged = mergeCollectionBallots(
			{ [ALICE]: ballot(['movie:1'], '2026-08-01T00:00:00Z') },
			{ [BOB]: ballot(['movie:2'], '2026-08-02T00:00:00Z') }
		);
		expect(merged[ALICE].items).toEqual(['movie:1']);
		expect(merged[BOB].items).toEqual(['movie:2']);
	});

	it('takes the whole newer ballot within one account, not a per-item merge', () => {
		const merged = mergeCollectionBallots(
			{ [ALICE]: ballot(['movie:1', 'movie:2'], '2026-08-01T00:00:00Z') },
			{ [ALICE]: ballot(['movie:3'], '2026-08-02T00:00:00Z') }
		);
		// The newer ballot replaces the older one outright — movie:1/movie:2
		// don't linger merged in alongside movie:3.
		expect(merged[ALICE].items).toEqual(['movie:3']);
	});

	it('handles either side being empty', () => {
		const a = { [ALICE]: ballot(['movie:1'], '2026-08-01T00:00:00Z') };
		expect(mergeCollectionBallots(a, {})).toEqual(a);
		expect(mergeCollectionBallots({}, a)).toEqual(a);
		expect(mergeCollectionBallots({}, {})).toEqual({});
	});
});

describe('mergeCollectionItem', () => {
	it('keeps added_by_account_id stable across an LWW-losing edit', () => {
		const local = item({ added_by_account_id: ALICE, updated_at: '2026-08-01T00:00:00Z' });
		const remote = item({
			added_by_account_id: null,
			updated_at: '2026-08-02T00:00:00Z',
			title: 'Retitled'
		});
		const merged = mergeCollectionItem(local, remote);
		// Remote wins the LWW bundle (newer updated_at)...
		expect(merged.title).toBe('Retitled');
		// ...but attribution isn't part of that bundle.
		expect(merged.added_by_account_id).toBe(ALICE);
	});

	it('merges in_library marks per account, like watch', () => {
		const local = item({
			in_library: { [ALICE]: '2026-08-01T00:00:00Z' },
			updated_at: '2026-08-05T00:00:00Z'
		});
		const remote = item({
			in_library: { [BOB]: '2026-08-02T00:00:00Z' },
			updated_at: '2026-08-01T00:00:00Z'
		});
		expect(mergeCollectionItem(local, remote).in_library).toEqual({
			[ALICE]: '2026-08-01T00:00:00Z',
			[BOB]: '2026-08-02T00:00:00Z'
		});
	});

	it('unions watched_seasons the same way personal sync does', () => {
		const local = item({ watched_seasons: [1, 2] });
		const remote = item({ watched_seasons: [2, 3] });
		expect(mergeCollectionItem(local, remote).watched_seasons).toEqual([1, 2, 3]);
	});

	it('keeps the earliest added_at regardless of which side wins LWW', () => {
		const local = item({ added_at: '2026-08-05T00:00:00Z', updated_at: '2026-08-05T00:00:00Z' });
		const remote = item({ added_at: '2026-08-01T00:00:00Z', updated_at: '2026-08-06T00:00:00Z' });
		expect(mergeCollectionItem(local, remote).added_at).toBe('2026-08-01T00:00:00Z');
	});
});

describe('mergeCollectionItems — concurrent add/remove', () => {
	it('a title added on only one side survives the merge', () => {
		const local = [item({ tmdb_id: 1 }), item({ tmdb_id: 2 })];
		const remote = [item({ tmdb_id: 1 })];
		const merged = mergeCollectionItems(local, remote);
		expect(merged.map((i) => i.tmdb_id).sort()).toEqual([1, 2]);
	});

	it('a soft-delete (tombstone) on one side is not resurrected by the other, once it is the newer edit', () => {
		const local = [
			item({ tmdb_id: 1, deleted_at: '2026-08-10T00:00:00Z', updated_at: '2026-08-10T00:00:00Z' })
		];
		const remote = [item({ tmdb_id: 1, deleted_at: null, updated_at: '2026-08-01T00:00:00Z' })];
		const merged = mergeCollectionItems(local, remote);
		expect(merged[0].deleted_at).toBe('2026-08-10T00:00:00Z');
	});

	it('two members adding different titles at once both survive', () => {
		const local = [item({ tmdb_id: 100, title: 'Alice’s pick' })];
		const remote = [item({ tmdb_id: 200, title: 'Bob’s pick' })];
		const merged = mergeCollectionItems(local, remote);
		expect(merged).toHaveLength(2);
	});
});

// ── Pull/push cycle, including the 409 retry loop ──────────────────────────

function makeCrypto() {
	return async () => {
		const dekB64 = await generateShareKey();
		return importDek(dekB64, false);
	};
}

async function pulledResponse(
	items: CollectionItem[],
	dek: CryptoKey,
	version: number,
	dekVersion = 1
) {
	const { encryptBytesWithDek } = await import('./crypto');
	const compressed = await gzip(new TextEncoder().encode(JSON.stringify({ items })));
	const ciphertext = await encryptBytesWithDek(compressed, dek);
	return new Response(ciphertext, {
		status: 200,
		headers: {
			'X-Sync-Version': String(version),
			'X-Collection-Dek-Version': String(dekVersion)
		}
	});
}

describe('fetchCollectionState', () => {
	it('decrypts and validates items through the untrusted-payload parser', async () => {
		const getDek = makeCrypto();
		const dek = await getDek();
		const remoteItems = [item({ tmdb_id: 7, watch: { [ALICE]: '2026-08-01T00:00:00.000Z' } })];

		vi.stubGlobal(
			'fetch',
			vi.fn(async () => pulledResponse(remoteItems, dek, 3))
		);

		const { items } = await fetchCollectionState(COLL, dek);
		expect(items).toHaveLength(1);
		expect(items[0].watch?.[ALICE]).toBe('2026-08-01T00:00:00.000Z');
	});

	it('drops a malformed item rather than trusting it', async () => {
		const getDek = makeCrypto();
		const dek = await getDek();
		const { encryptBytesWithDek } = await import('./crypto');
		const compressed = await gzip(
			new TextEncoder().encode(JSON.stringify({ items: [{ title: 'no tmdb_id' }] }))
		);
		const ciphertext = await encryptBytesWithDek(compressed, dek);
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response(ciphertext, {
						status: 200,
						headers: { 'X-Sync-Version': '1', 'X-Collection-Dek-Version': '1' }
					})
			)
		);

		expect((await fetchCollectionState(COLL, dek)).items).toEqual([]);
		expect(reportFailure).toHaveBeenCalledWith('backup_item_parse_rejected');
	});

	it('does not report a parse rejection when every item is well-formed', async () => {
		const getDek = makeCrypto();
		const dek = await getDek();
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => pulledResponse([item()], dek, 1))
		);

		await fetchCollectionState(COLL, dek);
		expect(reportFailure).not.toHaveBeenCalledWith('backup_item_parse_rejected');
	});

	it('reports and throws CollectionKeyRotatedError when the blob is under a generation this client does not hold, without attempting to decrypt', async () => {
		const getDek = makeCrypto();
		const dek = await getDek();
		const fetchMock = vi.fn(async () => pulledResponse([item()], dek, 1, 2));
		vi.stubGlobal('fetch', fetchMock);

		await expect(fetchCollectionState(COLL, dek, 1)).rejects.toBeInstanceOf(
			CollectionKeyRotatedError
		);
		expect(reportFailure).toHaveBeenCalledWith('collection_dek_mismatch');
	});

	it('does not check dek version when the caller has no expectation to compare against', async () => {
		const getDek = makeCrypto();
		const dek = await getDek();
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => pulledResponse([item()], dek, 1, 2))
		);

		// No expectedDekVersion passed — same behavior as before #254.
		await expect(fetchCollectionState(COLL, dek)).resolves.toBeTruthy();
		expect(reportFailure).not.toHaveBeenCalled();
	});

	it('reports collection_decrypt_failed when decryption fails despite the dek version matching', async () => {
		const getDek = makeCrypto();
		const dek = await getDek();
		const wrongDek = await getDek();
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => pulledResponse([item()], wrongDek, 1, 1))
		);

		// expectedDekVersion (1) matches the header (1), so this isn't a
		// generation mismatch — decrypting with the wrong key nonetheless
		// throws, and that's the genuine-corruption case.
		await expect(fetchCollectionState(COLL, dek, 1)).rejects.toThrow();
		expect(reportFailure).toHaveBeenCalledWith('collection_decrypt_failed');
		expect(reportFailure).not.toHaveBeenCalledWith('collection_dek_mismatch');
	});

	it('returns an empty ballots map for an empty or missing blob', async () => {
		const getDek = makeCrypto();
		const dek = await getDek();
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => pulledResponse([], dek, 1))
		);

		expect((await fetchCollectionState(COLL, dek)).ballots).toEqual({});
	});

	it('decrypts and validates ballots through the untrusted-payload parser', async () => {
		const getDek = makeCrypto();
		const dek = await getDek();
		const { encryptBytesWithDek } = await import('./crypto');
		const compressed = await gzip(
			new TextEncoder().encode(
				JSON.stringify({
					items: [],
					ballots: {
						[ALICE]: { items: ['movie:42', 'tv:7'], updatedAt: '2026-08-01T00:00:00.000Z' }
					}
				})
			)
		);
		const ciphertext = await encryptBytesWithDek(compressed, dek);
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response(ciphertext, {
						status: 200,
						headers: { 'X-Sync-Version': '1', 'X-Collection-Dek-Version': '1' }
					})
			)
		);

		const { ballots } = await fetchCollectionState(COLL, dek);
		expect(ballots[ALICE]).toEqual({
			items: ['movie:42', 'tv:7'],
			updatedAt: '2026-08-01T00:00:00.000Z'
		});
	});

	it('drops a malformed ballot entry rather than trusting it', async () => {
		const getDek = makeCrypto();
		const dek = await getDek();
		const { encryptBytesWithDek } = await import('./crypto');
		const compressed = await gzip(
			new TextEncoder().encode(
				JSON.stringify({
					items: [],
					ballots: {
						[ALICE]: { items: ['not-a-valid-key'], updatedAt: 'not-a-date' },
						__proto__: { items: ['movie:1'], updatedAt: '2026-08-01T00:00:00.000Z' }
					}
				})
			)
		);
		const ciphertext = await encryptBytesWithDek(compressed, dek);
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response(ciphertext, {
						status: 200,
						headers: { 'X-Sync-Version': '1', 'X-Collection-Dek-Version': '1' }
					})
			)
		);

		expect((await fetchCollectionState(COLL, dek)).ballots).toEqual({});
	});
});

describe('syncCollectionItems — the 409 retry loop', () => {
	it('re-fetches, re-merges, and re-applies the mutation until the push lands', async () => {
		const dek = await importDek(await generateShareKey(), false);
		let serverVersion = 1;
		let serverItems: CollectionItem[] = [];
		let putAttempts = 0;

		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: string, init?: RequestInit) => {
				if (!init || init.method === undefined) {
					return pulledResponse(serverItems, dek, serverVersion);
				}
				if (init.method === 'PUT') {
					putAttempts++;
					// The first PUT loses the race — another writer's version has
					// already moved past what this attempt expected.
					if (putAttempts === 1) {
						serverVersion++;
						serverItems = [item({ tmdb_id: 999, title: 'a concurrent writer’s addition' })];
						return new Response(JSON.stringify({ error: 'Version conflict' }), { status: 409 });
					}
					serverVersion++;
					const body = await new Response(init.body as BodyInit).arrayBuffer();
					const { decryptBytesWithDek } = await import('./crypto');
					const plain = await decryptBytesWithDek(body, dek);
					const { gunzip } = await import('./gzip');
					const json = JSON.parse(new TextDecoder().decode(await gunzip(plain))) as {
						items: CollectionItem[];
					};
					serverItems = json.items;
					return Response.json({ version: serverVersion });
				}
				throw new Error('unexpected method');
			})
		);

		// Upsert-by-key, not blind append: applyMutation can run more than once
		// (once per retry), so it has to be idempotent the same way merge itself
		// is — re-applying "add this title" twice must not duplicate it.
		const result = await syncCollectionItems(COLL, dek, [], (merged) => {
			if (merged.some((i) => i.tmdb_id === 1)) return merged;
			return [...merged, item({ tmdb_id: 1, title: 'my new addition' })];
		});

		// Retried once, succeeded on the second attempt.
		expect(putAttempts).toBe(2);
		// Both this device's mutation AND the concurrent writer's addition
		// survive — the retry re-merged against the newer remote rather than
		// blindly overwriting it.
		const ids = result.map((i) => i.tmdb_id).sort();
		expect(ids).toEqual([1, 999]);
	});

	// jitteredBackoff uses real setTimeout, not a mocked clock — MAX_RETRIES=5
	// straight conflicts sums up to ~6s of real backoff in the worst case, which
	// occasionally races past vitest's 5000ms default and flakes. Explicit
	// timeout, not a shorter retry count or a fake clock: this test's whole
	// point is exercising the real backoff, so it needs headroom for the real
	// delay rather than a rewrite of the thing it's testing.
	it('gives up after MAX_RETRIES straight conflicts', async () => {
		const dek = await importDek(await generateShareKey(), false);
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: string, init?: RequestInit) => {
				if (!init || init.method === undefined) return pulledResponse([], dek, 1);
				return new Response(JSON.stringify({ error: 'Version conflict' }), { status: 409 });
			})
		);

		await expect(syncCollectionItems(COLL, dek, [], (merged) => merged)).rejects.toThrow(
			/repeated conflicts/i
		);
		expect(reportFailure).toHaveBeenCalledWith('collection_sync_409_exhausted');
	}, 15000);

	it('surfaces a rotated-key conflict distinctly from a version conflict', async () => {
		const dek = await importDek(await generateShareKey(), false);
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: string, init?: RequestInit) => {
				if (!init || init.method === undefined) return pulledResponse([], dek, 1);
				return new Response(JSON.stringify({ error: 'Key rotated — re-fetch and retry' }), {
					status: 409
				});
			})
		);

		await expect(syncCollectionItems(COLL, dek, [], (m) => m)).rejects.toBeInstanceOf(
			CollectionKeyRotatedError
		);
		expect(reportFailure).toHaveBeenCalledWith('collection_key_rotated');
	});

	it('relays existing ballots through unchanged on an item-only mutation', async () => {
		const dek = await importDek(await generateShareKey(), false);
		const existingBallots = { [ALICE]: ballot(['movie:1'], '2026-08-01T00:00:00Z') };
		let pushedBallots: unknown;

		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: string, init?: RequestInit) => {
				if (!init || init.method === undefined) {
					const { encryptBytesWithDek } = await import('./crypto');
					const compressed = await gzip(
						new TextEncoder().encode(JSON.stringify({ items: [], ballots: existingBallots }))
					);
					const ciphertext = await encryptBytesWithDek(compressed, dek);
					return new Response(ciphertext, {
						status: 200,
						headers: { 'X-Sync-Version': '1', 'X-Collection-Dek-Version': '1' }
					});
				}
				const body = await new Response(init.body as BodyInit).arrayBuffer();
				const { decryptBytesWithDek } = await import('./crypto');
				const plain = await decryptBytesWithDek(body, dek);
				const { gunzip } = await import('./gzip');
				const json = JSON.parse(new TextDecoder().decode(await gunzip(plain))) as {
					ballots: unknown;
				};
				pushedBallots = json.ballots;
				return Response.json({ version: 2 });
			})
		);

		await syncCollectionItems(COLL, dek, [], (merged) => [
			...merged,
			item({ tmdb_id: 1, title: 'added' })
		]);

		expect(pushedBallots).toEqual(existingBallots);
	});
});

describe('syncCollectionBallots — the 409 retry loop', () => {
	it('re-fetches, re-merges, and re-applies the mutation until the push lands', async () => {
		const dek = await importDek(await generateShareKey(), false);
		let serverVersion = 1;
		let serverBallots: Record<string, BallotEntry> = {};
		let putAttempts = 0;

		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: string, init?: RequestInit) => {
				if (!init || init.method === undefined) {
					const { encryptBytesWithDek } = await import('./crypto');
					const compressed = await gzip(
						new TextEncoder().encode(JSON.stringify({ items: [], ballots: serverBallots }))
					);
					const ciphertext = await encryptBytesWithDek(compressed, dek);
					return new Response(ciphertext, {
						status: 200,
						headers: { 'X-Sync-Version': String(serverVersion), 'X-Collection-Dek-Version': '1' }
					});
				}
				if (init.method === 'PUT') {
					putAttempts++;
					if (putAttempts === 1) {
						serverVersion++;
						serverBallots = { [BOB]: ballot(['movie:2'], '2026-08-02T00:00:00Z') };
						return new Response(JSON.stringify({ error: 'Version conflict' }), { status: 409 });
					}
					serverVersion++;
					const body = await new Response(init.body as BodyInit).arrayBuffer();
					const { decryptBytesWithDek } = await import('./crypto');
					const plain = await decryptBytesWithDek(body, dek);
					const { gunzip } = await import('./gzip');
					const json = JSON.parse(new TextDecoder().decode(await gunzip(plain))) as {
						ballots: Record<string, BallotEntry>;
					};
					serverBallots = json.ballots;
					return Response.json({ version: serverVersion });
				}
				throw new Error('unexpected method');
			})
		);

		const result = await syncCollectionBallots(COLL, dek, {}, (merged) => ({
			...merged,
			[ALICE]: ballot(['movie:1'], '2026-08-03T00:00:00Z')
		}));

		expect(putAttempts).toBe(2);
		// Both this device's ballot AND the concurrent writer's ballot survive —
		// the retry re-merged against the newer remote rather than overwriting it.
		expect(Object.keys(result).sort()).toEqual([ALICE, BOB].sort());
	});

	// See the matching syncCollectionItems test above for why this needs an
	// explicit timeout rather than the vitest default.
	it('gives up after MAX_RETRIES straight conflicts', async () => {
		const dek = await importDek(await generateShareKey(), false);
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: string, init?: RequestInit) => {
				if (!init || init.method === undefined) return pulledResponse([], dek, 1);
				return new Response(JSON.stringify({ error: 'Version conflict' }), { status: 409 });
			})
		);

		await expect(syncCollectionBallots(COLL, dek, {}, (merged) => merged)).rejects.toThrow(
			/repeated conflicts/i
		);
		expect(reportFailure).toHaveBeenCalledWith('collection_sync_409_exhausted');
	}, 15000);
});

describe('MAX_BALLOT_SIZE', () => {
	it('is 5 — up to 5 ranked picks per member', () => {
		expect(MAX_BALLOT_SIZE).toBe(5);
	});
});

describe('the blob format guard (#336)', () => {
	it('sends the format it writes on every PUT', async () => {
		const dek = await importDek(await generateShareKey(), false);
		let sentFormat: string | null = null;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: string, init?: RequestInit) => {
				if (init?.method === 'PUT') {
					sentFormat = new Headers(init.headers).get('X-Collection-Format');
					return Response.json({ version: 2 });
				}
				return pulledResponse([], dek, 1);
			})
		);

		await syncCollectionItems(COLL, dek, [], (merged) => merged);

		expect(sentFormat).toBe(String(COLLECTION_FORMAT));
	});

	it('treats a 426 as final: no retry, reports it, and says to reload', async () => {
		const dek = await importDek(await generateShareKey(), false);
		let puts = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: string, init?: RequestInit) => {
				if (init?.method === 'PUT') {
					puts++;
					return new Response(JSON.stringify({ error: 'newer' }), { status: 426 });
				}
				return pulledResponse([], dek, 1);
			})
		);

		const attempt = syncCollectionItems(COLL, dek, [], (merged) => merged);

		await expect(attempt).rejects.toBeInstanceOf(CollectionUpdateRequiredError);
		await expect(attempt).rejects.toThrow(/Reload to keep editing/);
		expect(puts).toBe(1);
		expect(reportFailure).toHaveBeenCalledWith('collection_format_refused');
	});

	it('does the same on the ballot path', async () => {
		const dek = await importDek(await generateShareKey(), false);
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: string, init?: RequestInit) =>
				init?.method === 'PUT' ? new Response('{}', { status: 426 }) : pulledResponse([], dek, 1)
			)
		);

		await expect(syncCollectionBallots(COLL, dek, {}, (b) => b)).rejects.toBeInstanceOf(
			CollectionUpdateRequiredError
		);
	});
});

describe('mergeCollectionSeasonWatch (#329)', () => {
	const e = (seasons: number[], at: string) => ({ seasons, at });

	it('takes the newer entry whole within one account, so clearing a season sticks', () => {
		const merged = mergeCollectionSeasonWatch(
			{ [ALICE]: e([1, 2], '2026-08-01T00:00:00Z') },
			{ [ALICE]: e([1], '2026-08-02T00:00:00Z') }
		)!;
		// Not a union: S2 was unmarked on the newer side and stays unmarked.
		expect(merged[ALICE].seasons).toEqual([1]);
	});

	it('an empty list with a newer stamp beats a stale non-empty one', () => {
		const merged = mergeCollectionSeasonWatch(
			{ [ALICE]: e([1, 2, 3], '2026-08-01T00:00:00Z') },
			{ [ALICE]: e([], '2026-08-05T00:00:00Z') }
		)!;
		expect(merged[ALICE].seasons).toEqual([]);
	});

	it('does not let one member’s progress touch another’s', () => {
		const merged = mergeCollectionSeasonWatch(
			{ [ALICE]: e([1], '2026-08-01T00:00:00Z') },
			{ [BOB]: e([2, 3], '2026-08-01T00:00:01Z') }
		)!;
		expect(merged[ALICE].seasons).toEqual([1]);
		expect(merged[BOB].seasons).toEqual([2, 3]);
	});

	it('keeps the local side on equal stamps, and handles either side being absent', () => {
		const at = '2026-08-01T00:00:00Z';
		expect(
			mergeCollectionSeasonWatch({ [ALICE]: e([1], at) }, { [ALICE]: e([2], at) })![ALICE].seasons
		).toEqual([1]);
		expect(mergeCollectionSeasonWatch(undefined, { [ALICE]: e([1], at) })).toEqual({
			[ALICE]: e([1], at)
		});
		expect(mergeCollectionSeasonWatch(undefined, undefined)).toBeUndefined();
	});

	it('is part of the item merge, independent of which side wins the rest of the fields', () => {
		const older = item({
			updated_at: '2026-08-01T00:00:00.000Z',
			season_watch: { [ALICE]: e([1], '2026-08-03T00:00:00.000Z') }
		});
		const newer = item({
			updated_at: '2026-08-02T00:00:00.000Z',
			title: 'Renamed',
			season_watch: { [BOB]: e([2], '2026-08-01T00:00:00.000Z') }
		});
		const merged = mergeCollectionItem(older, newer);
		expect(merged.title).toBe('Renamed');
		expect(merged.season_watch?.[ALICE]?.seasons).toEqual([1]);
		expect(merged.season_watch?.[BOB]?.seasons).toEqual([2]);
	});

	it('this build writes format 7, which is what makes older builds refuse the list (#376)', () => {
		expect(COLLECTION_FORMAT).toBe(7);
	});
});

describe('list-wide watched state (#342)', () => {
	const T1 = '2026-08-01T00:00:00.000Z';
	const T2 = '2026-08-02T00:00:00.000Z';
	const T3 = '2026-08-03T00:00:00.000Z';

	describe('mergeSharedWatch', () => {
		it('the newer stamp wins whole, in either direction', () => {
			const watched = { watched: true, at: T1 };
			const unwatched = { watched: false, at: T2 };
			expect(mergeSharedWatch(watched, unwatched)).toEqual(unwatched);
			expect(mergeSharedWatch(unwatched, watched)).toEqual(unwatched);
			// ...and a watch newer than an unwatch wins too: unwatching isn't special.
			expect(mergeSharedWatch({ watched: false, at: T1 }, { watched: true, at: T2 })).toEqual({
				watched: true,
				at: T2
			});
		});

		it('on a tie, unwatched wins whichever side is local, so every client agrees', () => {
			const watched = { watched: true, at: T1 };
			const unwatched = { watched: false, at: T1 };
			expect(mergeSharedWatch(watched, unwatched)).toEqual(unwatched);
			expect(mergeSharedWatch(unwatched, watched)).toEqual(unwatched);
		});

		it('takes whichever side has one, and nothing from nothing', () => {
			const w = { watched: true, at: T1 };
			expect(mergeSharedWatch(undefined, w)).toEqual(w);
			expect(mergeSharedWatch(w, undefined)).toEqual(w);
			expect(mergeSharedWatch(undefined, undefined)).toBeUndefined();
		});
	});

	describe('mergeSharedSeasons', () => {
		it('the newer stamp wins whole, so a cleared list beats a stale one', () => {
			const stale = { seasons: [1, 2], at: T1 };
			const cleared = { seasons: [], at: T2 };
			expect(mergeSharedSeasons(stale, cleared)).toEqual(cleared);
			expect(mergeSharedSeasons(cleared, stale)).toEqual(cleared);
		});

		it('on a tie the shorter list wins, then the lower one, whichever side is local', () => {
			const a = { seasons: [1], at: T1 };
			const b = { seasons: [1, 2], at: T1 };
			expect(mergeSharedSeasons(a, b)).toEqual(a);
			expect(mergeSharedSeasons(b, a)).toEqual(a);
			const c = { seasons: [2], at: T1 };
			expect(mergeSharedSeasons(a, c)).toEqual(a);
			expect(mergeSharedSeasons(c, a)).toEqual(a);
		});
	});

	describe('mergeCollectionItem', () => {
		it('merges the two fields independently of the row’s own winner', () => {
			const local = item({
				updated_at: T1,
				shared_watch: { watched: true, at: T3 },
				shared_seasons: { seasons: [1], at: T1 }
			});
			const remote = item({
				updated_at: T2, // remote wins the row...
				title: 'Renamed',
				shared_watch: { watched: false, at: T1 },
				shared_seasons: { seasons: [1, 2], at: T2 }
			});
			const merged = mergeCollectionItem(local, remote);
			expect(merged.title).toBe('Renamed');
			expect(merged.shared_watch).toEqual({ watched: true, at: T3 }); // ...but local's state is newer
			expect(merged.shared_seasons).toEqual({ seasons: [1, 2], at: T2 });
		});

		it('keeps the old per-member maps next to the new fields', () => {
			const merged = mergeCollectionItem(
				item({ watch: { [ALICE]: T1 }, shared_watch: { watched: true, at: T2 } }),
				item({ watch: { [BOB]: T1 } })
			);
			expect(merged.watch).toEqual({ [ALICE]: T1, [BOB]: T1 });
			expect(merged.shared_watch).toEqual({ watched: true, at: T2 });
		});

		it('leaves the fields absent when neither side has them', () => {
			const merged = mergeCollectionItem(item(), item());
			expect('shared_watch' in merged).toBe(false);
			expect('shared_seasons' in merged).toBe(false);
		});
	});

	describe('effectiveSharedWatch / isSharedWatched', () => {
		it('is the shared_watch itself once there is one, and the old marks no longer count', () => {
			const i = item({ watch: { [ALICE]: T3 }, shared_watch: { watched: false, at: T1 } });
			expect(effectiveSharedWatch(i)).toEqual({ watched: false, at: T1 });
			expect(isSharedWatched(i)).toBe(false);
		});

		it('derives watched from the old marks when any member has one, stamped with the newest', () => {
			const i = item({ watch: { [ALICE]: T1, [BOB]: T3 } });
			expect(effectiveSharedWatch(i)).toEqual({ watched: true, at: T3 });
			expect(isSharedWatched(i)).toBe(true);
		});

		it('is unwatched, with no state, when there is nothing at all', () => {
			expect(effectiveSharedWatch(item())).toBeUndefined();
			expect(effectiveSharedWatch(item({ watch: {} }))).toBeUndefined();
			expect(isSharedWatched(item())).toBe(false);
		});
	});

	describe('effectiveSharedSeasons / sharedSeasonList', () => {
		it('is the shared_seasons itself once there is one', () => {
			const i = item({
				season_watch: { [ALICE]: { seasons: [9], at: T3 } },
				shared_seasons: { seasons: [1, 2], at: T1 }
			});
			expect(effectiveSharedSeasons(i)).toEqual({ seasons: [1, 2], at: T1, legacy: false });
			expect(sharedSeasonList(i)).toEqual([1, 2]);
		});

		it('derives the union of every member’s seasons from the old entries, flagged as derived', () => {
			const i = item({
				season_watch: {
					[ALICE]: { seasons: [2, 1], at: T1 },
					[BOB]: { seasons: [3, 1], at: T2 }
				}
			});
			expect(effectiveSharedSeasons(i)).toEqual({ seasons: [1, 2, 3], at: T2, legacy: true });
		});

		it('is empty when there is nothing', () => {
			expect(effectiveSharedSeasons(item())).toBeUndefined();
			expect(sharedSeasonList(item())).toEqual([]);
		});
	});

	describe('stampAfter', () => {
		it('is now when now is later, or when there is nothing to be after', () => {
			expect(stampAfter(undefined, T2)).toBe(T2);
			expect(stampAfter(T1, T2)).toBe(T2);
		});

		it('is one millisecond past a stamp that is not earlier than now', () => {
			expect(stampAfter(T2, T2)).toBe('2026-08-02T00:00:00.001Z');
			expect(stampAfter(T3, T1)).toBe('2026-08-03T00:00:00.001Z');
		});
	});
});

// ── The activity log (#344) ───────────────────────────────────────────────────

describe('activity log (#344)', () => {
	const AT = '2026-12-03T10:00:00.000Z';
	const seen = (e: ActivityEntry[]) => e.map((x) => `${x.kind}:${x.key}:${x.actor}`);

	describe('diffItemsToActivity', () => {
		it('marks every entry of an undo with the entry it reverses (#345)', () => {
			const before = item({
				tmdb_id: 7,
				shared_watch: { watched: false, at: '2026-08-01T00:00:00.000Z' }
			});
			const after = {
				...before,
				shared_watch: { watched: true, at: '2026-08-02T00:00:00.000Z' }
			};
			const [plain] = diffItemsToActivity([before], [after], ALICE, AT);
			const [undo] = diffItemsToActivity([before], [after], ALICE, AT, 'e1');
			expect(plain.undoes).toBeUndefined();
			expect(undo.undoes).toBe('e1');
			// An undo is a different entry from the change it matches, even at the same instant.
			expect(undo.id).not.toBe(plain.id);
			// And an undone removal comes out as an add that says what it undid.
			expect(diffItemsToActivity([], [item({ tmdb_id: 7 })], ALICE, AT, 'e2')[0]).toMatchObject({
				kind: 'added',
				undoes: 'e2'
			});
			expect(diffItemsToActivity([item({ tmdb_id: 7 })], [], ALICE, AT, 'e3')[0]).toMatchObject({
				kind: 'removed',
				undoes: 'e3'
			});
		});

		it('records a title that was added, with its name', () => {
			const out = diffItemsToActivity([], [item({ tmdb_id: 7 })], ALICE, AT);
			expect(out).toHaveLength(1);
			expect(out[0]).toMatchObject({
				kind: 'added',
				actor: ALICE,
				key: 'movie:7',
				title: 'The Princess Bride',
				at: AT
			});
		});

		it('records a removed title with the state it was in, since the title itself is gone', () => {
			const before = item({
				tmdb_id: 7,
				media_type: 'tv',
				shared_watch: { watched: true, at: '2026-08-01T00:00:00.000Z' },
				shared_seasons: { seasons: [1, 2], at: '2026-08-01T00:00:00.000Z' }
			});
			const out = diffItemsToActivity([before], [], BOB, AT);
			expect(out).toHaveLength(1);
			expect(out[0]).toMatchObject({
				kind: 'removed',
				actor: BOB,
				key: 'tv:7',
				from: { watched: true, seasons: [1, 2] }
			});
		});

		it('records the list-wide watched state changing, in either direction, with both sides', () => {
			const plain = item();
			const watched = item({ shared_watch: { watched: true, at: '2026-12-01T00:00:00.000Z' } });
			expect(diffItemsToActivity([plain], [watched], ALICE, AT)[0]).toMatchObject({
				kind: 'watched',
				from: { watched: false },
				to: { watched: true }
			});
			expect(diffItemsToActivity([watched], [plain], ALICE, AT)[0]).toMatchObject({
				kind: 'watched',
				from: { watched: true },
				to: { watched: false }
			});
		});

		it('records seasons changing, and not a re-stamp of the same seasons', () => {
			const base = item({
				media_type: 'tv',
				shared_seasons: { seasons: [1], at: '2026-08-01T00:00:00.000Z' }
			});
			const more = item({
				media_type: 'tv',
				shared_seasons: { seasons: [1, 2], at: '2026-12-01T00:00:00.000Z' }
			});
			const restamped = item({
				media_type: 'tv',
				shared_seasons: { seasons: [1], at: '2026-12-01T00:00:00.000Z' }
			});
			expect(diffItemsToActivity([base], [more], ALICE, AT)[0]).toMatchObject({
				kind: 'seasons',
				from: { seasons: [1] },
				to: { seasons: [1, 2] }
			});
			expect(diffItemsToActivity([base], [restamped], ALICE, AT)).toEqual([]);
		});

		it('says nothing about what is not activity: notes, "on my server" marks, a change that changed nothing', () => {
			const before = item();
			expect(
				diffItemsToActivity(
					[before],
					[{ ...before, notes: 'good', in_library: { [ALICE]: AT } }],
					ALICE,
					AT
				)
			).toEqual([]);
			expect(diffItemsToActivity([before], [before], ALICE, AT)).toEqual([]);
		});

		it('records one entry per title for a bulk change, with no actor when none is known', () => {
			const a = item({ tmdb_id: 1 });
			const b = item({ tmdb_id: 2 });
			const watch = { shared_watch: { watched: true, at: '2026-12-01T00:00:00.000Z' } };
			const out = diffItemsToActivity(
				[a, b],
				[
					{ ...a, ...watch },
					{ ...b, ...watch }
				],
				undefined,
				AT
			);
			expect(seen(out)).toEqual(['watched:movie:1:undefined', 'watched:movie:2:undefined']);
			expect(new Set(out.map((e) => e.id)).size).toBe(2);
		});

		it('does not count a soft-deleted title as present', () => {
			const gone = item({ deleted_at: '2026-12-01T00:00:00.000Z' });
			expect(diffItemsToActivity([gone], [], ALICE, AT)).toEqual([]);
			expect(diffItemsToActivity([], [gone], ALICE, AT)).toEqual([]);
		});
	});

	/** A server that holds one encrypted blob, and says what was last written to it. */
	function blobServer(
		dek: CryptoKey,
		start: { items?: CollectionItem[]; activity?: unknown } = {},
		opts: { conflicts?: number; onConflict?: () => void } = {}
	) {
		const state = {
			version: 1,
			payload: { items: start.items ?? [], ballots: {}, activity: start.activity } as Record<
				string,
				unknown
			>,
			puts: 0,
			conflictsLeft: opts.conflicts ?? 0,
			lastFormat: null as string | null
		};
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: string, init?: RequestInit) => {
				if (init?.method === 'PUT') {
					state.puts++;
					if (state.conflictsLeft > 0) {
						state.conflictsLeft--;
						state.version++;
						opts.onConflict?.();
						return new Response(JSON.stringify({ error: 'Version conflict' }), { status: 409 });
					}
					state.lastFormat = new Headers(init.headers).get('X-Collection-Format');
					const { decryptBytesWithDek } = await import('./crypto');
					const { gunzip } = await import('./gzip');
					const plain = await decryptBytesWithDek(
						await new Response(init.body as BodyInit).arrayBuffer(),
						dek
					);
					state.payload = JSON.parse(new TextDecoder().decode(await gunzip(plain)));
					state.version++;
					return Response.json({ version: state.version });
				}
				const { encryptBytesWithDek } = await import('./crypto');
				const compressed = await gzip(new TextEncoder().encode(JSON.stringify(state.payload)));
				return new Response(await encryptBytesWithDek(compressed, dek), {
					headers: { 'X-Sync-Version': String(state.version), 'X-Collection-Dek-Version': '1' }
				});
			})
		);
		return state;
	}

	const written = (state: ReturnType<typeof blobServer>) =>
		(state.payload.activity ?? []) as ActivityEntry[];

	it('adds what a write did to the list’s log, in the same push, under the current format', async () => {
		const dek = await importDek(await generateShareKey(), false);
		const server = blobServer(dek);

		await syncCollectionItems(
			COLL,
			dek,
			[],
			(merged) => [...merged, item({ tmdb_id: 5, title: 'Severance', media_type: 'tv' })],
			undefined,
			{ actor: ALICE, at: AT }
		);

		expect(server.puts).toBe(1);
		expect(server.lastFormat).toBe(String(COLLECTION_FORMAT));
		expect(seen(written(server))).toEqual([`added:tv:5:${ALICE}`]);
		expect(written(server)[0].title).toBe('Severance');
	});

	it('records nothing when the caller doesn’t ask, but still carries the log it found', async () => {
		const dek = await importDek(await generateShareKey(), false);
		const existing: ActivityEntry = {
			id: 'x-1',
			at: new Date().toISOString(),
			kind: 'added',
			key: 'movie:1'
		};
		const server = blobServer(dek, { activity: [existing] });

		await syncCollectionItems(COLL, dek, [], (merged) => [...merged, item({ tmdb_id: 9 })]);

		expect(written(server)).toEqual([existing]);
	});

	it('writes no activity key at all while there is nothing to record', async () => {
		const dek = await importDek(await generateShareKey(), false);
		const server = blobServer(dek);
		await syncCollectionItems(COLL, dek, [], (merged) => merged);
		expect(server.payload).not.toHaveProperty('activity');
	});

	it('keeps other members’ entries and adds its own, with no duplicates', async () => {
		const dek = await importDek(await generateShareKey(), false);
		const theirs: ActivityEntry = {
			id: 'theirs-1',
			at: new Date(Date.now() - 3600_000).toISOString(),
			kind: 'added',
			actor: BOB,
			key: 'movie:1',
			title: 'Theirs'
		};
		const server = blobServer(dek, { items: [item({ tmdb_id: 1 })], activity: [theirs] });

		await syncCollectionItems(
			COLL,
			dek,
			[],
			(merged) => [...merged, item({ tmdb_id: 2 })],
			undefined,
			{
				actor: ALICE
			}
		);

		expect(written(server).map((e) => e.id)).toContain('theirs-1');
		expect(seen(written(server)).sort()).toEqual(
			[`added:movie:1:${BOB}`, `added:movie:2:${ALICE}`].sort()
		);
	});

	// The case the retry loop makes subtle: after a conflict the base it carries
	// forward already holds the change, so a diff on the retry sees nothing. The
	// entry has to come from the attempt that first made the change.
	it('after a version conflict, the entry is still written, exactly once', async () => {
		const dek = await importDek(await generateShareKey(), false);
		const server = blobServer(dek, {}, { conflicts: 1 });

		await syncCollectionItems(
			COLL,
			dek,
			[],
			(merged) =>
				merged.some((i) => i.tmdb_id === 3) ? merged : [...merged, item({ tmdb_id: 3 })],
			undefined,
			{ actor: ALICE, at: AT }
		);

		expect(server.puts).toBe(2);
		expect(seen(written(server))).toEqual([`added:movie:3:${ALICE}`]);
	});

	it('after a conflict caused by another member’s write, both people’s entries are kept', async () => {
		const dek = await importDek(await generateShareKey(), false);
		const bobs: ActivityEntry = {
			id: 'bob-1',
			at: new Date().toISOString(),
			kind: 'added',
			actor: BOB,
			key: 'movie:99',
			title: 'Bob’s'
		};
		const server: ReturnType<typeof blobServer> = blobServer(
			dek,
			{},
			{
				conflicts: 1,
				onConflict: () => {
					server.payload = { items: [item({ tmdb_id: 99 })], ballots: {}, activity: [bobs] };
				}
			}
		);

		await syncCollectionItems(
			COLL,
			dek,
			[],
			(merged) =>
				merged.some((x) => x.tmdb_id === 4) ? merged : [...merged, item({ tmdb_id: 4 })],
			undefined,
			{
				actor: ALICE
			}
		);

		expect(seen(written(server)).sort()).toEqual(
			[`added:movie:4:${ALICE}`, `added:movie:99:${BOB}`].sort()
		);
		expect((server.payload.items as CollectionItem[]).map((i) => i.tmdb_id).sort()).toEqual([
			4, 99
		]);
	}, 15000);

	it('trims on write: the oldest entries go when a log is over its cap, and aged ones go too', async () => {
		const dek = await importDek(await generateShareKey(), false);
		const now = Date.now();
		const full: ActivityEntry[] = Array.from({ length: ACTIVITY_MAX_ENTRIES }, (_, i) => ({
			id: `n${i}`,
			at: new Date(now - (i + 1) * 60_000).toISOString(),
			kind: 'added',
			key: 'movie:1'
		}));
		const ancient: ActivityEntry = {
			id: 'ancient',
			at: new Date(now - 100 * 24 * 3600_000).toISOString(),
			kind: 'added',
			key: 'movie:1'
		};
		const server = blobServer(dek, { activity: [...full, ancient] });

		await syncCollectionItems(
			COLL,
			dek,
			[],
			(merged) => [...merged, item({ tmdb_id: 8 })],
			undefined,
			{
				actor: ALICE
			}
		);

		const log = written(server);
		expect(log).toHaveLength(ACTIVITY_MAX_ENTRIES);
		expect(log[0].key).toBe('movie:8');
		expect(log.some((e) => e.id === 'ancient')).toBe(false);
		expect(log.some((e) => e.id === `n${ACTIVITY_MAX_ENTRIES - 1}`)).toBe(false);
	});

	it('a ballot write carries the log through untouched', async () => {
		const dek = await importDek(await generateShareKey(), false);
		const existing: ActivityEntry = {
			id: 'keep-1',
			at: new Date().toISOString(),
			kind: 'watched',
			key: 'movie:1',
			to: { watched: true }
		};
		const server = blobServer(dek, { activity: [existing] });

		await syncCollectionBallots(COLL, dek, {}, (b) => ({ ...b, [ALICE]: ballot(['movie:1'], AT) }));

		expect(written(server)).toEqual([existing]);
	});

	it('reads the log from a pull, through the parser: bad entries dropped, none trusted', async () => {
		const dek = await importDek(await generateShareKey(), false);
		blobServer(dek, {
			activity: [
				{ id: 'ok-1', at: new Date().toISOString(), kind: 'added', title: 'Fine', evil: 'x' },
				{ id: 'bad kind', at: new Date().toISOString(), kind: 'nope' },
				'garbage',
				null
			]
		});

		const { activity } = await fetchCollectionState(COLL, dek);

		expect(activity.map((e) => e.id)).toEqual(['ok-1']);
		expect(activity[0]).not.toHaveProperty('evil');
	});

	it('reads a blob written before there was a log as an empty one', async () => {
		const dek = await importDek(await generateShareKey(), false);
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => pulledResponse([item()], dek, 3))
		);
		expect((await fetchCollectionState(COLL, dek)).activity).toEqual([]);
	});
});

describe('list-wide place inside a season (#134)', () => {
	const T1 = '2026-08-01T00:00:00.000Z';
	const T2 = '2026-08-02T00:00:00.000Z';

	describe('mergeSharedEpisode', () => {
		it('the newer stamp wins whole, in either direction', () => {
			const older = { season: 1, episode: 7, at: T1 };
			const newer = { season: 2, episode: 2, at: T2 };
			expect(mergeSharedEpisode(older, newer)).toEqual(newer);
			expect(mergeSharedEpisode(newer, older)).toEqual(newer);
		});

		it('"no place" is a value too: a newer one beats a stale place, so stepping back sticks', () => {
			const place = { season: 1, episode: 7, at: T1 };
			const cleared = { at: T2 };
			expect(mergeSharedEpisode(place, cleared)).toEqual(cleared);
			expect(mergeSharedEpisode(cleared, place)).toEqual(cleared);
		});

		it('on a tie, no place wins, then the earlier place, whichever side is local', () => {
			const cleared = { at: T1 };
			const s1e3 = { season: 1, episode: 3, at: T1 };
			const s1e5 = { season: 1, episode: 5, at: T1 };
			const s2e1 = { season: 2, episode: 1, at: T1 };
			expect(mergeSharedEpisode(s1e3, cleared)).toEqual(cleared);
			expect(mergeSharedEpisode(cleared, s1e3)).toEqual(cleared);
			expect(mergeSharedEpisode(s1e5, s1e3)).toEqual(s1e3);
			expect(mergeSharedEpisode(s1e3, s1e5)).toEqual(s1e3);
			expect(mergeSharedEpisode(s2e1, s1e5)).toEqual(s1e5);
			expect(mergeSharedEpisode(s1e5, s2e1)).toEqual(s1e5);
		});

		it('takes whichever side has one, and nothing from nothing', () => {
			const e = { season: 1, episode: 2, at: T1 };
			expect(mergeSharedEpisode(undefined, e)).toEqual(e);
			expect(mergeSharedEpisode(e, undefined)).toEqual(e);
			expect(mergeSharedEpisode(undefined, undefined)).toBeUndefined();
		});
	});

	describe('mergeCollectionItem', () => {
		it('merges it on its own stamp, whichever side has the newer row', () => {
			const stepped = item({
				media_type: 'tv',
				updated_at: T1,
				shared_episode: { season: 1, episode: 6, at: T2 }
			});
			// The other member edited the note afterwards: a newer row, an older place.
			const edited = item({
				media_type: 'tv',
				updated_at: T2,
				title: 'Renamed',
				shared_episode: { season: 1, episode: 2, at: T1 }
			});
			const merged = mergeCollectionItem(stepped, edited);
			expect(merged.title).toBe('Renamed');
			expect(merged.shared_episode).toEqual({ season: 1, episode: 6, at: T2 });
			expect(mergeCollectionItem(edited, stepped).shared_episode).toEqual(merged.shared_episode);
		});

		it('keeps it when only one side has it, and leaves it off when neither does', () => {
			const withPlace = item({ shared_episode: { season: 1, episode: 2, at: T1 } });
			expect(mergeCollectionItem(withPlace, item()).shared_episode).toEqual(
				withPlace.shared_episode
			);
			expect('shared_episode' in mergeCollectionItem(item(), item())).toBe(false);
		});
	});

	describe('readers', () => {
		it('sharedEpisodePosition is the place, or null for none or for no entry', () => {
			expect(sharedEpisodePosition({ shared_episode: { season: 2, episode: 4, at: T1 } })).toEqual({
				season: 2,
				episode: 4
			});
			expect(sharedEpisodePosition({ shared_episode: { at: T1 } })).toBeNull();
			expect(sharedEpisodePosition({})).toBeNull();
		});

		it('sharedEpisodeView reads as the queue row’s pair, null for none', () => {
			expect(sharedEpisodeView({ shared_episode: { season: 2, episode: 4, at: T1 } })).toEqual({
				current_season: 2,
				current_episode: 4
			});
			expect(sharedEpisodeView({})).toEqual({ current_season: null, current_episode: null });
		});

		it('queueEpisodeFromShared gives a new queue row the place with the list’s stamp', () => {
			expect(queueEpisodeFromShared({ shared_episode: { season: 2, episode: 4, at: T1 } })).toEqual(
				{ current_season: 2, current_episode: 4, current_episode_at: T1 }
			);
			expect(queueEpisodeFromShared({ shared_episode: { at: T1 } })).toEqual({});
			expect(queueEpisodeFromShared({})).toEqual({});
		});
	});

	describe('clearTickedEpisode', () => {
		it('clears the place of a season that is ticked, stamped after the place it clears', () => {
			const item = { shared_episode: { season: 2, episode: 4, at: T2 } };
			// Even with an older stamp than the place: it must not lose to it.
			const patch = clearTickedEpisode(item, [1, 2], T1);
			expect(patch.shared_episode!.season).toBeUndefined();
			expect(patch.shared_episode!.at > T2).toBe(true);
		});

		it('writes nothing for another season, or when there is no place', () => {
			expect(
				clearTickedEpisode({ shared_episode: { season: 2, episode: 4, at: T1 } }, [1], T2)
			).toEqual({});
			expect(clearTickedEpisode({ shared_episode: { at: T1 } }, [1, 2], T2)).toEqual({});
			expect(clearTickedEpisode({}, [1, 2], T2)).toEqual({});
		});
	});
});

describe('removal requests (#376)', () => {
	const T1 = '2026-08-01T00:00:00.000Z';
	const T2 = '2026-08-02T00:00:00.000Z';
	const asked = (at: string) => ({ state: 'asked' as const, at });
	const kept = (at: string) => ({ state: 'kept' as const, at });
	const withdrawn = (at: string) => ({ state: 'withdrawn' as const, at });

	describe('mergeRemovalRequests', () => {
		it('the newer entry wins whole, in either direction', () => {
			expect(mergeRemovalRequests({ [ALICE]: asked(T1) }, { [ALICE]: kept(T2) })).toEqual({
				[ALICE]: kept(T2)
			});
			expect(mergeRemovalRequests({ [ALICE]: kept(T2) }, { [ALICE]: asked(T1) })).toEqual({
				[ALICE]: kept(T2)
			});
		});

		it('a withdrawn request beats an older copy still saying asked, which is why it is stored', () => {
			expect(mergeRemovalRequests({ [ALICE]: asked(T1) }, { [ALICE]: withdrawn(T2) })).toEqual({
				[ALICE]: withdrawn(T2)
			});
			expect(mergeRemovalRequests({ [ALICE]: withdrawn(T2) }, { [ALICE]: asked(T1) })).toEqual({
				[ALICE]: withdrawn(T2)
			});
		});

		it('keeps every account’s entry: two members asking at once both survive', () => {
			expect(mergeRemovalRequests({ [ALICE]: asked(T1) }, { [BOB]: asked(T2) })).toEqual({
				[ALICE]: asked(T1),
				[BOB]: asked(T2)
			});
		});

		it('settles a tie the same way on both sides: the state that hides least', () => {
			for (const [a, b, winner] of [
				[asked(T1), kept(T1), asked(T1)],
				[withdrawn(T1), asked(T1), withdrawn(T1)],
				[withdrawn(T1), kept(T1), withdrawn(T1)]
			] as const) {
				expect(mergeRemovalRequests({ [ALICE]: a }, { [ALICE]: b })).toEqual({ [ALICE]: winner });
				expect(mergeRemovalRequests({ [ALICE]: b }, { [ALICE]: a })).toEqual({ [ALICE]: winner });
			}
			expect(removalRequestWins(asked(T1), asked(T1))).toBe(false);
		});

		it('takes whichever side has any, and nothing from nothing', () => {
			expect(mergeRemovalRequests(undefined, { [ALICE]: asked(T1) })).toEqual({
				[ALICE]: asked(T1)
			});
			expect(mergeRemovalRequests({ [ALICE]: asked(T1) }, undefined)).toEqual({
				[ALICE]: asked(T1)
			});
			expect(mergeRemovalRequests(undefined, undefined)).toBeUndefined();
		});
	});

	describe('mergeCollectionItem', () => {
		it('merges requests on their own stamps, whichever side has the newer row', () => {
			const edited = item({ title: 'Renamed', updated_at: T2 });
			const asking = item({ removal_requests: { [ALICE]: asked(T1) } });
			const merged = mergeCollectionItem(edited, asking);
			expect(merged.title).toBe('Renamed');
			expect(merged.removal_requests).toEqual({ [ALICE]: asked(T1) });
			expect(mergeCollectionItem(asking, edited).removal_requests).toEqual(merged.removal_requests);
		});

		it('an owner’s Keep and the member’s own hide survive each other', () => {
			// Alice asked; the owner kept it on one device while Alice's other device
			// (with an older copy) pushed: the answer is what everyone ends up with.
			const answered = item({ removal_requests: { [ALICE]: kept(T2) } });
			const stale = item({ removal_requests: { [ALICE]: asked(T1) } });
			expect(mergeCollectionItem(answered, stale).removal_requests).toEqual({
				[ALICE]: kept(T2)
			});
			expect(mergeCollectionItem(stale, answered).removal_requests).toEqual({
				[ALICE]: kept(T2)
			});
		});

		it('adds nothing to an item that has none', () => {
			expect('removal_requests' in mergeCollectionItem(item(), item())).toBe(false);
		});
	});
});
