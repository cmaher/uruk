/** A key event that belongs to an IME composition (keyCode 229 for engines that don't set isComposing). */
export function isComposing(e: KeyboardEvent): boolean {
	return e.isComposing || e.keyCode === 229;
}
