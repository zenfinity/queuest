// What a web push says (#378), shared by the two ends of it: the Worker builds
// the payload (server/notify.ts), the service worker reads it and shows the
// notification (service-worker.ts). Pure, so the one rule that matters is
// testable: a push carries a list's name and the kind of event, and nothing
// else. Not a title, not who asked. The server can't read either (§3), and a
// notification is shown on a lock screen.

/** The kinds of event a push can be about. Each is its own kind so a later one
 *  (a title added, a member joined) can get its own wording and preference. */
export const NOTIFY_KINDS = ['removal_request'] as const;
export type NotifyKind = (typeof NOTIFY_KINDS)[number];

export function isNotifyKind(value: unknown): value is NotifyKind {
	return typeof value === 'string' && (NOTIFY_KINDS as readonly string[]).includes(value);
}

/** The most of a list's name a notification carries. The name is already
 *  plaintext on the server; this keeps the payload small and the text short. */
export const LIST_NAME_MAX = 80;

/** Exactly these fields, and no more. `list` is the list's name, `listId` is
 *  what tapping the notification opens. */
export interface PushPayload {
	v: 1;
	kind: NotifyKind;
	list: string;
	listId: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function buildPushPayload(kind: NotifyKind, listName: string, listId: string): PushPayload {
	return { v: 1, kind, list: listName.trim().slice(0, LIST_NAME_MAX), listId };
}

/** Reads what arrived, defensively: a push is a message from outside the
 *  worker, so anything that isn't exactly this shape is "unknown", never a
 *  crash. Extra fields are dropped, not trusted. */
export function parsePushPayload(raw: unknown): PushPayload | null {
	if (!raw || typeof raw !== 'object') return null;
	const p = raw as Record<string, unknown>;
	if (p.v !== 1 || !isNotifyKind(p.kind)) return null;
	if (typeof p.list !== 'string' || typeof p.listId !== 'string') return null;
	if (!UUID_RE.test(p.listId)) return null;
	return buildPushPayload(p.kind, p.list, p.listId);
}

export interface NotificationView {
	title: string;
	body: string;
	/** A later notification with the same tag replaces this one, so a burst
	 *  about one list is one entry on the lock screen. */
	tag: string;
	/** A same-origin path, relative to the app's base. */
	url: string;
}

/** The page a notification opens: that shared list, opened and scrolled to. */
export function listUrl(listId: string): string {
	return `/lists?shared=${encodeURIComponent(listId)}`;
}

/** What to show for a push. A push that can't be read still shows something,
 *  because a browser withdraws permission from a worker that receives a push and
 *  shows nothing (userVisibleOnly), so the fallback is generic, not silent. */
export function describePush(payload: PushPayload | null): NotificationView {
	if (!payload) {
		return {
			title: 'Queuest',
			body: 'Something changed on one of your shared lists.',
			tag: 'queuest-generic',
			url: '/lists'
		};
	}
	switch (payload.kind) {
		case 'removal_request':
			return {
				title: 'Queuest',
				body: payload.list ? `A removal request in ${payload.list}` : 'A removal request on a list',
				tag: `list:${payload.listId}:${payload.kind}`,
				url: listUrl(payload.listId)
			};
	}
}

/** Where a tap on a notification goes. The URL travels in the notification's own
 *  data, which only this worker wrote, but it is still checked to be a path on
 *  this origin before anything opens it. */
export function clickTarget(data: unknown, base: string): string {
	const url = data && typeof data === 'object' ? (data as { url?: unknown }).url : undefined;
	// `//host` and `/\host` both mean "another host" once a URL parser has had them.
	if (typeof url !== 'string' || !url.startsWith('/') || /^\/[/\\]/.test(url))
		return `${base}/lists`;
	return `${base}${url}`;
}
