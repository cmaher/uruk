import { type ReactNode, useState } from "react";
import type { Placement } from "./rank.js";

/**
 * A list reordered by native drag and drop, or from the keyboard with
 * Alt+↑/↓ on a focused row. `onMove(id, target, placement)` asks for the move.
 */
export function RankList<T extends { id: string }>({
	items,
	onMove,
	render,
	label,
}: {
	items: readonly T[];
	onMove: (id: string, target: string, placement: Placement) => void;
	render: (item: T) => ReactNode;
	label: string;
}) {
	const [dragging, setDragging] = useState<string | null>(null);
	return (
		<ul className="list" aria-label={label}>
			{items.map((item, i) => (
				<li
					key={item.id}
					className={`list-row items-center py-1 ${dragging === item.id ? "opacity-40" : ""}`}
					draggable
					// biome-ignore lint/a11y/noNoninteractiveTabindex: rows are focusable for Alt+arrow ranking
					tabIndex={0}
					data-id={item.id}
					// Lists nest (roadmaps hold features and sub-roadmaps): each row
					// handles only its own items and stops the event there.
					onDragStart={(e) => {
						e.stopPropagation();
						setDragging(item.id);
						e.dataTransfer.effectAllowed = "move";
						e.dataTransfer.setData("text/plain", item.id);
					}}
					onDragEnd={() => setDragging(null)}
					onDragOver={(e) => e.preventDefault()}
					onDrop={(e) => {
						const id = e.dataTransfer.getData("text/plain") || dragging;
						const from = items.findIndex((x) => x.id === id);
						if (!id || from < 0) return;
						e.preventDefault();
						e.stopPropagation();
						setDragging(null);
						if (id !== item.id) {
							onMove(id, item.id, from > i ? "before" : "after");
						}
					}}
					onKeyDown={(e) => {
						if (!e.altKey) return;
						const target =
							e.key === "ArrowUp"
								? items[i - 1]
								: e.key === "ArrowDown"
									? items[i + 1]
									: undefined;
						if (!target) return;
						e.preventDefault();
						e.stopPropagation();
						onMove(
							item.id,
							target.id,
							e.key === "ArrowUp" ? "before" : "after",
						);
					}}
				>
					<span className="cursor-grab opacity-40" aria-hidden>
						⠿
					</span>
					{render(item)}
				</li>
			))}
		</ul>
	);
}
