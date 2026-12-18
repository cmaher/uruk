import type { ReactNode } from "react";
import { useDragRank } from "./dragRank.js";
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
	const { dragging, handlers } = useDragRank(items, onMove);
	return (
		<ul className="list" aria-label={label}>
			{items.map((item, i) => (
				<li
					key={item.id}
					className={`list-row items-center py-1 ${dragging === item.id ? "opacity-40" : ""}`}
					{...handlers(item, i)}
					// biome-ignore lint/a11y/noNoninteractiveTabindex: rows are focusable for Alt+arrow ranking
					tabIndex={0}
					data-id={item.id}
					onKeyDown={(e) => {
						// Only the focused row itself: Alt+arrows in an input inside
						// it (or in a nested list's row) are not a move of this row.
						if (e.target !== e.currentTarget || !e.altKey) return;
						if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
						e.preventDefault();
						e.stopPropagation();
						const target = e.key === "ArrowUp" ? items[i - 1] : items[i + 1];
						if (!target) return;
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
