import { useEffect } from "react";

type TabSelector = (n: number) => void;

let selector: TabSelector | null = null;

/**
 * `1`–`9` select view tab n. Nothing listens until the view tabs (uruk-45)
 * call `useTabSelector`; until then the keys do nothing.
 */
export function selectTab(n: number): void {
	selector?.(n);
}

/** Registers the view tab strip's selector for `1`–`9` while mounted. */
export function useTabSelector(select: TabSelector): void {
	useEffect(() => {
		selector = select;
		return () => {
			if (selector === select) selector = null;
		};
	}, [select]);
}
