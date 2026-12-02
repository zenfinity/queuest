import { describe, it, expect, vi, afterEach } from 'vitest';
import { copyText } from './clipboard';

function setClipboard(value: unknown) {
	Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
}

afterEach(() => {
	setClipboard(undefined);
	// jsdom leaves no execCommand; tests that need one define it themselves.
	delete (document as unknown as { execCommand?: unknown }).execCommand;
});

describe('copyText', () => {
	it('uses the async clipboard API when it works', async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		setClipboard({ writeText });
		await expect(copyText('abc')).resolves.toBe(true);
		expect(writeText).toHaveBeenCalledWith('abc');
	});

	it('falls back to execCommand when the async API rejects', async () => {
		setClipboard({ writeText: vi.fn().mockRejectedValue(new Error('denied')) });
		const execCommand = vi.fn().mockReturnValue(true);
		(document as unknown as { execCommand: unknown }).execCommand = execCommand;
		await expect(copyText('abc')).resolves.toBe(true);
		expect(execCommand).toHaveBeenCalledWith('copy');
		// The temporary textarea doesn't linger.
		expect(document.querySelector('textarea')).toBeNull();
	});

	it('falls back to execCommand when there is no clipboard API', async () => {
		setClipboard(undefined);
		(document as unknown as { execCommand: unknown }).execCommand = vi.fn().mockReturnValue(true);
		await expect(copyText('abc')).resolves.toBe(true);
	});

	it('reports failure when nothing can copy', async () => {
		setClipboard(undefined);
		(document as unknown as { execCommand: unknown }).execCommand = vi.fn().mockReturnValue(false);
		await expect(copyText('abc')).resolves.toBe(false);
		delete (document as unknown as { execCommand?: unknown }).execCommand;
		await expect(copyText('abc')).resolves.toBe(false);
	});
});
