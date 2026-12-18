import type { ChangeEvent } from "@uruk/contract";

export type ChangeListener = (event: ChangeEvent) => void;

/**
 * In-process fan-out of change events to live-update subscribers. Routes
 * publish only after their mutation succeeded; nothing is persisted, so a
 * client that reconnects refetches instead of replaying.
 */
export class ChangeHub {
	private readonly listeners = new Set<ChangeListener>();

	/** Adds a listener; call the returned function to remove it. */
	subscribe(listener: ChangeListener): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	publish(event: ChangeEvent): void {
		for (const listener of this.listeners) listener(event);
	}

	/** Live subscribers (for leak checks). */
	get size(): number {
		return this.listeners.size;
	}
}
