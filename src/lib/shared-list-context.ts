import type { CollectionItem } from './collection-sync';

/**
 * What a shared list needs to know about the rest of the app to offer the same
 * "which lists is this title in, and change that" controls the queue has (#332):
 * your lists and their colors, your other shared lists, where a given title
 * already sits, and how to open the Choose lists dialog for it. The Lists page
 * owns all of that (your queue, the loaded shared lists, the dialog), so it
 * supplies this and the shared list just calls it.
 */
export interface SharedListContext {
	queueColors: Record<string, string>;
	sharedCollections: { id: string; name: string }[];
	sharedListColors: Record<string, string>;
	/** Where a title is: personal list names (from your queue row, if it's there)
	 * and the ids of the shared lists that have it. */
	membershipOf: (item: CollectionItem) => { personal: string[]; sharedIds: string[] };
	/** Opens the Choose lists dialog for a title. */
	chooseLists: (item: CollectionItem) => void;
}
