// Members asking the owner to remove a title from a shared list (#376).
//
// Only the owner may remove a title from a shared list. A member who wants one
// gone asks: their request hides the title for them and puts it in front of the
// owner, who either removes it for everyone or keeps it. The request is a
// per-account entry on the title itself (`removal_requests`, merged in
// collection-sync.ts), so one field both says "hide this for me" and "the owner
// has a request to answer", and it follows the account across devices.
//
// This file is the reading and the writing of that entry, pure and unit-tested,
// so the screens and the actions can't disagree about what a state means.

import { stampAfter } from './collection-sync';
import type { RemovalRequestEntry, RemovalRequestState, WatchlistItem } from './types';

type Requests = Pick<WatchlistItem, 'removal_requests'>;

/** This account's own request on the title, if it has ever made one. */
export function removalEntryOf(
	item: Requests,
	accountId: string | null | undefined
): RemovalRequestEntry | undefined {
	return accountId ? item.removal_requests?.[accountId] : undefined;
}

/**
 * Whether the title is hidden for this account: they asked, and it is either
 * still waiting on the owner or was kept. A withdrawn request shows it again.
 */
export function isHiddenForMe(item: Requests, accountId: string | null | undefined): boolean {
	const state = removalEntryOf(item, accountId)?.state;
	return state === 'asked' || state === 'kept';
}

/** Whether this account has a request that is still waiting on the owner. */
export function hasPendingRequest(item: Requests, accountId: string | null | undefined): boolean {
	return removalEntryOf(item, accountId)?.state === 'asked';
}

/**
 * The accounts with a request on this title that the owner hasn't answered, in a
 * fixed order (oldest request first) so every screen lists them the same way.
 */
export function pendingRequesters(item: Requests): string[] {
	return Object.entries(item.removal_requests ?? {})
		.filter(([, entry]) => entry.state === 'asked')
		.sort(([ka, a], [kb, b]) => (a.at === b.at ? ka.localeCompare(kb) : a.at.localeCompare(b.at)))
		.map(([accountId]) => accountId);
}

/** How many titles in the list have at least one request waiting on the owner. */
export function titlesWithRequests(items: (Requests & { deleted_at?: string | null })[]): number {
	return items.filter((i) => !i.deleted_at && pendingRequesters(i).length > 0).length;
}

/**
 * The request map after `accountId`'s entry moves to `state`, stamped after the
 * entry it replaces so a device with a fast clock can't make someone else's
 * answer, or the member's own bring-back, do nothing. Returns the map unchanged
 * (the same object) when the entry is already in that state, so a retried write
 * after a version conflict doesn't re-stamp what the first attempt wrote.
 */
export function withRequestState(
	item: Requests,
	accountId: string,
	state: RemovalRequestState,
	now: string = new Date().toISOString()
): Record<string, RemovalRequestEntry> {
	const current = item.removal_requests ?? {};
	if (current[accountId]?.state === state) return current;
	return { ...current, [accountId]: { state, at: stampAfter(current[accountId]?.at, now) } };
}

/**
 * Whether a change of state is one a person may make, given where the entry is
 * when the write is applied (after the merge, so against what others have done
 * meanwhile):
 *  - a member asks only when they have no live request, and brings back only
 *    their own `asked` or `kept` request;
 *  - the owner keeps only a request still `asked`, so a member who withdrew in
 *    the meantime isn't hidden-again by an answer to a request that is gone.
 */
export function canMoveRequest(
	from: RemovalRequestState | undefined,
	to: RemovalRequestState
): boolean {
	switch (to) {
		case 'asked':
			return from === undefined || from === 'withdrawn';
		case 'kept':
			return from === 'asked';
		case 'withdrawn':
			return from === 'asked' || from === 'kept';
	}
}
