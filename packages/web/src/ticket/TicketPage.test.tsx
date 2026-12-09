// @vitest-environment happy-dom
import {
	act,
	fireEvent,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
	errorResponse,
	fakeApi,
	type Handler,
	renderAt,
	ticket,
} from "../test/harness.js";
import { TicketPage } from "./TicketPage.js";
import { ticketKey } from "./useTicketUpdate.js";

const ROUTES = [{ path: "/t/:ticketId", element: <TicketPage /> }];

function deferred() {
	let resolve!: (value: Response) => void;
	const promise = new Promise<Response>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

/** Handlers every detail page needs, plus `extra`. */
function api(
	detail: ReturnType<typeof ticket>,
	extra: Record<string, Handler> = {},
) {
	return fakeApi({
		[`GET /api/tickets/${detail.id}`]: () => detail,
		"GET /api/tickets": () => [],
		"GET /api/features": () => [],
		"GET /api/projects": () => [
			{ key: "ur", name: "uruk" },
			{ key: "gs", name: "gstation" },
		],
		[`GET /api/projects/${detail.project}/repos`]: () => [],
		...extra,
	});
}

describe("TicketPage", () => {
	it("redirects an alias URL to the canonical ID and caches under it", async () => {
		const detail = ticket("ur-1");
		const fake = api(detail, { "GET /api/tickets/old-7": () => detail });
		const { router, queryClient } = renderAt(
			ROUTES,
			"/t/old-7",
			fake.fetchImpl,
		);
		await waitFor(() => expect(router.state.location.pathname).toBe("/t/ur-1"));
		expect(router.state.historyAction).toBe("REPLACE");
		await screen.findByText("title of ur-1");
		expect(queryClient.getQueryData(ticketKey("ur-1"))).toMatchObject({
			id: "ur-1",
		});
	});

	it("rolls back a failed title edit and toasts the error", async () => {
		const fake = api(ticket("ur-1"), {
			"PATCH /api/tickets/ur-1": () =>
				errorResponse(400, "invalid_argument", "title too long"),
		});
		const view = renderAt(ROUTES, "/t/ur-1", fake.fetchImpl);
		fireEvent.click(await screen.findByRole("button", { name: "edit title" }));
		const input = screen.getByRole("textbox", { name: "title" });
		fireEvent.change(input, { target: { value: "new title" } });
		fireEvent.keyDown(input, { key: "Enter" });
		await waitFor(() =>
			expect(view.toasts()).toEqual([
				"error[invalid_argument]: title too long",
			]),
		);
		expect(screen.getByRole("button", { name: "edit title" }).textContent).toBe(
			"title of ur-1",
		);
		expect(fake.mutations()[0]?.body).toEqual({ title: "new title" });
	});

	it("asks before closing a ticket with open children, then sends force", async () => {
		const fake = api(
			ticket("ur-1", { children_total: 3, children_closed: 1 }),
			{
				"PATCH /api/tickets/ur-1": () => ticket("ur-1", { status: "closed" }),
			},
		);
		renderAt(ROUTES, "/t/ur-1", fake.fetchImpl);
		fireEvent.click(await screen.findByRole("button", { name: "Close" }));
		const dialog = screen.getByRole("dialog", { name: "Close ur-1?" });
		expect(dialog.textContent).toContain("2 child tickets are still open");
		expect(fake.mutations()).toEqual([]);
		fireEvent.click(
			within(dialog).getByRole("button", { name: "Close anyway" }),
		);
		await waitFor(() =>
			expect(fake.mutations()[0]?.body).toEqual({
				status: "closed",
				force: true,
			}),
		);
	});

	it("closes directly when no children are open", async () => {
		const fake = api(
			ticket("ur-1", { children_total: 1, children_closed: 1 }),
			{
				"PATCH /api/tickets/ur-1": () => ticket("ur-1", { status: "closed" }),
			},
		);
		renderAt(ROUTES, "/t/ur-1", fake.fetchImpl);
		fireEvent.click(await screen.findByRole("button", { name: "Close" }));
		expect(screen.queryByRole("dialog")).toBeNull();
		await waitFor(() =>
			expect(fake.mutations()[0]?.body).toEqual({ status: "closed" }),
		);
	});

	it("moves to another project and shows old→new IDs", async () => {
		const fake = api(ticket("ur-1"), {
			"POST /api/tickets/ur-1/move": () => ({
				moved: [
					{ from: "ur-1", to: "gs-5" },
					{ from: "ur-2", to: "gs-6" },
				],
			}),
		});
		renderAt(ROUTES, "/t/ur-1", fake.fetchImpl);
		fireEvent.click(
			await screen.findByRole("button", { name: "Move to project…" }),
		);
		const dialog = screen.getByRole("dialog");
		const select = within(dialog).getByRole("combobox", {
			name: "target project",
		});
		await within(dialog).findByRole("option", { name: "gs — gstation" });
		fireEvent.change(select, { target: { value: "gs" } });
		fireEvent.click(within(dialog).getByRole("checkbox"));
		fireEvent.click(within(dialog).getByRole("button", { name: "Move" }));
		const table = await screen.findByRole("table", { name: "moved IDs" });
		expect(fake.mutations()[0]?.body).toEqual({
			project: "gs",
			children: false,
		});
		const rows = within(table)
			.getAllByRole("row")
			.map((r) => r.textContent);
		expect(rows).toEqual(["ur-1→gs-5", "ur-2→gs-6"]);
		expect(
			screen.getByRole("link", { name: "Open gs-5" }).getAttribute("href"),
		).toBe("/t/gs-5");
	});

	it("ranks children optimistically and rolls back with a toast on error", async () => {
		const rank = deferred();
		const children = [
			ticket("ur-2", { parent: "ur-1", rank: "a0" }),
			ticket("ur-3", { parent: "ur-1", rank: "a1" }),
			ticket("ur-4", { parent: "ur-1", rank: "a2" }),
		];
		const fake = api(ticket("ur-1", { children_total: 3 }), {
			"GET /api/tickets": (req) =>
				req.search.get("parent") === "ur-1" ? children : [],
			"POST /api/tickets/ur-2/rank": () => rank.promise,
		});
		const view = renderAt(ROUTES, "/t/ur-1", fake.fetchImpl);
		const list = await screen.findByRole("list", { name: "children" });
		const order = () =>
			within(list)
				.getAllByRole("listitem")
				.map((li) => li.getAttribute("data-id"));
		await waitFor(() => expect(order()).toEqual(["ur-2", "ur-3", "ur-4"]));
		fireEvent.keyDown(within(list).getAllByRole("listitem")[0] as HTMLElement, {
			key: "ArrowDown",
			altKey: true,
		});
		await waitFor(() => expect(order()).toEqual(["ur-3", "ur-2", "ur-4"]));
		expect(fake.mutations()[0]?.body).toEqual({ after: "ur-3" });
		await act(async () => {
			rank.resolve(errorResponse(409, "conflict", "rank clash"));
		});
		await waitFor(() => expect(order()).toEqual(["ur-2", "ur-3", "ur-4"]));
		expect(view.toasts()).toEqual(["error[conflict]: rank clash"]);
	});
});
