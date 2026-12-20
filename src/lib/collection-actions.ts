// Client actions for collaborative Collections (#189), following the
// established `*ActionDeps` pattern (see queue-actions.ts / sync-account-
// actions.ts): plain async functions, injected setBusy/setError callbacks,
// no runes — the calling component owns all reactive state.
import {
	generateShareKey,
	wrapKeyForMember,
	unwrapKeyForMember,
	encryptBytesWithDek,
	decryptBytesWithDek,
	importDek
} from './crypto';
import { b64urlEncode } from './base64url';
import {
	getSyncDek,
	getUserPrivateKey,
	addItem,
	addQueueTag,
	getItemByTmdbId,
	reviveItem,
	setWatched,
	setInLibrary,
	setNote,
	nowIso
} from './db';
import { isConstraintError } from './http';
import { getOrAssignColor, getQueueColors, setQueueColor, sharedListColor } from './queue-colors';
import { ensureKeypair } from './keypair';
import { throwIfNotOk } from './http';
import { apiFetch } from './api-fetch';
import {
	syncCollectionItems,
	syncCollectionBallots,
	fetchCollectionState,
	MAX_BALLOT_SIZE,
	effectiveSharedSeasons,
	effectiveSharedWatch,
	isSharedWatched,
	sharedSeasonList,
	sharedEpisodePosition,
	queueEpisodeFromShared,
	clearTickedEpisode,
	stampAfter,
	type CollectionItem,
	type BallotEntry
} from './collection-sync';
import {
	itemKey,
	hasActiveTag,
	soloTagMap,
	type RemovalRequestState,
	type WatchlistItem
} from './types';
import { canMoveRequest, withRequestState } from './removal-requests';
import { notifyList } from './push';
import type { WatchedChange } from './caught-up';
import { getSyncStatus, restoreSyncState, setAccountId } from './sync';
import { recordActivity } from './activity-log';
import type { ActivityEntry } from './activity';

export interface CollectionActionDeps {
	setBusy: (busy: boolean) => void;
	setError: (error: string) => void;
}

export interface SharedCollection {
	id: string;
	name: string;
	/** Manually-picked override, synced across every member/device (#237).
	 *  Null means no override — see queue-colors.ts's sharedListColor for the
	 *  deterministic-hash fallback used in that case. */
	color: string | null;
	ownerUserId: string;
	role: 'owner' | 'member';
	wrappedKey: string;
	dekVersion: number;
	memberDekVersion: number;
	/** Set once the owner has deleted the list; see listCollections. */
	deletedAt?: string | null;
}

export interface CollectionMember {
	userId: string;
	email: string;
	role: 'owner' | 'member';
	dekVersion: number;
	publicKey: string | null;
	joinedAt: string;
}

async function requirePersonalDek(): Promise<CryptoKey> {
	const dek = await getSyncDek();
	if (!dek) throw new Error('Turn on sync before using shared collections.');
	return dek;
}

/**
 * Who is acting, for a shared list's activity log (#344): this account's id,
 * which is known after the first look-up and kept. If it can't be told (signed
 * out partway, a roster that won't load) the entry is written without one rather
 * than the action being held up by its own log.
 */
export async function actorIn(collection: SharedCollection): Promise<string | undefined> {
	try {
		return (await getMyAccountId([collection])) ?? undefined;
	} catch {
		return undefined;
	}
}

/**
 * Unwraps a collection's DEK using this account's private key. Every wrapped
 * key — whether minted at creation, at invite redemption, or by a rotation —
 * is RSA-wrapped under the holder's public key, so one path covers all three.
 */
export async function openCollectionKey(wrappedKey: string): Promise<string> {
	const priv = await getUserPrivateKey();
	if (!priv) throw new Error('This device is missing your account key. Sign in again.');
	return unwrapKeyForMember(wrappedKey, priv);
}

/**
 * This account's own user id — what per-member marks on shared items are keyed
 * by. Looked up from the lists it already holds: the owner's id on any list it
 * owns, otherwise its own row in a member roster. Resolved once and kept on the
 * sync status (#337), so a later action doesn't pay a roster fetch per list.
 * Null when signed out, or when it can't be told from the lists given.
 */
export async function getMyAccountId(
	collections: SharedCollection[],
	emailHint?: string
): Promise<string | null> {
	const known = getSyncStatus().accountId;
	if (known) return known;

	let id = collections.find((c) => c.role === 'owner')?.ownerUserId;
	if (!id) {
		let email = emailHint ?? getSyncStatus().email;
		if (!email) {
			await restoreSyncState();
			email = getSyncStatus().email;
		}
		if (!email) return null;
		const quiet: CollectionActionDeps = { setBusy: () => {}, setError: () => {} };
		for (const collection of collections) {
			id = (await listMembers(collection.id, quiet)).find((m) => m.email === email)?.userId;
			if (id) break;
		}
	}
	if (!id) return null;
	// Only remember it when it's provably this device's signed-in account, not
	// an email a caller supplied for someone else's lookup.
	const signedIn = getSyncStatus().email;
	if (signedIn && (emailHint === undefined || emailHint === signedIn)) setAccountId(id);
	return id;
}

export async function listCollections(deps: CollectionActionDeps): Promise<SharedCollection[]> {
	deps.setBusy(true);
	deps.setError('');
	try {
		const res = await apiFetch('/api/collections');
		await throwIfNotOk(res);
		const all = ((await res.json()) as { collections: SharedCollection[] }).collections;
		// Lists the owner deleted: keep their titles as a plain personal list,
		// then leave. Done here so every surface that lists shared lists
		// handles it, and returns only the live ones.
		const deleted = all.filter((c) => c.deletedAt);
		if (deleted.length > 0) await keepDeletedListsAsPersonal(deleted);
		return all.filter((c) => !c.deletedAt);
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not load shared collections.');
		return [];
	} finally {
		deps.setBusy(false);
	}
}

/**
 * Creates a shared collection. The DEK is generated here and wrapped under
 * this account's own public key — the same format every other member's copy
 * uses, so nothing about the creator's copy is special.
 */
export async function createCollection(
	name: string,
	deps: CollectionActionDeps
): Promise<SharedCollection | null> {
	deps.setBusy(true);
	deps.setError('');
	try {
		const personalDek = await requirePersonalDek();
		const publicKey = await ensureKeypair(personalDek);

		const dek = await generateShareKey();
		const wrappedKey = await wrapKeyForMember(dek, publicKey);

		const res = await apiFetch('/api/collections', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ name, wrappedKey })
		});
		await throwIfNotOk(res);
		return (await res.json()) as SharedCollection;
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not create the collection.');
		return null;
	} finally {
		deps.setBusy(false);
	}
}

/**
 * Mints an invite link. The Collection DEK travels in the URL *fragment*, so
 * it never reaches the server — same construction as share links (#96). The
 * token identifies the invite; the fragment carries the key that makes it
 * useful, and the two are only ever combined in a recipient's browser.
 */
export async function createInvite(
	collection: SharedCollection,
	origin: string,
	deps: CollectionActionDeps
): Promise<string | null> {
	deps.setBusy(true);
	deps.setError('');
	try {
		const dek = await openCollectionKey(collection.wrappedKey);

		const res = await apiFetch(`/api/collections/${collection.id}/invites`, { method: 'POST' });
		await throwIfNotOk(res);
		const { token } = (await res.json()) as { token: string };

		return `${origin}/lists/join/${token}#${dek}`;
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not create an invite link.');
		return null;
	} finally {
		deps.setBusy(false);
	}
}

export interface OutstandingInvite {
	id: string;
	createdAt: string;
	expiresAt: string;
}

/** Lists this collection's outstanding (unclaimed, unrevoked, unexpired)
 *  invites, so the owner can see — and revoke — a link before it's used. */
export async function listInvites(
	collectionId: string,
	deps: CollectionActionDeps
): Promise<OutstandingInvite[]> {
	deps.setBusy(true);
	deps.setError('');
	try {
		const res = await apiFetch(`/api/collections/${collectionId}/invites`);
		await throwIfNotOk(res);
		return ((await res.json()) as { invites: OutstandingInvite[] }).invites;
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not load invites.');
		return [];
	} finally {
		deps.setBusy(false);
	}
}

export async function revokeInvite(
	collectionId: string,
	inviteId: string,
	deps: CollectionActionDeps
): Promise<boolean> {
	deps.setBusy(true);
	deps.setError('');
	try {
		const res = await apiFetch(
			`/api/collections/${collectionId}/invites?id=${encodeURIComponent(inviteId)}`,
			{ method: 'DELETE' }
		);
		await throwIfNotOk(res);
		return true;
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not revoke the invite.');
		return false;
	} finally {
		deps.setBusy(false);
	}
}

/**
 * Redeems an invite. `dek` comes from the link's fragment — the caller reads
 * it from `location.hash`, so it is never sent anywhere; only this account's
 * own wrapped copy is.
 */
export async function joinCollection(
	token: string,
	dek: string,
	deps: CollectionActionDeps
): Promise<{ collectionId: string; alreadyMember?: boolean } | null> {
	deps.setBusy(true);
	deps.setError('');
	try {
		const personalDek = await requirePersonalDek();
		const publicKey = await ensureKeypair(personalDek);
		const wrappedKey = await wrapKeyForMember(dek, publicKey);

		const res = await apiFetch(`/api/collections/invites/${encodeURIComponent(token)}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ wrappedKey })
		});
		await throwIfNotOk(res);
		return (await res.json()) as { collectionId: string; alreadyMember?: boolean };
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not join the collection.');
		return null;
	} finally {
		deps.setBusy(false);
	}
}

export async function listMembers(
	collectionId: string,
	deps: CollectionActionDeps
): Promise<CollectionMember[]> {
	deps.setBusy(true);
	deps.setError('');
	try {
		const res = await apiFetch(`/api/collections/${collectionId}/members`);
		await throwIfNotOk(res);
		return ((await res.json()) as { members: CollectionMember[] }).members;
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not load members.');
		return [];
	} finally {
		deps.setBusy(false);
	}
}

/**
 * Removes a member and rotates the Collection DEK.
 *
 * Deleting a member's row revokes nothing on its own — symmetric group keys
 * have no partial revocation, and a removed member may have kept the raw DEK.
 * So removal means a new key, the payload re-encrypted under it, and a fresh
 * wrapped key for everyone who remains.
 *
 * All of that is assembled here and posted as one request, which the server
 * applies in a single batch. That is what makes an interrupted rotation
 * harmless: nothing is written until everything is ready, so a closed tab
 * midway leaves the collection exactly as it was rather than re-encrypted
 * under a key some members have no copy of.
 */
export async function removeMemberAndRotate(
	collection: SharedCollection,
	removeUserId: string,
	deps: CollectionActionDeps
): Promise<boolean> {
	deps.setBusy(true);
	deps.setError('');
	try {
		const members = await listMembers(collection.id, {
			setBusy: () => {},
			setError: () => {}
		});
		const remaining = members.filter((m) => m.userId !== removeUserId);

		// Refuse rather than silently drop anyone: a member with no published
		// public key cannot be re-keyed, and rotating without them would lock
		// them out permanently with no way back.
		const unkeyed = remaining.filter((m) => !m.publicKey);
		if (unkeyed.length) {
			throw new Error(
				`${unkeyed.map((m) => m.email).join(', ')} hasn't signed in since sharing was added, so they can't be re-keyed yet. Ask them to open Queuest, then try again.`
			);
		}

		const oldDek = await openCollectionKey(collection.wrappedKey);
		const newDek = await generateShareKey();

		// Re-encrypt the payload under the new key. An empty collection has no
		// blob yet; a minimal ciphertext still needs writing so the stored
		// generation matches the members' new keys.
		const current = await apiFetch(`/api/collections/${collection.id}/blob`);
		await throwIfNotOk(current);
		const currentBytes = await current.arrayBuffer();

		const oldKey = await importDek(oldDek, false);
		const newKey = await importDek(newDek, false);
		const plaintext = currentBytes.byteLength
			? await decryptBytesWithDek(currentBytes, oldKey)
			: (new Uint8Array(0) as Uint8Array<ArrayBuffer>);
		const reencrypted = b64urlEncode(
			new Uint8Array(await encryptBytesWithDek(plaintext, newKey)) as Uint8Array<ArrayBuffer>
		);

		const wrappedKeys: Record<string, string> = {};
		for (const m of remaining) {
			wrappedKeys[m.userId] = await wrapKeyForMember(newDek, m.publicKey as string);
		}

		const res = await apiFetch(`/api/collections/${collection.id}/members`, {
			method: 'DELETE',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ userId: removeUserId, blob: reencrypted, wrappedKeys })
		});
		await throwIfNotOk(res);
		return true;
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not remove that member.');
		return false;
	} finally {
		deps.setBusy(false);
	}
}

/**
 * Promotes a personal collection (a `queue_tags` membership, see
 * queue-actions.ts) into a shared one. This is the *only* way a shared
 * collection comes into existence — there is deliberately no "create a
 * shared collection from scratch" path, because two independently-created
 * things both called "Collections" is exactly the confusion #145 flagged.
 *
 * Additive, not a move (#274): the items are seeded into the collection blob
 * and stay in the personal queue exactly as they were. Under one-row-per-
 * title, there's nothing membership-shaped left to remove — the personal tag
 * and the new shared collection are simply two independent things the title
 * now belongs to, the same way it can belong to any other personal list at
 * once. (Before #274, promotion tombstoned the local rows; that only made
 * sense while a row *was* a membership, which stopped being true once list
 * membership moved to a map on one row instead of one row per list.)
 *
 * Ordering still matters even though nothing is deleted afterward: the blob
 * is written *before* returning, so a failure partway through never reports
 * success for a collection that doesn't actually have its seed data yet.
 */
export async function promoteCollection(
	name: string,
	items: WatchlistItem[],
	deps: CollectionActionDeps
): Promise<SharedCollection | null> {
	deps.setBusy(true);
	deps.setError('');
	try {
		const tagged = items.filter((i) => hasActiveTag(i, name) && !i.deleted_at);

		const personalDek = await requirePersonalDek();
		const publicKey = await ensureKeypair(personalDek);

		const dekB64 = await generateShareKey();
		const wrappedKey = await wrapKeyForMember(dekB64, publicKey);

		const res = await apiFetch('/api/collections', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ name, wrappedKey })
		});
		await throwIfNotOk(res);
		const collection = (await res.json()) as SharedCollection;

		// The creator is the first member, so their account id is the owner id
		// the server just echoed back — no extra round trip to learn who we are.
		const me = collection.ownerUserId;
		const seeded = tagged.map((item) => toCollectionItem(item, me));

		const dek = await importDek(dekB64, false);
		await syncCollectionItems(collection.id, dek, [], () => seeded, collection.memberDekVersion);
		void recordActivity([{ kind: 'list-shared', list: collection.name }]);

		return collection;
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not share this collection.');
		return null;
	} finally {
		deps.setBusy(false);
	}
}

/**
 * Reshapes a personal queue item for a collection blob. Watched and season
 * progress become the list-wide state (#342): a title that's watched in the
 * queue starts the new list watched, stamped with when the queue's state last
 * changed, and likewise its seasons. The old per-member maps aren't written
 * any more. Authorship is recorded explicitly, since a shared item can no
 * longer be assumed to be the reader's own. The local `id` and `queue_tags`
 * are dropped — a collection item's identity is `tmdb_id`+`media_type`, and
 * its grouping is the collection itself, not whatever personal lists it also
 * happens to sit in — and so are the row's own state-change stamps, which
 * describe the row, not the shared item.
 */
export function toCollectionItem(item: WatchlistItem, accountId: string): CollectionItem {
	const {
		id: _id,
		queue_tags: _tags,
		watched_at,
		in_library_at,
		watched_seasons,
		watched_state_at,
		watched_seasons_at,
		current_season,
		current_episode,
		current_episode_at,
		...rest
	} = item;
	return {
		...rest,
		// The group-wide season array is retired (#329): progress is `shared_seasons`
		// now. Nothing reads this one any more.
		watched_seasons: [],
		...(watched_at ? { shared_watch: { watched: true, at: watched_state_at ?? watched_at } } : {}),
		...(watched_seasons.length > 0
			? {
					shared_seasons: {
						seasons: [...watched_seasons].sort((a, b) => a - b),
						at: watched_seasons_at ?? nowIso()
					}
				}
			: {}),
		// The place inside a season is the list's own too (#134): the queue's pair
		// becomes `shared_episode`, stamped with when it last changed.
		...(current_season != null && current_episode != null
			? {
					shared_episode: {
						season: current_season,
						episode: current_episode,
						at: current_episode_at ?? item.updated_at ?? nowIso()
					}
				}
			: {}),
		watched_at,
		// A personal "on my server" mark stays per member: it becomes this
		// account's entry in the per-member map.
		...(in_library_at ? { in_library: { [accountId]: in_library_at } } : {}),
		added_by_account_id: accountId
	} as CollectionItem;
}

/**
 * Loads a shared collection's items and ballots for the queue view. Resolves
 * the collection's DEK from its wrapped copy, then pulls and decrypts — a
 * read-only fetch, no push, so opening a collection never risks colliding
 * with a concurrent writer. Ballots come back alongside items (one blob
 * pull covers both) since every surface that shows items also needs ballots
 * to render ranks and the group tally.
 */
export async function loadCollectionItems(
	collection: SharedCollection,
	deps: CollectionActionDeps
): Promise<{ items: CollectionItem[]; ballots: Record<string, BallotEntry> }> {
	deps.setBusy(true);
	deps.setError('');
	try {
		const dekB64 = await openCollectionKey(collection.wrappedKey);
		const dek = await importDek(dekB64, false);
		return await fetchCollectionState(collection.id, dek, collection.memberDekVersion);
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not load this collection.');
		return { items: [], ballots: {} };
	} finally {
		deps.setBusy(false);
	}
}

/**
 * A shared list's activity log (#344), read from its blob: what every member has
 * done to it in the last 90 days, newest first. A read-only pull, like opening
 * the list. Null when it can't be read, so the caller can say which list it
 * couldn't show rather than showing it as empty.
 */
export async function loadCollectionActivity(
	collection: SharedCollection
): Promise<ActivityEntry[] | null> {
	return (await loadCollectionLog(collection))?.activity ?? null;
}

/** The log and the titles it is about, from the one pull (#345): undo needs both,
 * to know whether an entry can still be undone against what the list is now. */
export async function loadCollectionLog(
	collection: SharedCollection
): Promise<{ activity: ActivityEntry[]; items: CollectionItem[] } | null> {
	try {
		const dek = await importDek(await openCollectionKey(collection.wrappedKey), false);
		const { activity, items } = await fetchCollectionState(
			collection.id,
			dek,
			collection.memberDekVersion
		);
		return { activity, items };
	} catch {
		return null;
	}
}

/**
 * Sets or clears this account's own entry in the per-account `in_library` map
 * and pushes the change. Only this account's entry is touched — see
 * mergeCollectionWatch for why a whole-item write would risk clobbering
 * someone else's mark on retry. (Watched and season progress are list-wide now
 * and don't go through here, #342.)
 */
async function setMyInLibraryMark(
	collection: SharedCollection,
	current: CollectionItem[],
	item: CollectionItem,
	myAccountId: string,
	on: boolean,
	deps: CollectionActionDeps
): Promise<CollectionItem[] | null> {
	deps.setBusy(true);
	deps.setError('');
	try {
		const dekB64 = await openCollectionKey(collection.wrappedKey);
		const dek = await importDek(dekB64, false);
		return await syncCollectionItems(
			collection.id,
			dek,
			current,
			(merged) =>
				merged.map((i) => {
					if (i.tmdb_id !== item.tmdb_id || i.media_type !== item.media_type) return i;
					const marks = { ...(i.in_library ?? {}) };
					if (on) marks[myAccountId] = new Date().toISOString();
					else delete marks[myAccountId];
					return { ...i, in_library: marks };
				}),
			collection.memberDekVersion
		);
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not save that. Try again.');
		return null;
	} finally {
		deps.setBusy(false);
	}
}

/**
 * Sets the list-wide watched state of one shared item (#342): watched or not,
 * for everyone on the list.
 */
export async function toggleCollectionWatched(
	collection: SharedCollection,
	current: CollectionItem[],
	item: CollectionItem,
	watched: boolean,
	deps: CollectionActionDeps
): Promise<CollectionItem[] | null> {
	return setCollectionWatchedMany(collection, current, [item], watched, deps);
}

/**
 * Sets the list-wide watched state of several shared items in one write (#335,
 * #342). The stamp is later than whatever state each item had when it merged,
 * so the change wins over what it was made on top of.
 */
export async function setCollectionWatchedMany(
	collection: SharedCollection,
	current: CollectionItem[],
	targets: CollectionItem[],
	watched: boolean,
	deps: CollectionActionDeps
): Promise<CollectionItem[] | null> {
	return setCollectionWatchState(
		collection,
		current,
		targets.map((item) => ({ item, change: { watched, seasons: null } })),
		deps
	);
}

/**
 * Applies watched changes to several shared items in one write (#342, #347):
 * each change is the watched flag and, for a series that is caught up rather
 * than watched, the season ticks too (see `watchedChange` in caught-up.ts). A
 * value is written, with a stamp later than the one it had when it merged, only
 * when it differs from what the item already says — marking something watched
 * that already is doesn't tell the other members there is new activity.
 */
export async function setCollectionWatchState(
	collection: SharedCollection,
	current: CollectionItem[],
	changes: { item: CollectionItem; change: WatchedChange }[],
	deps: CollectionActionDeps
): Promise<CollectionItem[] | null> {
	deps.setBusy(true);
	deps.setError('');
	try {
		const dekB64 = await openCollectionKey(collection.wrappedKey);
		const dek = await importDek(dekB64, false);
		const byKey = new Map(changes.map((c) => [itemKey(c.item), c.change]));
		const now = nowIso();
		const actor = await actorIn(collection);
		return await syncCollectionItems(
			collection.id,
			dek,
			current,
			(merged) =>
				merged.map((i) => {
					const change = byKey.get(itemKey(i));
					if (!change) return i;
					let next = i;
					if (change.watched !== isSharedWatched(i)) {
						next = {
							...next,
							shared_watch: {
								watched: change.watched,
								at: stampAfter(effectiveSharedWatch(i)?.at, now)
							}
						};
					}
					if (change.seasons) {
						const seasons = [...new Set(change.seasons)].sort((a, b) => a - b);
						const have = sharedSeasonList(i);
						if (seasons.length !== have.length || seasons.some((n) => !have.includes(n))) {
							const at = stampAfter(effectiveSharedSeasons(i)?.at, now);
							next = {
								...next,
								shared_seasons: { seasons, at },
								...clearTickedEpisode(i, seasons, at)
							};
						}
					}
					return next;
				}),
			collection.memberDekVersion,
			{ actor, at: now }
		);
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not save that. Try again.');
		return null;
	} finally {
		deps.setBusy(false);
	}
}

/**
 * Sets the list-wide season progress of one shared item (#329, #342): the
 * complete list of seasons watched, for everyone on the list. An empty list is
 * kept rather than deleted, since a newer stamp on "none" is what lets
 * clearing win a merge against a stale copy.
 */
export async function setCollectionSeasons(
	collection: SharedCollection,
	current: CollectionItem[],
	item: CollectionItem,
	seasons: number[],
	deps: CollectionActionDeps
): Promise<CollectionItem[] | null> {
	deps.setBusy(true);
	deps.setError('');
	try {
		const dekB64 = await openCollectionKey(collection.wrappedKey);
		const dek = await importDek(dekB64, false);
		const list = [...new Set(seasons)].sort((a, b) => a - b);
		const now = nowIso();
		const actor = await actorIn(collection);
		return await syncCollectionItems(
			collection.id,
			dek,
			current,
			(merged) =>
				merged.map((i) => {
					if (i.tmdb_id !== item.tmdb_id || i.media_type !== item.media_type) return i;
					const at = stampAfter(effectiveSharedSeasons(i)?.at, now);
					return {
						...i,
						shared_seasons: { seasons: list, at },
						...clearTickedEpisode(i, list, at)
					};
				}),
			collection.memberDekVersion,
			{ actor, at: now }
		);
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not save that. Try again.');
		return null;
	} finally {
		deps.setBusy(false);
	}
}

/**
 * Sets the list-wide place inside a season of one shared item (#134): "S3 E4",
 * the same for every member, or null for no place. Like seasons it is stamped
 * after the one it replaces, and a cleared place is kept as a stamped "none" so
 * that stepping back wins a merge against a stale copy. Nothing is written when
 * the list already says the same, and a step is not logged in the activity log
 * (a place isn't an entry).
 */
export async function setCollectionEpisode(
	collection: SharedCollection,
	current: CollectionItem[],
	item: CollectionItem,
	position: { season: number; episode: number } | null,
	deps: CollectionActionDeps
): Promise<CollectionItem[] | null> {
	deps.setBusy(true);
	deps.setError('');
	try {
		const dekB64 = await openCollectionKey(collection.wrappedKey);
		const dek = await importDek(dekB64, false);
		const now = nowIso();
		const actor = await actorIn(collection);
		return await syncCollectionItems(
			collection.id,
			dek,
			current,
			(merged) =>
				merged.map((i) => {
					if (i.tmdb_id !== item.tmdb_id || i.media_type !== item.media_type) return i;
					const have = sharedEpisodePosition(i);
					const same = have
						? position?.season === have.season && position.episode === have.episode
						: !position;
					// Same place (or still none): nothing to tell the others.
					if (same) return i;
					return {
						...i,
						shared_episode: {
							...(position ?? {}),
							at: stampAfter(i.shared_episode?.at, now)
						}
					};
				}),
			collection.memberDekVersion,
			{ actor, at: now }
		);
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not save that. Try again.');
		return null;
	} finally {
		deps.setBusy(false);
	}
}

/** Sets this account's own "On my media server" mark on one shared item. */
export async function setCollectionInLibrary(
	collection: SharedCollection,
	current: CollectionItem[],
	item: CollectionItem,
	myAccountId: string,
	inLibrary: boolean,
	deps: CollectionActionDeps
): Promise<CollectionItem[] | null> {
	return setMyInLibraryMark(collection, current, item, myAccountId, inLibrary, deps);
}

// ── Asking the owner to remove a title (#376) ─────────────────────────────
// Only the owner may remove a title from a shared list, so a member asks: their
// own entry in `removal_requests` goes to `asked`, which hides the title for them
// and puts it on the owner's list of requests. The owner answers by removing it
// (removeItemFromSharedCollection, as always) or by keeping it, which moves the
// entry to `kept`. A member can take a request back, which shows the title again.
//
// Like every write here it is applied *after* the merge, on every attempt, so it
// is checked against the entry as it is then (`canMoveRequest`): a Keep for a
// request that was withdrawn meanwhile does nothing, and a retry after a version
// conflict doesn't stamp the entry a second time. Nothing here touches anything
// but the one entry, so it can't clobber another member's.

/**
 * Moves each of `accountIds`' requests on one shared item to `to`, those that can
 * go there, in one write.
 */
async function moveRemovalRequests(
	collection: SharedCollection,
	current: CollectionItem[],
	item: CollectionItem,
	accountIds: string[],
	to: RemovalRequestState,
	deps: CollectionActionDeps
): Promise<CollectionItem[] | null> {
	deps.setBusy(true);
	deps.setError('');
	try {
		const dekB64 = await openCollectionKey(collection.wrappedKey);
		const dek = await importDek(dekB64, false);
		return await syncCollectionItems(
			collection.id,
			dek,
			current,
			(merged) =>
				merged.map((i) => {
					if (i.tmdb_id !== item.tmdb_id || i.media_type !== item.media_type) return i;
					let requests = i.removal_requests;
					for (const accountId of accountIds) {
						if (!canMoveRequest(requests?.[accountId]?.state, to)) continue;
						requests = withRequestState({ removal_requests: requests }, accountId, to);
					}
					return requests === i.removal_requests ? i : { ...i, removal_requests: requests };
				}),
			collection.memberDekVersion
		);
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not save that. Try again.');
		return null;
	} finally {
		deps.setBusy(false);
	}
}

/**
 * A member's request that the owner remove this title: hides it for them and
 * tells the owner, in the app, next time they open the list. Removes nothing
 * for anyone else.
 *
 * Once the request is saved it also signals the owner (#378), so a device they
 * opted in can say so without the app being open. That signal is the kind of
 * event and nothing more: not the title, not who asked (see `notifyList`). It is
 * sent only when this call is what made the request, not for one already
 * waiting, and a failure of it changes nothing: the request is in the list.
 */
export async function requestRemoval(
	collection: SharedCollection,
	current: CollectionItem[],
	item: CollectionItem,
	myAccountId: string,
	deps: CollectionActionDeps
): Promise<CollectionItem[] | null> {
	const was = item.removal_requests?.[myAccountId]?.state;
	const result = await moveRemovalRequests(collection, current, item, [myAccountId], 'asked', deps);
	const now = result?.find((i) => i.tmdb_id === item.tmdb_id && i.media_type === item.media_type)
		?.removal_requests?.[myAccountId]?.state;
	if (now === 'asked' && was !== 'asked') void notifyList(collection.id, 'removal_request');
	return result;
}

/** Takes the request back (or, after the owner kept it, just brings the title back): shows it again. */
export function withdrawRemovalRequest(
	collection: SharedCollection,
	current: CollectionItem[],
	item: CollectionItem,
	myAccountId: string,
	deps: CollectionActionDeps
): Promise<CollectionItem[] | null> {
	return moveRemovalRequests(collection, current, item, [myAccountId], 'withdrawn', deps);
}

/**
 * The owner's "Keep it": answers the requests on a title by leaving it on the
 * list. It stays hidden for each member who asked until they bring it back, and
 * nothing changes for anyone else. Owner-only in the UI, like removing.
 */
export function keepRequestedTitle(
	collection: SharedCollection,
	current: CollectionItem[],
	item: CollectionItem,
	requesterIds: string[],
	deps: CollectionActionDeps
): Promise<CollectionItem[] | null> {
	return moveRemovalRequests(collection, current, item, requesterIds, 'kept', deps);
}

/**
 * The Jellyfin library check's shared-list pass: across every shared list
 * this account belongs to, sets this account's own `in_library` entry on each
 * live item `isInLibrary` accepts and that isn't already marked by this
 * account. Add-only, like the personal pass, and one push per list that
 * actually has new matches. A list that fails to load or push is skipped so
 * the rest still get checked. Returns how many items were newly marked.
 */
export async function markSharedInLibrary(
	isInLibrary: (item: CollectionItem) => boolean,
	myEmail: string
): Promise<number> {
	const quiet: CollectionActionDeps = { setBusy: () => {}, setError: () => {} };
	let marked = 0;
	for (const collection of await listCollections(quiet)) {
		try {
			const myId = await getMyAccountId([collection], myEmail);
			if (!myId) continue;
			const needsMark = (i: CollectionItem) =>
				!i.deleted_at && !i.in_library?.[myId] && isInLibrary(i);
			const dek = await importDek(await openCollectionKey(collection.wrappedKey), false);
			const { items } = await fetchCollectionState(collection.id, dek, collection.memberDekVersion);
			const count = items.filter(needsMark).length;
			if (count === 0) continue;
			const now = new Date().toISOString();
			await syncCollectionItems(
				collection.id,
				dek,
				items,
				(merged) =>
					merged.map((i) =>
						needsMark(i) ? { ...i, in_library: { ...(i.in_library ?? {}), [myId]: now } } : i
					),
				collection.memberDekVersion
			);
			marked += count;
		} catch {
			// One unreadable or conflicting list shouldn't stop the others
		}
	}
	return marked;
}

/**
 * Replaces this account's own ballot and pushes the change. Whole-ballot
 * replace, not a per-item edit — see mergeCollectionBallots for why a ranked
 * list can't be merged item-by-item the way `watch` marks are; a member's
 * ballot is one ordered thing, not several independent marks. Capped to
 * MAX_BALLOT_SIZE again here even though the UI already enforces it, so a
 * bug upstream can't push an oversized ballot.
 */
export async function setMyBallot(
	collection: SharedCollection,
	currentBallots: Record<string, BallotEntry>,
	myAccountId: string,
	itemsInOrder: string[],
	deps: CollectionActionDeps
): Promise<Record<string, BallotEntry> | null> {
	deps.setBusy(true);
	deps.setError('');
	try {
		const dekB64 = await openCollectionKey(collection.wrappedKey);
		const dek = await importDek(dekB64, false);
		const entry: BallotEntry = {
			items: itemsInOrder.slice(0, MAX_BALLOT_SIZE),
			updatedAt: new Date().toISOString()
		};
		return await syncCollectionBallots(
			collection.id,
			dek,
			currentBallots,
			(merged) => ({
				...merged,
				[myAccountId]: entry
			}),
			collection.memberDekVersion
		);
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not save your ranking. Try again.');
		return null;
	} finally {
		deps.setBusy(false);
	}
}

/**
 * Renames a shared collection. Owner-only — enforced server-side, since the
 * name is a property every member sees, not a personal preference.
 */
export async function renameSharedCollection(
	collection: SharedCollection,
	name: string,
	deps: CollectionActionDeps,
	/** The activity entry this rename reverses, when it is an undo (#345). */
	undoes?: string
): Promise<SharedCollection | null> {
	deps.setBusy(true);
	deps.setError('');
	try {
		const res = await apiFetch(`/api/collections/${collection.id}`, {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ name })
		});
		await throwIfNotOk(res);
		const { name: savedName } = (await res.json()) as { id: string; name: string };
		if (savedName !== collection.name) {
			void recordActivity([
				{
					kind: 'list-renamed',
					list: savedName,
					from: { name: collection.name },
					to: { name: savedName },
					...(undoes ? { undoes } : {})
				}
			]);
		}
		return { ...collection, name: savedName };
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not rename this list.');
		return null;
	} finally {
		deps.setBusy(false);
	}
}

/**
 * Sets a shared collection's color. Owner-only, same reasoning as
 * renameSharedCollection — every member sees this color, so it isn't a
 * personal preference any member should be able to change unilaterally.
 */
export async function setSharedCollectionColor(
	collection: SharedCollection,
	color: string,
	deps: CollectionActionDeps
): Promise<SharedCollection | null> {
	deps.setBusy(true);
	deps.setError('');
	try {
		const res = await apiFetch(`/api/collections/${collection.id}`, {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ color })
		});
		await throwIfNotOk(res);
		const { color: savedColor } = (await res.json()) as { id: string; color: string };
		return { ...collection, color: savedColor };
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not change the list color.');
		return null;
	} finally {
		deps.setBusy(false);
	}
}

/**
 * Assigns items to an existing shared collection — the general form of what
 * promoting a whole personal list already does for all of its items at once
 * (see promoteCollection above), now for an arbitrary subset, as few as one.
 * Additive, same as promoteCollection (#274) — the items stay in the personal
 * queue.
 *
 * Mirrors "assign to a personal list" in the UI — a shared list is just
 * another option in the same picker, not a separate flow. The difference is
 * what happens underneath: a personal tag is a local field, so setting it is
 * instant; a shared list lives in a collection blob only members can open,
 * so it costs a member lookup (to attribute authorship) and a pull-merge-push.
 */
export async function addItemsToSharedCollection(
	collection: SharedCollection,
	items: WatchlistItem[],
	deps: CollectionActionDeps
): Promise<boolean> {
	if (items.length === 0) return true;
	deps.setBusy(true);
	deps.setError('');
	try {
		const status = getSyncStatus();
		const members = await listMembers(collection.id, { setBusy: () => {}, setError: () => {} });
		const me = members.find((m) => m.email === status.email)?.userId;
		if (!me) {
			deps.setError('Could not confirm your membership in this list. Try reopening it first.');
			return false;
		}

		const dekB64 = await openCollectionKey(collection.wrappedKey);
		const dek = await importDek(dekB64, false);

		await syncCollectionItems(
			collection.id,
			dek,
			[],
			(merged) => {
				const existingKeys = new Set(merged.map((i) => itemKey(i)));
				const additions = items
					.filter((item) => !existingKeys.has(itemKey(item)))
					.map((item) => toCollectionItem(item, me));
				return [...merged, ...additions];
			},
			collection.memberDekVersion,
			{ actor: me }
		);

		return true;
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not add to this shared list.');
		return false;
	} finally {
		deps.setBusy(false);
	}
}

/**
 * Removes one item from a shared collection.
 *
 * Owner-only in the UI, not on the server: the blob is opaque to the API —
 * `PUT .../blob` only checks membership, since the server can't see inside
 * an encrypted payload to tell a removal from any other write. That's the
 * same reason toggling watched or adding items isn't role-gated either.
 * Restricting *removal* to the owner is therefore enforced only by which
 * button the client renders, same trust boundary as the rest of this file's
 * item-level mutations — real protection would need the server to be able
 * to read the blob, which would defeat the point of encrypting it.
 */
export async function removeItemFromSharedCollection(
	collection: SharedCollection,
	current: CollectionItem[],
	item: CollectionItem,
	deps: CollectionActionDeps
): Promise<CollectionItem[] | null> {
	return removeItemsFromSharedCollection(collection, current, [item], deps);
}

/** Removes several items from a shared collection in one write (#335) — the same
 * owner-only-in-the-UI rule as removing one. */
export async function removeItemsFromSharedCollection(
	collection: SharedCollection,
	current: CollectionItem[],
	targets: CollectionItem[],
	deps: CollectionActionDeps
): Promise<CollectionItem[] | null> {
	deps.setBusy(true);
	deps.setError('');
	try {
		const dekB64 = await openCollectionKey(collection.wrappedKey);
		const dek = await importDek(dekB64, false);
		const gone = new Set(targets.map((t) => itemKey(t)));
		const actor = await actorIn(collection);
		return await syncCollectionItems(
			collection.id,
			dek,
			current,
			(merged) => merged.filter((i) => !gone.has(itemKey(i))),
			collection.memberDekVersion,
			{ actor }
		);
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not remove that. Try again.');
		return null;
	} finally {
		deps.setBusy(false);
	}
}

// ── Deleting and leaving shared lists ─────────────────────────────────────

/** Names of shared lists turned into plain lists since the last call to
 * takeDemotedListNotices, so the Lists page can say so once. */
let demotedNotices: { name: string; reason: 'deleted' | 'left' }[] = [];

export function takeDemotedListNotices(): { name: string; reason: 'deleted' | 'left' }[] {
	const notices = demotedNotices;
	demotedNotices = [];
	return notices;
}

/** This account's member id in a collection: the owner id when it's ours,
 * otherwise our email matched in the member list (same as SharedListSection). */
async function myIdIn(collection: SharedCollection): Promise<string | null> {
	if (collection.role === 'owner') return collection.ownerUserId;
	if (!getSyncStatus().email) await restoreSyncState();
	const email = getSyncStatus().email;
	if (!email) return null;
	const quiet: CollectionActionDeps = { setBusy: () => {}, setError: () => {} };
	const members = await listMembers(collection.id, quiet);
	return members.find((m) => m.email === email)?.userId ?? null;
}

/**
 * Copies a shared list's live titles into a plain personal list with the
 * same name (merging into it if one exists), carrying this account's own
 * watched and media-server marks, and the list's note where the personal
 * copy has none. Existing personal titles just gain the list; their own
 * marks and notes are never cleared. Returns how many titles were kept.
 */
export async function keepTitlesAsPersonalList(
	items: CollectionItem[],
	listName: string,
	listColor: string | null,
	myId: string | null
): Promise<number> {
	if (!getQueueColors()[listName]) {
		if (listColor) setQueueColor(listName, listColor);
		else getOrAssignColor(listName);
	}
	let kept = 0;
	for (const item of items) {
		if (item.deleted_at) continue;
		const {
			in_library,
			watch: _watch,
			season_watch: _seasonWatch,
			shared_watch: _sharedWatch,
			shared_seasons: _sharedSeasons,
			shared_episode: _sharedEpisode,
			removal_requests: _removalRequests,
			current_season: _currentSeason,
			current_episode: _currentEpisode,
			current_episode_at: _currentEpisodeAt,
			in_library_at: _inLibraryAt,
			added_by_account_id: _addedBy,
			queue_tags: _tags,
			added_at: _addedAt,
			watched_at: _watchedAt,
			updated_at: _updatedAt,
			deleted_at: _deletedAt,
			...rest
		} = item;
		// Watched, season and episode progress are the list's own (#342, #134): the
		// new personal copy starts from them, with their stamp, so it agrees with the list the
		// moment it exists (same as the "Copy to my queue" drop action,
		// addCollectionItemToQueue).
		const seasons = effectiveSharedSeasons(item);
		const payload = {
			...rest,
			watched_seasons: seasons ? [...seasons.seasons] : [],
			...(seasons ? { watched_seasons_at: seasons.at } : {}),
			...queueEpisodeFromShared(item),
			queue_tags: soloTagMap(listName, nowIso())
		};
		let id: number;
		let alreadyWatched = false;
		let alreadyInLibrary = false;
		try {
			id = (await addItem(payload)).id;
		} catch (e) {
			if (!isConstraintError(e)) throw e;
			const existing = await getItemByTmdbId(rest.tmdb_id, rest.media_type);
			if (!existing) continue;
			id = existing.id;
			if (existing.deleted_at) {
				await reviveItem(existing.id, payload);
			} else {
				await addQueueTag(existing.id, listName);
				if (!existing.notes && rest.notes) await setNote(existing.id, rest.notes);
				alreadyWatched = Boolean(existing.watched_at);
				alreadyInLibrary = Boolean(existing.in_library_at);
			}
		}
		const watched = effectiveSharedWatch(item);
		if (watched?.watched && !alreadyWatched) await setWatched(id, true, watched.at);
		if (myId && in_library?.[myId] && !alreadyInLibrary) await setInLibrary(id, true);
		kept++;
	}
	return kept;
}

async function leaveMembership(collectionId: string): Promise<void> {
	const res = await apiFetch(`/api/collections/${encodeURIComponent(collectionId)}/membership`, {
		method: 'DELETE'
	});
	await throwIfNotOk(res);
}

/** Lists in flight, so two pages loading at once don't demote one twice. */
const demoting = new Map<string, Promise<void>>();

async function keepDeletedListsAsPersonal(deleted: SharedCollection[]): Promise<void> {
	for (const collection of deleted) {
		let job = demoting.get(collection.id);
		if (!job) {
			job = (async () => {
				try {
					const myId = await myIdIn(collection);
					const dek = await importDek(await openCollectionKey(collection.wrappedKey), false);
					const { items } = await fetchCollectionState(
						collection.id,
						dek,
						collection.memberDekVersion
					);
					// The color it was shown with: the owner's pick, or the same
					// derived color the Lists page used for it.
					await keepTitlesAsPersonalList(items, collection.name, sharedListColor(collection), myId);
					await leaveMembership(collection.id);
					demotedNotices.push({ name: collection.name, reason: 'deleted' });
				} catch {
					// Try again on the next listing; nothing is lost while the
					// membership (and so the blob) is still there.
				} finally {
					demoting.delete(collection.id);
				}
			})();
			demoting.set(collection.id, job);
		}
		await job;
	}
}

/** Owner deletes a shared list. It goes away for the owner now; members'
 * apps keep its titles as a plain list on their next visit. */
export async function deleteSharedCollection(
	collection: SharedCollection,
	deps: CollectionActionDeps
): Promise<boolean> {
	deps.setBusy(true);
	deps.setError('');
	try {
		const res = await apiFetch(`/api/collections/${encodeURIComponent(collection.id)}`, {
			method: 'DELETE'
		});
		await throwIfNotOk(res);
		void recordActivity([{ kind: 'list-deleted', list: collection.name }]);
		return true;
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not delete this list.');
		return false;
	} finally {
		deps.setBusy(false);
	}
}

/**
 * A member leaves a shared list, keeping its titles as a plain personal list.
 * Their ranked picks are cleared first, so the group ranking stops counting
 * a vote from someone who's gone. Returns how many titles were kept, or null
 * on failure (in which case they're still a member).
 */
export async function leaveSharedCollection(
	collection: SharedCollection,
	deps: CollectionActionDeps
): Promise<number | null> {
	deps.setBusy(true);
	deps.setError('');
	try {
		const myId = await myIdIn(collection);
		const dek = await importDek(await openCollectionKey(collection.wrappedKey), false);
		const { items, ballots } = await fetchCollectionState(
			collection.id,
			dek,
			collection.memberDekVersion
		);
		if (myId && ballots[myId]?.items?.length) {
			const quiet: CollectionActionDeps = { setBusy: () => {}, setError: () => {} };
			await setMyBallot(collection, ballots, myId, [], quiet);
		}
		// Keeps the color it was shown with (see keepDeletedListsAsPersonal).
		const kept = await keepTitlesAsPersonalList(
			items,
			collection.name,
			sharedListColor(collection),
			myId
		);
		await leaveMembership(collection.id);
		demotedNotices.push({ name: collection.name, reason: 'left' });
		void recordActivity([{ kind: 'left', list: collection.name }]);
		return kept;
	} catch (e) {
		deps.setError(e instanceof Error ? e.message : 'Could not leave this list.');
		return null;
	} finally {
		deps.setBusy(false);
	}
}
