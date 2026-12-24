// @vitest-environment happy-dom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { describe, expect, it } from "vitest";
import { moveRow, openRow } from "../shortcuts/rows.js";
import { useShortcuts } from "../shortcuts/useShortcuts.js";
import {
	errorResponse,
	type FakeRequest,
	fakeApi,
	renderAt,
	ticket,
} from "../test/harness.js";
import type { ViewColumn } from "../views/working.js";
import { TicketTable } from "./TicketTable.js";

function Harness({ pageSize }: { pageSize: number }) {
	const [query, setQuery] = useState("status:open");
	const [columns, setColumns] = useState<readonly ViewColumn[]>([
		"id",
		"title",
		"status",
		"priority",
	]);
	const navigate = useNavigate();
	useShortcuts({
		navigate: (to) => void navigate(to),
		openCreate: () => {},
		focusQuery: () => {},
		selectTab: () => {},
		moveRow,
		openRow,
		toggleHelp: () => {},
	});
	return (
		<>
			<code data-testid="query">{query}</code>
			<code data-testid="columns">{columns.join(",")}</code>
			<TicketTable
				query={query}
				columns={columns}
				onQueryChange={setQuery}
				onColumnsChange={setColumns}
				pageSize={pageSize}
			/>
		</>
	);
}

const ALL = [
	ticket("ur-1", { title: "epic", children_total: 2, children_closed: 1 }),
	ticket("ur-2", { title: "second" }),
	ticket("ur-3", { title: "third", status: "to_verify" }),
];
const KIDS = [
	ticket("ur-4", { title: "kid a", parent: "ur-1" }),
	ticket("ur-5", { title: "kid b", parent: "ur-1", status: "closed" }),
];

function setup(
	options: {
		pageSize?: number;
		patch?: (req: FakeRequest) => unknown;
		/** Holds back answers to queries with a sort: term until it resolves. */
		sortGate?: Promise<void>;
		move?: (req: FakeRequest) => unknown;
	} = {},
) {
	const fake = fakeApi({
		"GET /api/tickets/query": async (req) => {
			const q = req.search.get("q") ?? "";
			if (q.includes("sort:")) await options.sortGate;
			if (q.startsWith("parent:ur-1")) return { tickets: KIDS, total: 2 };
			const offset = Number(req.search.get("offset") ?? 0);
			const limit = Number(req.search.get("limit"));
			return { tickets: ALL.slice(offset, offset + limit), total: ALL.length };
		},
		"GET /api/projects": () => [
			{ key: "ur", name: "uruk" },
			{ key: "gs", name: "gstation" },
			{ key: "old", name: "attic", archived_at: "2026-01-01T00:00:00.000Z" },
		],
		"GET /api/features": () => [],
		...Object.fromEntries(
			ALL.flatMap((t) => [
				[
					`PATCH /api/tickets/${t.id}`,
					(req: FakeRequest) =>
						options.patch
							? options.patch(req)
							: { ...t, ...(req.body as object) },
				],
				[
					`POST /api/tickets/${t.id}/move`,
					(req: FakeRequest) =>
						options.move?.(req) ?? { moved: [{ from: t.id, to: "gs-1" }] },
				],
			]),
		),
	});
	const routes = [
		{ path: "/", element: <Harness pageSize={options.pageSize ?? 100} /> },
		{ path: "/t/:id", element: <p>detail</p> },
	];
	return { ...fake, ...renderAt(routes, "/", fake.fetchImpl) };
}

const rowTitles = () =>
	screen
		.getAllByRole("row")
		.slice(1)
		.map((r) =>
			within(r).getAllByRole("cell")[2]?.textContent?.replace(/^[▸▾]/, ""),
		);
const ticketQueries = (requests: FakeRequest[]) =>
	requests.filter((r) => r.path === "/api/tickets/query");

describe("TicketTable", () => {
	it("pages with Load more until total", async () => {
		const { requests } = setup({ pageSize: 2 });
		await waitFor(() =>
			expect(screen.getByTestId("count").textContent).toBe("2 of 3"),
		);
		fireEvent.click(screen.getByRole("button", { name: "Load more" }));
		await waitFor(() =>
			expect(screen.getByTestId("count").textContent).toBe("3 of 3"),
		);
		expect(
			ticketQueries(requests).map((r) => [
				r.search.get("limit"),
				r.search.get("offset"),
			]),
		).toEqual([
			["2", "0"],
			["2", "2"],
		]);
		expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
	});

	it("shows a loading state, not 0 of 0, while a new query is pending", async () => {
		let release = () => {};
		const sortGate = new Promise<void>((r) => {
			release = r;
		});
		setup({ sortGate });
		expect(screen.getByTestId("count").textContent).toBe("Loading…");
		await waitFor(() =>
			expect(screen.getByTestId("count").textContent).toBe("3 of 3"),
		);
		expect(screen.queryByRole("status", { name: "loading" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: /Prio/ }));
		await waitFor(() =>
			expect(screen.getByRole("status", { name: "loading" })).toBeTruthy(),
		);
		expect(screen.getByTestId("count").textContent).toBe("3 of 3");
		expect(rowTitles()).toHaveLength(3);
		release();
		await waitFor(() =>
			expect(screen.queryByRole("status", { name: "loading" })).toBeNull(),
		);
	});

	it("header sort writes sort: into the query (asc, desc, default)", async () => {
		const { requests } = setup();
		await waitFor(() => expect(rowTitles()).toHaveLength(3));
		const header = () => screen.getByRole("button", { name: /Prio/ });
		fireEvent.click(header());
		expect(screen.getByTestId("query").textContent).toBe(
			"status:open sort:priority",
		);
		await waitFor(() =>
			expect(header().closest("th")?.getAttribute("aria-sort")).toBe(
				"ascending",
			),
		);
		fireEvent.click(header());
		expect(screen.getByTestId("query").textContent).toBe(
			"status:open sort:-priority",
		);
		fireEvent.click(header());
		expect(screen.getByTestId("query").textContent).toBe("status:open");
		await waitFor(() =>
			expect(ticketQueries(requests).map((r) => r.search.get("q"))).toContain(
				"status:open sort:-priority",
			),
		);
		// ID has no sort field: no button.
		expect(screen.queryByRole("button", { name: "ID" })).toBeNull();
	});

	it("the column picker changes the columns", async () => {
		setup();
		await waitFor(() => expect(rowTitles()).toHaveLength(3));
		fireEvent.click(screen.getByRole("checkbox", { name: "Repo" }));
		expect(screen.getByTestId("columns").textContent).toBe(
			"id,title,status,priority,repo",
		);
		expect(screen.getByRole("columnheader", { name: "Repo" })).toBeTruthy();
		fireEvent.click(screen.getByRole("checkbox", { name: "Title" }));
		expect(screen.getByTestId("columns").textContent).toBe(
			"id,status,priority,repo",
		);
	});

	it("expands an epic's children lazily, under it", async () => {
		const { requests } = setup();
		await waitFor(() => expect(rowTitles()).toHaveLength(3));
		expect(
			ticketQueries(requests).some((r) =>
				r.search.get("q")?.startsWith("parent:"),
			),
		).toBe(false);
		fireEvent.click(screen.getByRole("button", { name: "expand ur-1" }));
		await waitFor(() =>
			expect(rowTitles()).toEqual([
				"epic",
				"kid a",
				"kid b",
				"second",
				"third",
			]),
		);
		expect(ticketQueries(requests).at(-1)?.search.get("q")).toBe(
			"parent:ur-1 status:all",
		);
		fireEvent.click(screen.getByRole("button", { name: "collapse ur-1" }));
		expect(rowTitles()).toEqual(["epic", "second", "third"]);
	});

	it("inline edits show at once and roll back with a toast on error", async () => {
		let release = () => {};
		const gate = new Promise<void>((r) => {
			release = r;
		});
		const { toasts, mutations, router } = setup({
			patch: () =>
				gate.then(() => errorResponse(409, "conflict", "has open children")),
		});
		await waitFor(() => expect(rowTitles()).toHaveLength(3));
		const status = () =>
			screen.getByRole("combobox", {
				name: "status of ur-2",
			}) as HTMLSelectElement;
		// Opening the select is not a row click.
		fireEvent.click(status());
		expect(router.state.location.pathname).toBe("/");
		fireEvent.change(status(), { target: { value: "closed" } });
		await waitFor(() => expect(status().value).toBe("closed"));
		release();
		await waitFor(() =>
			expect(toasts()).toEqual(["error[conflict]: has open children"]),
		);
		expect(status().value).toBe("open");
		expect(mutations()).toEqual([
			expect.objectContaining({
				method: "PATCH",
				path: "/api/tickets/ur-2",
				body: { status: "closed" },
			}),
		]);
	});

	it("marks a to_verify status select amber and can set to_verify", async () => {
		const { mutations } = setup();
		await waitFor(() => expect(rowTitles()).toHaveLength(3));
		const status = (id: string) =>
			screen.getByRole("combobox", {
				name: `status of ${id}`,
			}) as HTMLSelectElement;
		expect(status("ur-3").className).toContain("select-warning");
		expect(status("ur-2").className).not.toContain("select-warning");
		fireEvent.change(status("ur-2"), { target: { value: "to_verify" } });
		await waitFor(() =>
			expect(mutations()).toEqual([
				expect.objectContaining({
					path: "/api/tickets/ur-2",
					body: { status: "to_verify" },
				}),
			]),
		);
	});

	it("bulk set priority reports which tickets failed", async () => {
		const { toasts, mutations } = setup({
			patch: (req) =>
				req.path.endsWith("ur-3")
					? errorResponse(400, "invalid_argument", "bad")
					: ticket("ur-1"),
		});
		await waitFor(() => expect(rowTitles()).toHaveLength(3));
		fireEvent.click(screen.getByRole("checkbox", { name: "select ur-1" }));
		fireEvent.click(screen.getByRole("checkbox", { name: "select ur-3" }));
		const bar = screen.getByRole("toolbar", { name: "bulk actions" });
		expect(within(bar).getByText("2 selected")).toBeTruthy();
		fireEvent.change(
			within(bar).getByRole("combobox", { name: "set priority" }),
			{
				target: { value: "0" },
			},
		);
		await waitFor(() =>
			expect(toasts()).toEqual([
				"updated 1 ticket",
				"update failed for 1 of 2: ur-3 (error[invalid_argument]: bad)",
			]),
		);
		expect(mutations().map((m) => [m.path, m.body])).toEqual([
			["/api/tickets/ur-1", { priority: 0 }],
			["/api/tickets/ur-3", { priority: 0 }],
		]);
		await waitFor(() =>
			expect(
				screen.queryByRole("toolbar", { name: "bulk actions" }),
			).toBeNull(),
		);
	});

	it("bulk move to project asks first, then moves each ticket", async () => {
		const { mutations, toasts } = setup();
		await waitFor(() => expect(rowTitles()).toHaveLength(3));
		fireEvent.click(screen.getByRole("checkbox", { name: "select all" }));
		await waitFor(() => screen.getByRole("option", { name: "gstation · gs" }));
		const moveTo = screen.getByRole("combobox", {
			name: "move to project",
		}) as HTMLSelectElement;
		expect(Array.from(moveTo.options).map((o) => o.text)).toEqual([
			"Move to…",
			"gstation · gs",
			"uruk · ur",
		]);
		fireEvent.change(
			screen.getByRole("combobox", { name: "move to project" }),
			{
				target: { value: "gs" },
			},
		);
		expect(mutations()).toEqual([]);
		fireEvent.click(screen.getByRole("button", { name: "Move" }));
		await waitFor(() => expect(toasts()).toEqual(["moved 3 tickets"]));
		expect(mutations().map((m) => [m.path, m.body])).toEqual(
			["ur-1", "ur-2", "ur-3"].map((id) => [
				`/api/tickets/${id}/move`,
				{ project: "gs", children: true },
			]),
		);
	});

	it("j/k move the cursor and Enter opens the row; row click opens too", async () => {
		const { router } = setup();
		await waitFor(() => expect(rowTitles()).toHaveLength(3));
		const cursorTitle = () =>
			document.querySelector("[data-cursor='true']")?.querySelectorAll("td")[2]
				?.textContent;
		fireEvent.keyDown(document.body, { key: "j" });
		fireEvent.keyDown(document.body, { key: "j" });
		expect(cursorTitle()).toBe("second");
		fireEvent.keyDown(document.body, { key: "j" });
		fireEvent.keyDown(document.body, { key: "j" });
		expect(cursorTitle()).toBe("third");
		fireEvent.keyDown(document.body, { key: "k" });
		fireEvent.keyDown(document.body, { key: "Enter" });
		expect(router.state.location.pathname).toBe("/t/ur-2");
		await router.navigate("/");
		await waitFor(() => expect(rowTitles()).toHaveLength(3));
		fireEvent.click(screen.getByText("third"));
		expect(router.state.location.pathname).toBe("/t/ur-3");
	});

	it("after a mouse click focused a control, j then Enter opens the row", async () => {
		const { router } = setup();
		await waitFor(() => expect(rowTitles()).toHaveLength(3));
		// A click leaves focus on the sort button, as in a real browser.
		const sort = screen.getByRole("button", { name: /Prio/ });
		sort.focus();
		fireEvent.keyDown(sort, { key: "j" });
		fireEvent.keyDown(document.activeElement ?? document.body, {
			key: "Enter",
		});
		expect(router.state.location.pathname).toBe("/t/ur-1");
	});

	it("j/k work with a row checkbox focused", async () => {
		setup();
		await waitFor(() => expect(rowTitles()).toHaveLength(3));
		const box = screen.getByRole("checkbox", { name: "select ur-2" });
		box.focus();
		fireEvent.keyDown(box, { key: "j" });
		expect(
			document.querySelector("[data-cursor='true']")?.querySelectorAll("td")[2]
				?.textContent,
		).toContain("epic");
	});

	it("the column picker closes after a choice", async () => {
		setup();
		await waitFor(() => expect(rowTitles()).toHaveLength(3));
		const menu = screen.getByText("Columns").closest("details");
		if (!menu) throw new Error("no column menu");
		menu.open = true;
		fireEvent.click(screen.getByRole("checkbox", { name: "Repo" }));
		expect(menu.open).toBe(false);
	});

	it("moving one ticket says so in the singular", async () => {
		setup();
		await waitFor(() => expect(rowTitles()).toHaveLength(3));
		fireEvent.click(screen.getByRole("checkbox", { name: "select ur-2" }));
		await waitFor(() => screen.getByRole("option", { name: "gstation · gs" }));
		fireEvent.change(
			screen.getByRole("combobox", { name: "move to project" }),
			{
				target: { value: "gs" },
			},
		);
		expect(
			screen.getByRole("dialog", { name: "Move 1 ticket to gs?" }),
		).toBeTruthy();
	});

	it("Enter on a focused button activates it, not the cursor row", async () => {
		const { router } = setup();
		await waitFor(() => expect(rowTitles()).toHaveLength(3));
		fireEvent.keyDown(document.body, { key: "j" });
		const button = screen.getByRole("button", { name: "expand ur-1" });
		fireEvent.keyDown(button, { key: "Enter" });
		expect(router.state.location.pathname).toBe("/");
	});
});
