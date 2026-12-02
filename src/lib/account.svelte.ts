// The signed-in account's id as reactive state (#338), so a component can color
// itself by it without reaching into sync.ts's plain-TS status. Written by the
// root layout from the sync status; null when sync is off or the id isn't known
// yet.
export const account = $state<{ id: string | null }>({ id: null });
