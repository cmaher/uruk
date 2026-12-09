import { createSlot } from "./slot.js";

const tabs = createSlot<(n: number) => void>();

/**
 * `1`–`9` select view tab n: whatever `useTabSelector` registered (the
 * view tab strip); without it the keys do nothing.
 */
export function selectTab(n: number): void {
	tabs.current()?.(n);
}

/** Registers the view tab strip's selector for `1`–`9` while mounted. */
export const useTabSelector = tabs.useSlot;
