// "When did this device last download a backup?" (#258). The recovery story is
// built carefully at signup and then never mentioned again, yet nobody loses a
// recovery code the day they get it: they lose it a year later, on a device they
// no longer own. Making the state legible is the cheapest useful thing — a line
// next to the Export button — so a person can see "Never" or "8 months ago" and
// decide. Device-local on purpose: it describes a file on *this* device, not
// something that follows the account.

const KEY = 'sq:last-export';

/** The ISO time of this device's last successful export, or null if never. */
export function getLastExport(): string | null {
	try {
		const raw = localStorage.getItem(KEY);
		return raw && !Number.isNaN(new Date(raw).getTime()) ? raw : null;
	} catch {
		return null;
	}
}

/** Records a successful export. Best-effort: a failed write just means the line
 * keeps saying what it said. */
export function markExported(now: Date = new Date()): void {
	try {
		localStorage.setItem(KEY, now.toISOString());
	} catch {
		// private mode or storage disabled
	}
}

/** Past this long without a backup, the line asks for attention. */
export const STALE_AFTER_DAYS = 90;

/**
 * How to say "last backup" in a few words, and whether it's old enough to flag.
 * Calendar-ish rounding, never a false precision: "Today", "Yesterday",
 * "12 days ago", "8 months ago", "2 years ago".
 */
export function describeLastBackup(
	iso: string | null,
	now: Date = new Date()
): { text: string; stale: boolean } {
	if (!iso) return { text: 'Never', stale: true };
	const days = Math.floor((now.getTime() - new Date(iso).getTime()) / 86_400_000);
	const stale = days >= STALE_AFTER_DAYS;
	if (days < 1) return { text: 'Today', stale };
	if (days < 2) return { text: 'Yesterday', stale };
	if (days < 30) return { text: `${days} days ago`, stale };
	if (days < 365) {
		const months = Math.floor(days / 30);
		return { text: months === 1 ? '1 month ago' : `${months} months ago`, stale };
	}
	const years = Math.floor(days / 365);
	return { text: years === 1 ? '1 year ago' : `${years} years ago`, stale };
}
