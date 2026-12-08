/**
 * A dream failure the caller should show as-is: a missing or invalid DREAM.md, an unreadable
 * state file, a brain that is not a git repository.
 */
export class DreamError extends Error {
	override readonly name = "DreamError";
}
