import { type DragEvent, useState } from "react";
import type { Placement } from "./rank.js";

/**
 * Native drag and drop ranking over `items`: spread `handlers(item, i)` on
 * each draggable element. Dropping one item on another asks
 * `onMove(id, target, placement)`. Each list handles only its own items and
 * stops the events there, so lists can nest.
 */
export function useDragRank<T extends { id: string }>(
	items: readonly T[],
	onMove: (id: string, target: string, placement: Placement) => void,
) {
	const [dragging, setDragging] = useState<string | null>(null);
	const handlers = (item: T, i: number) => ({
		draggable: true,
		onDragStart: (e: DragEvent) => {
			e.stopPropagation();
			setDragging(item.id);
			e.dataTransfer.effectAllowed = "move";
			e.dataTransfer.setData("text/plain", item.id);
		},
		onDragEnd: () => setDragging(null),
		onDragOver: (e: DragEvent) => e.preventDefault(),
		onDrop: (e: DragEvent) => {
			const id = e.dataTransfer.getData("text/plain") || dragging;
			const from = items.findIndex((x) => x.id === id);
			if (!id || from < 0) return;
			e.preventDefault();
			e.stopPropagation();
			setDragging(null);
			if (id !== item.id) onMove(id, item.id, from > i ? "before" : "after");
		},
	});
	return { dragging, handlers };
}
