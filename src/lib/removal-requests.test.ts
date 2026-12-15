import { describe, it, expect } from 'vitest';
import {
	canMoveRequest,
	hasPendingRequest,
	isHiddenForMe,
	pendingRequesters,
	removalEntryOf,
	titlesWithRequests,
	withRequestState
} from './removal-requests';
import type { RemovalRequestEntry } from './types';

const ALICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BOB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const T1 = '2026-12-01T00:00:00.000Z';
const T2 = '2026-12-02T00:00:00.000Z';
const T3 = '2026-12-03T00:00:00.000Z';

function withRequests(removal_requests: Record<string, RemovalRequestEntry>) {
	return { removal_requests };
}

describe('what a member can see of their own request', () => {
	it('hides the title while a request is waiting, and after the owner keeps it', () => {
		expect(isHiddenForMe(withRequests({ [ALICE]: { state: 'asked', at: T1 } }), ALICE)).toBe(true);
		expect(isHiddenForMe(withRequests({ [ALICE]: { state: 'kept', at: T2 } }), ALICE)).toBe(true);
	});

	it('shows it again once they bring it back, and when they never asked', () => {
		expect(isHiddenForMe(withRequests({ [ALICE]: { state: 'withdrawn', at: T3 } }), ALICE)).toBe(
			false
		);
		expect(isHiddenForMe({}, ALICE)).toBe(false);
	});

	it("is only ever about their own entry, never someone else's", () => {
		const item = withRequests({ [BOB]: { state: 'asked', at: T1 } });
		expect(isHiddenForMe(item, ALICE)).toBe(false);
		expect(removalEntryOf(item, ALICE)).toBeUndefined();
		expect(removalEntryOf(item, BOB)).toEqual({ state: 'asked', at: T1 });
	});

	it('hides nothing when the account is unknown', () => {
		const item = withRequests({ [ALICE]: { state: 'asked', at: T1 } });
		expect(isHiddenForMe(item, null)).toBe(false);
		expect(isHiddenForMe(item, undefined)).toBe(false);
		expect(isHiddenForMe(item, '')).toBe(false);
	});

	it('counts as waiting on the owner only while asked', () => {
		expect(hasPendingRequest(withRequests({ [ALICE]: { state: 'asked', at: T1 } }), ALICE)).toBe(
			true
		);
		expect(hasPendingRequest(withRequests({ [ALICE]: { state: 'kept', at: T1 } }), ALICE)).toBe(
			false
		);
	});
});

describe('what the owner has to answer', () => {
	it('lists only the requests still asked, oldest first, in a fixed order', () => {
		const item = withRequests({
			[BOB]: { state: 'asked', at: T2 },
			[ALICE]: { state: 'asked', at: T1 }
		});
		expect(pendingRequesters(item)).toEqual([ALICE, BOB]);
	});

	it('breaks a tie on the account id, so every screen lists them the same way', () => {
		const item = withRequests({
			[BOB]: { state: 'asked', at: T1 },
			[ALICE]: { state: 'asked', at: T1 }
		});
		expect(pendingRequesters(item)).toEqual([ALICE, BOB]);
	});

	it('leaves out requests that were kept or withdrawn', () => {
		const item = withRequests({
			[ALICE]: { state: 'kept', at: T1 },
			[BOB]: { state: 'withdrawn', at: T2 }
		});
		expect(pendingRequesters(item)).toEqual([]);
		expect(pendingRequesters({})).toEqual([]);
	});

	it('counts titles, not requests, and ignores a deleted one', () => {
		const two = withRequests({
			[ALICE]: { state: 'asked', at: T1 },
			[BOB]: { state: 'asked', at: T1 }
		});
		const one = withRequests({ [ALICE]: { state: 'asked', at: T1 } });
		const none = withRequests({ [ALICE]: { state: 'kept', at: T1 } });
		expect(titlesWithRequests([two, one, none, {}])).toBe(2);
		expect(titlesWithRequests([{ ...one, deleted_at: T2 }])).toBe(0);
	});
});

describe('writing a request', () => {
	it('adds the entry for this account and leaves everyone else’s alone', () => {
		const item = withRequests({ [BOB]: { state: 'asked', at: T1 } });
		const next = withRequestState(item, ALICE, 'asked', T2);
		expect(next[ALICE]).toEqual({ state: 'asked', at: T2 });
		expect(next[BOB]).toEqual({ state: 'asked', at: T1 });
		expect(item.removal_requests[ALICE]).toBeUndefined();
	});

	it('stamps after the entry it replaces, even on a clock that is behind', () => {
		const item = withRequests({ [ALICE]: { state: 'asked', at: T3 } });
		// "now" is earlier than the request it answers: the answer must still win.
		const next = withRequestState(item, ALICE, 'kept', T1);
		expect(next[ALICE].state).toBe('kept');
		expect(next[ALICE].at > T3).toBe(true);
	});

	it('hands back the same map when the entry is already in that state, so a retry does not re-stamp it', () => {
		const item = withRequests({ [ALICE]: { state: 'asked', at: T1 } });
		expect(withRequestState(item, ALICE, 'asked', T3)).toBe(item.removal_requests);
	});

	it('starts from nothing', () => {
		expect(withRequestState({}, ALICE, 'asked', T1)).toEqual({
			[ALICE]: { state: 'asked', at: T1 }
		});
	});
});

describe('who may move a request where', () => {
	it('lets a member ask only when they have no live request', () => {
		expect(canMoveRequest(undefined, 'asked')).toBe(true);
		expect(canMoveRequest('withdrawn', 'asked')).toBe(true);
		expect(canMoveRequest('asked', 'asked')).toBe(false);
		expect(canMoveRequest('kept', 'asked')).toBe(false);
	});

	it('lets the owner keep only a request that is still asked', () => {
		expect(canMoveRequest('asked', 'kept')).toBe(true);
		// The member took it back while the owner was deciding: the answer is moot.
		expect(canMoveRequest('withdrawn', 'kept')).toBe(false);
		expect(canMoveRequest(undefined, 'kept')).toBe(false);
		expect(canMoveRequest('kept', 'kept')).toBe(false);
	});

	it('lets a member bring back a title that is asked or kept, and nothing else', () => {
		expect(canMoveRequest('asked', 'withdrawn')).toBe(true);
		expect(canMoveRequest('kept', 'withdrawn')).toBe(true);
		expect(canMoveRequest('withdrawn', 'withdrawn')).toBe(false);
		expect(canMoveRequest(undefined, 'withdrawn')).toBe(false);
	});
});
