// Test-only: a tiny in-memory stand-in for the D1 tables web push touches
// (#378), applying the statements the push code actually runs, so a test asserts
// on resulting state (which devices an account still has, who is muted) rather
// than on which SQL strings were sent. An unexpected statement throws, so a
// query added to the code without a line here fails loudly instead of passing
// against nothing.
import type { D1Database } from '@cloudflare/workers-types';

export interface FakeSubscription {
	user_id: string;
	p256dh: string;
	auth: string;
	/** Registration order, standing in for created_at + rowid. */
	seq: number;
}

export interface FakeList {
	id: string;
	name: string;
	ownerId: string;
	deletedAt?: string | null;
	/** userId -> role */
	members: Record<string, 'owner' | 'member'>;
}

export function makeFakePushDb(init: { lists?: FakeList[]; muted?: string[] } = {}) {
	const lists = new Map((init.lists ?? []).map((l) => [l.id, l]));
	const muted = new Set(init.muted ?? []);
	const subscriptions = new Map<string, FakeSubscription>();
	const sql: string[] = [];
	let seq = 0;

	function run(statement: string, args: unknown[]): { changes?: number } {
		if (statement.startsWith('INSERT INTO push_subscriptions')) {
			const [endpoint, userId, p256dh, auth] = args as string[];
			subscriptions.set(endpoint, { user_id: userId, p256dh, auth, seq: ++seq });
		} else if (statement.startsWith('DELETE FROM push_subscriptions WHERE user_id')) {
			// The trim: keep the newest `limit` for this user.
			const [userId, , limit] = args as [string, string, number];
			const mine = [...subscriptions.entries()]
				.filter(([, s]) => s.user_id === userId)
				.sort((a, b) => b[1].seq - a[1].seq);
			for (const [endpoint] of mine.slice(limit)) subscriptions.delete(endpoint);
		} else if (statement.startsWith('DELETE FROM push_subscriptions WHERE endpoint')) {
			const [endpoint, userId] = args as string[];
			if (subscriptions.get(endpoint)?.user_id === userId) subscriptions.delete(endpoint);
		} else if (statement.startsWith('UPDATE users SET notify_push')) {
			const [value, userId] = args as [number, string];
			if (value === 0) muted.add(userId);
			else muted.delete(userId);
		} else {
			throw new Error(`unexpected statement: ${statement}`);
		}
		return {};
	}

	function first(statement: string, args: unknown[]): unknown {
		if (statement.includes('JOIN collections c ON c.id = m.collection_id')) {
			const [listId, userId] = args as string[];
			const list = lists.get(listId);
			const role = list?.members[userId];
			if (!list || !role) return null;
			return {
				name: list.name,
				owner_user_id: list.ownerId,
				role,
				member_dek_version: 1,
				collection_dek_version: 1,
				deleted_at: list.deletedAt ?? null
			};
		}
		if (statement.startsWith('SELECT notify_push FROM users')) {
			return { notify_push: muted.has(args[0] as string) ? 0 : 1 };
		}
		throw new Error(`unexpected statement: ${statement}`);
	}

	function all(statement: string, args: unknown[]): unknown[] {
		if (statement.startsWith('SELECT endpoint, p256dh, auth FROM push_subscriptions')) {
			return [...subscriptions.entries()]
				.filter(([, s]) => s.user_id === args[0])
				.sort((a, b) => a[1].seq - b[1].seq)
				.map(([endpoint, s]) => ({ endpoint, p256dh: s.p256dh, auth: s.auth }));
		}
		throw new Error(`unexpected statement: ${statement}`);
	}

	type Statement = {
		bind(...args: unknown[]): Statement;
		first<T>(): Promise<T | null>;
		all<T>(): Promise<{ results: T[] }>;
		run(): Promise<unknown>;
		exec(): unknown;
	};
	function prepare(raw: string): Statement {
		// Matched on the statement with its whitespace collapsed, as the code is
		// free to lay its SQL out across lines.
		const statement = raw.replace(/\s+/g, ' ').trim();
		sql.push(statement);
		let args: unknown[] = [];
		const s: Statement = {
			bind(...a) {
				args = a;
				return s;
			},
			async first<T>() {
				return first(statement, args) as T | null;
			},
			async all<T>() {
				return { results: all(statement, args) as T[] };
			},
			async run() {
				return run(statement, args);
			},
			exec() {
				return run(statement, args);
			}
		};
		return s;
	}

	const db = {
		prepare,
		async batch(statements: Statement[]) {
			return statements.map((s) => s.exec());
		}
	} as unknown as D1Database;

	return {
		db,
		subscriptions,
		muted,
		lists,
		/** Every statement prepared, whitespace-normalised. */
		sql,
		endpointsOf: (userId: string) =>
			[...subscriptions.entries()].filter(([, s]) => s.user_id === userId).map(([e]) => e)
	};
}
