import { describe, it, expect } from 'vitest';
import { isValidCollectionId } from './collection-id';

const COLL = '11111111-1111-4111-8111-111111111111';

describe('isValidCollectionId', () => {
	it('accepts a uuid v4 in either case, and what crypto.randomUUID makes', () => {
		expect(isValidCollectionId(COLL)).toBe(true);
		expect(isValidCollectionId(COLL.toUpperCase())).toBe(true);
		for (let i = 0; i < 20; i++) expect(isValidCollectionId(crypto.randomUUID())).toBe(true);
	});

	it('rejects non-strings and empty input', () => {
		for (const bad of [null, undefined, 42, {}, [], '', ' ']) {
			expect(isValidCollectionId(bad)).toBe(false);
		}
	});

	it('rejects a uuid of the wrong version or variant', () => {
		expect(isValidCollectionId('11111111-1111-1111-8111-111111111111')).toBe(false); // v1
		expect(isValidCollectionId('11111111-1111-4111-7111-111111111111')).toBe(false); // bad variant
	});

	it('rejects SQL-ish and wildcard payloads', () => {
		for (const bad of ["' OR 1=1 --", '%', '_', `${COLL}' OR '1'='1`, `${COLL} `]) {
			expect(isValidCollectionId(bad)).toBe(false);
		}
	});
});
