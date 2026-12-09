import { useEffect } from "react";

/**
 * A single module-level handler that a mounted component fills: global
 * shortcuts call `current()`, which is null while nothing is mounted.
 */
export function createSlot<T>() {
	let current: T | null = null;
	return {
		current: (): T | null => current,
		/** Fills the slot while the calling component is mounted. */
		useSlot(value: T): void {
			// `current` is module state, not React state.
			// biome-ignore lint/correctness/useExhaustiveDependencies: see above
			useEffect(() => {
				current = value;
				return () => {
					if (current === value) current = null;
				};
			}, [value]);
		},
	};
}
