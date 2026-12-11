import { useEffect, useRef } from "react";
import { findShortcut, isPrefix, type ShortcutActions } from "./registry.js";

/** A second key must follow the first of a sequence (`g r`) within this time. */
const SEQUENCE_MS = 1_500;

/** Typing in a field, or a dialog or picker popover open: shortcuts stay out of the way. */
export function shortcutsBlocked(target: EventTarget | null): boolean {
	if (document.querySelector(".modal-open, [role='dialog']")) return true;
	if (!(target instanceof HTMLElement)) return false;
	// Checkboxes and radios take no typing: j/k still work with a row's
	// checkbox focused.
	if (
		target instanceof HTMLInputElement &&
		(target.type === "checkbox" || target.type === "radio")
	) {
		return false;
	}
	return (
		target.isContentEditable ||
		target.closest("input, textarea, select, [contenteditable='true']") !== null
	);
}

const XLINK = "http://www.w3.org/1999/xlink";

/**
 * Enter on a focused button or link activates it; it is not "open row".
 * Links include SVG ones (mermaid's `xlink:href`), hence any Element.
 */
function activatesControl(e: KeyboardEvent): boolean {
	if (e.key !== "Enter" || !(e.target instanceof Element)) return false;
	if (e.target.closest("button, a[href], summary, [role='button']")) {
		return true;
	}
	return e.target.closest("a")?.hasAttributeNS(XLINK, "href") ?? false;
}

/** Global single-key shortcuts from the registry (see `registry.ts`). */
export function useShortcuts(actions: ShortcutActions): void {
	const actionsRef = useRef(actions);
	actionsRef.current = actions;
	useEffect(() => {
		let pending: { key: string; at: number } | null = null;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
			if (shortcutsBlocked(e.target) || activatesControl(e)) {
				pending = null;
				return;
			}
			const now = Date.now();
			const keys =
				pending && now - pending.at < SEQUENCE_MS
					? [pending.key, e.key]
					: [e.key];
			pending = null;
			const shortcut =
				findShortcut(keys) ??
				(keys.length > 1 ? findShortcut([e.key]) : undefined);
			if (shortcut) {
				e.preventDefault();
				shortcut.run(actionsRef.current, e.key);
			} else if (isPrefix([e.key])) {
				pending = { key: e.key, at: now };
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, []);
}
