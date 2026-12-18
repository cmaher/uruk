// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RankList } from "./RankList.js";

function dataTransfer() {
	const data = new Map<string, string>();
	return {
		effectAllowed: "",
		setData: (k: string, v: string) => data.set(k, v),
		getData: (k: string) => data.get(k) ?? "",
	};
}

function Nested({
	outer,
	inner,
}: {
	outer: (...a: unknown[]) => void;
	inner: (...a: unknown[]) => void;
}) {
	return (
		<RankList
			label="outer"
			items={[{ id: "R-1" }, { id: "R-2" }]}
			onMove={outer}
			render={(r) =>
				r.id === "R-1" ? (
					<RankList
						label="inner"
						items={[{ id: "F-1" }, { id: "F-2" }]}
						onMove={inner}
						render={(f) => f.id}
					/>
				) : (
					r.id
				)
			}
		/>
	);
}

afterEach(cleanup);

describe("RankList", () => {
	it("drags within the inner list without moving the outer row", () => {
		const outer = vi.fn();
		const inner = vi.fn();
		render(<Nested outer={outer} inner={inner} />);
		const dt = dataTransfer();
		const items = screen
			.getByRole("list", { name: "inner" })
			.querySelectorAll("li");
		fireEvent.dragStart(items[1] as Element, { dataTransfer: dt });
		fireEvent.drop(items[0] as Element, { dataTransfer: dt });
		expect(inner).toHaveBeenCalledWith("F-2", "F-1", "before");
		expect(outer).not.toHaveBeenCalled();
	});

	it("ignores a drop of an item from another list", () => {
		const outer = vi.fn();
		const inner = vi.fn();
		render(<Nested outer={outer} inner={inner} />);
		const dt = dataTransfer();
		const feature = screen
			.getByRole("list", { name: "inner" })
			.querySelector("li") as Element;
		fireEvent.dragStart(feature, { dataTransfer: dt });
		fireEvent.drop(document.querySelector('[data-id="R-2"]') as Element, {
			dataTransfer: dt,
		});
		expect(outer).not.toHaveBeenCalled();
	});

	it("moves with Alt+arrows only in the focused row's own list", () => {
		const outer = vi.fn();
		const inner = vi.fn();
		render(<Nested outer={outer} inner={inner} />);
		const feature = screen
			.getByRole("list", { name: "inner" })
			.querySelector("li") as Element;
		fireEvent.keyDown(feature, { key: "ArrowDown", altKey: true });
		expect(inner).toHaveBeenCalledWith("F-1", "F-2", "after");
		expect(outer).not.toHaveBeenCalled();
	});
	it("ignores Alt+arrows typed in an input inside a row", () => {
		const onMove = vi.fn();
		render(
			<RankList
				label="rows"
				items={[{ id: "a" }, { id: "b" }]}
				onMove={onMove}
				render={(r) => <input aria-label={`input ${r.id}`} />}
			/>,
		);
		fireEvent.keyDown(screen.getByRole("textbox", { name: "input a" }), {
			key: "ArrowDown",
			altKey: true,
		});
		expect(onMove).not.toHaveBeenCalled();
	});

	it("swallows Alt+arrows at the ends instead of letting them bubble", () => {
		const outside = vi.fn();
		const onMove = vi.fn();
		render(
			// biome-ignore lint/a11y/noStaticElementInteractions: test listener
			<div onKeyDown={outside}>
				<RankList
					label="rows"
					items={[{ id: "a" }, { id: "b" }]}
					onMove={onMove}
					render={(r) => r.id}
				/>
			</div>,
		);
		const rows = document.querySelectorAll("li");
		fireEvent.keyDown(rows[1] as Element, { key: "ArrowDown", altKey: true });
		fireEvent.keyDown(rows[0] as Element, { key: "ArrowUp", altKey: true });
		expect(onMove).not.toHaveBeenCalled();
		expect(outside).not.toHaveBeenCalled();
	});
});
