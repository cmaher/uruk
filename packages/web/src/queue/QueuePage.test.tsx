// @vitest-environment happy-dom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { errorResponse, fakeApi, renderAt } from "../test/harness.js";
import { moveItem, parseIds, QueuePage } from "./QueuePage.js";

const ROUTES = [
	{ path: "/queue", element: <QueuePage /> },
	{ path: "/queue/:name", element: <QueuePage /> },
];

const zero = {
	ready: 0,
	blocked: 0,
	in_progress: 0,
	in_review: 0,
	stale: 0,
	to_verify: 0,
};
const item = (id: string, position: number, extra = {}) => ({
	id,
	title: `title ${id}`,
	status: "open",
	position,
	project: "ur",
	counts: { ...zero, ready: 2, blocked: 1 },
	...extra,
});

function dataTransfer() {
	const data = new Map<string, string>();
	return {
		effectAllowed: "",
		setData: (k: string, v: string) => data.set(k, v),
		getData: (k: string) => data.get(k) ?? "",
	};
}

function api(extra: Parameters<typeof fakeApi>[0] = {}) {
	return fakeApi({
		"GET /api/queues": () => [{ name: "main", items: 2 }],
		"GET /api/queues/main": (req) =>
			req.search.get("all") === "true"
				? [
						item("ur-1", 1),
						item("ur-2", 2),
						item("ur-3", 3, { status: "closed" }),
					]
				: [
						item("ur-1", 1),
						item("ur-2", 2, { counts: { ...zero, to_verify: 1 } }),
					],
		...extra,
	});
}

const ids = () =>
	within(screen.getByRole("list", { name: "queue items" }))
		.getAllByRole("link")
		.map((a) => a.textContent);

describe("QueuePage", () => {
	it("renders items in order with counts", async () => {
		renderAt(ROUTES, "/queue", api().fetchImpl);
		await screen.findByRole("list", { name: "queue items" });
		expect(ids()).toEqual(["ur-1", "ur-2"]);
		expect(screen.getByText("2 ready")).toBeTruthy();
		expect(screen.getByText("1 to verify")).toBeTruthy();
		expect(screen.queryByRole("combobox", { name: "queue" })).toBeNull();
	});

	it("shows the empty state", async () => {
		const { fetchImpl } = api({ "GET /api/queues/main": () => [] });
		renderAt(ROUTES, "/queue", fetchImpl);
		expect(await screen.findByText("Queue main is empty.")).toBeTruthy();
	});

	it("offers a picker when several queues exist", async () => {
		const { fetchImpl } = api({
			"GET /api/queues": () => [
				{ name: "main", items: 2 },
				{ name: "side", items: 1 },
			],
			"GET /api/queues/side": () => [item("ur-9", 1)],
		});
		renderAt(ROUTES, "/queue", fetchImpl);
		const picker = await screen.findByRole("combobox", { name: "queue" });
		fireEvent.change(picker, { target: { value: "side" } });
		await screen.findByRole("link", { name: "ur-9" });
	});

	it("drag reorders and sends the drop neighbour as anchor", async () => {
		const a = api({
			"POST /api/queues/main/items/ur-2/rank": () => [
				item("ur-2", 1),
				item("ur-1", 2),
			],
		});
		renderAt(ROUTES, "/queue", a.fetchImpl);
		await screen.findByRole("list", { name: "queue items" });
		const rows = document.querySelectorAll("li[data-id]");
		const dt = dataTransfer();
		fireEvent.dragStart(rows[1] as Element, { dataTransfer: dt });
		fireEvent.drop(rows[0] as Element, { dataTransfer: dt });
		await waitFor(() => expect(a.mutations()).toHaveLength(1));
		expect(a.mutations()[0]?.body).toEqual({ before: "ur-1" });
	});

	it("rolls the order back when the rank is refused", async () => {
		const a = api({
			"POST /api/queues/main/items/ur-2/rank": () =>
				errorResponse(409, "conflict", "nope"),
		});
		const { toasts } = renderAt(ROUTES, "/queue", a.fetchImpl);
		await screen.findByRole("list", { name: "queue items" });
		const rows = document.querySelectorAll("li[data-id]");
		const dt = dataTransfer();
		fireEvent.dragStart(rows[1] as Element, { dataTransfer: dt });
		fireEvent.drop(rows[0] as Element, { dataTransfer: dt });
		await waitFor(() => expect(toasts()).toHaveLength(1));
		expect(ids()).toEqual(["ur-1", "ur-2"]);
	});

	it("removes an item", async () => {
		const a = api({
			"DELETE /api/queues/main/items/ur-1": () => [item("ur-2", 1)],
		});
		renderAt(ROUTES, "/queue", a.fetchImpl);
		fireEvent.click(await screen.findByRole("button", { name: "remove ur-1" }));
		await waitFor(() => expect(a.mutations()).toHaveLength(1));
		expect(a.mutations()[0]?.path).toBe("/api/queues/main/items/ur-1");
	});

	it("adds tickets from space- or comma-separated IDs, toasting errors", async () => {
		let fail = false;
		const a = api({
			"POST /api/queues/main/items": () =>
				fail ? errorResponse(404, "not_found", "no ur-9") : [],
		});
		const { toasts } = renderAt(ROUTES, "/queue", a.fetchImpl);
		const box = await screen.findByRole("textbox", { name: "Add ticket" });
		fireEvent.change(box, { target: { value: "ur-5, ur-6 ur-7" } });
		fireEvent.submit(box);
		await waitFor(() => expect(a.mutations()).toHaveLength(1));
		expect(a.mutations()[0]?.body).toEqual({
			tickets: ["ur-5", "ur-6", "ur-7"],
		});
		fail = true;
		fireEvent.change(box, { target: { value: "ur-9" } });
		fireEvent.submit(box);
		await waitFor(() => expect(toasts()).toHaveLength(1));
		expect((box as HTMLInputElement).value).toBe("ur-9");
	});

	it("shows closed items on request", async () => {
		const a = api();
		renderAt(ROUTES, "/queue", a.fetchImpl);
		await screen.findByRole("list", { name: "queue items" });
		fireEvent.click(screen.getByRole("checkbox", { name: "Show closed" }));
		await waitFor(() => expect(ids()).toEqual(["ur-1", "ur-2", "ur-3"]));
	});

	it("refetches when the queue is invalidated", async () => {
		let rows = [item("ur-1", 1)];
		const a = api({ "GET /api/queues/main": () => rows });
		const { queryClient } = renderAt(ROUTES, "/queue", a.fetchImpl);
		await screen.findByRole("list", { name: "queue items" });
		rows = [item("ur-1", 1), item("ur-4", 2)];
		const { invalidateForChange } = await import("../api/queries.js");
		await invalidateForChange(queryClient, "queue", ["main"]);
		await waitFor(() => expect(ids()).toEqual(["ur-1", "ur-4"]));
		rows = [item("ur-4", 1)];
		await invalidateForChange(queryClient, "ticket", ["ur-1"]);
		await waitFor(() => expect(ids()).toEqual(["ur-4"]));
	});
});

describe("helpers", () => {
	it("moveItem places before/after the target and renumbers", () => {
		const list = [item("a", 1), item("b", 2), item("c", 3)];
		expect(moveItem(list, "c", "a", "before").map((i) => i.id)).toEqual([
			"c",
			"a",
			"b",
		]);
		expect(moveItem(list, "a", "b", "after").map((i) => i.position)).toEqual([
			1, 2, 3,
		]);
		expect(moveItem(list, "a", "zz", "after").map((i) => i.id)).toEqual([
			"a",
			"b",
			"c",
		]);
	});

	it("parseIds splits on spaces and commas", () => {
		expect(parseIds(" a,b  c,, d ")).toEqual(["a", "b", "c", "d"]);
	});
});
