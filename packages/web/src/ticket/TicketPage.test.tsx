// @vitest-environment happy-dom
import {
	act,
	cleanup,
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
			{ key: "old", name: "attic", archived_at: "2026-01-01T00:00:00.000Z" },
		],
		[`GET /api/projects/${detail.project}/repos`]: () => [],
		...extra,
	});
}

describe("TicketPage", () => {
	it("shows Held by only for a claimed ticket", async () => {
		const claim = {
			session: 3,
			name: "claude@box#3",
			harness: "claude",
			host: "box",
			last_seen_at: new Date().toISOString(),
			stale: false,
			worker: {
				name: "w3",
				agent_type: "Explore",
				last_seen_at: new Date().toISOString(),
				quiet: true,
			},
		};
		const held = ticket("ur-1", { claim });
		renderAt(ROUTES, "/t/ur-1", api(held).fetchImpl);
		const line = await screen.findByLabelText("held by");
		expect(line.textContent).toContain("claude@box#3 · last seen 0m ago");
		expect(line.textContent).toContain(
			"worker w3 (Explore, quiet, active 0m ago)",
		);
		cleanup();
		const free = ticket("ur-2");
		renderAt(ROUTES, "/t/ur-2", api(free).fetchImpl);
		await screen.findByText("title of ur-2");
		expect(screen.queryByLabelText("held by")).toBeNull();
	});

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

	it("keeps activity line breaks, monospace only for multi-line messages", async () => {
		const detail = ticket("ur-1", {
			activities: [
				{ timestamp: "2026-01-01T00:00:00Z", author: "a", message: "one line" },
				{
					timestamp: "2026-01-02T00:00:00Z",
					author: "b",
					message: "line 1\nline 2",
				},
			],
		});
		renderAt(ROUTES, "/t/ur-1", api(detail).fetchImpl);
		const multi = await screen.findByText(/line 1/);
		expect(multi.textContent).toBe("line 1\nline 2");
		expect(multi.className).toContain("whitespace-pre-wrap");
		expect(multi.className).toContain("font-mono");
		expect(screen.getByText("one line").className).not.toContain("font-mono");
	});

	it("keeps a failed title edit open with the draft, rolls the title back, and toasts", async () => {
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
		await waitFor(() =>
			expect(
				screen.getByRole("textbox", { name: "title" }).hasAttribute("readonly"),
			).toBe(false),
		);
		expect(
			(screen.getByRole("textbox", { name: "title" }) as HTMLInputElement)
				.value,
		).toBe("new title");
		expect(fake.mutations()[0]?.body).toEqual({ title: "new title" });
		fireEvent.keyDown(screen.getByRole("textbox", { name: "title" }), {
			key: "Escape",
		});
		expect(screen.getByRole("button", { name: "edit title" }).textContent).toBe(
			"title of ur-1",
		);
	});

	it("closes the title editor once the save succeeds", async () => {
		const fake = api(ticket("ur-1"), {
			"PATCH /api/tickets/ur-1": () => ticket("ur-1", { title: "new title" }),
		});
		renderAt(ROUTES, "/t/ur-1", fake.fetchImpl);
		fireEvent.click(await screen.findByRole("button", { name: "edit title" }));
		const input = screen.getByRole("textbox", { name: "title" });
		fireEvent.change(input, { target: { value: "new title" } });
		fireEvent.keyDown(input, { key: "Enter" });
		await screen.findByRole("button", { name: "edit title" });
	});

	it("keeps the description editor open with the draft when saving fails", async () => {
		const fake = api(ticket("ur-1", { body: "old" }), {
			"PATCH /api/tickets/ur-1": () =>
				errorResponse(409, "conflict", "changed meanwhile"),
		});
		const view = renderAt(ROUTES, "/t/ur-1", fake.fetchImpl);
		fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
		fireEvent.change(screen.getByRole("textbox", { name: "description" }), {
			target: { value: "my long draft" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(view.toasts()).toEqual(["error[conflict]: changed meanwhile"]),
		);
		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
			).toBe(false),
		);
		expect(
			(
				screen.getByRole("textbox", {
					name: "description",
				}) as HTMLTextAreaElement
			).value,
		).toBe("my long draft");
	});

	it("shows an amber status select for to_verify and offers it in the picker", async () => {
		const fake = api(ticket("ur-1", { status: "to_verify" }), {
			"PATCH /api/tickets/ur-1": () => ticket("ur-1", { status: "to_verify" }),
		});
		renderAt(ROUTES, "/t/ur-1", fake.fetchImpl);
		const picker = (await screen.findByRole("combobox", {
			name: "status",
		})) as HTMLSelectElement;
		expect(picker.value).toBe("to_verify");
		expect(picker.className).toContain("select-warning");
		fireEvent.change(picker, { target: { value: "open" } });
		fireEvent.change(picker, { target: { value: "to_verify" } });
		await waitFor(() =>
			expect(fake.mutations().at(-1)?.body).toEqual({ status: "to_verify" }),
		);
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

	it("moves to another project and shows old→new IDs on the new ID's page", async () => {
		let movedAway = false;
		const fake = api(ticket("ur-1"), {
			// Like the server: after the move the old ID is an alias of the new one.
			"GET /api/tickets/ur-1": () =>
				movedAway ? ticket("gs-5") : ticket("ur-1"),
			"GET /api/tickets/gs-5": () => ticket("gs-5"),
			"GET /api/projects/gs/repos": () => [],
			"POST /api/tickets/ur-1/move": () => {
				movedAway = true;
				return {
					moved: [
						{ from: "ur-1", to: "gs-5" },
						{ from: "ur-2", to: "gs-6" },
					],
				};
			},
		});
		const { router } = renderAt(ROUTES, "/t/ur-1", fake.fetchImpl);
		fireEvent.click(
			await screen.findByRole("button", { name: "Move to project…" }),
		);
		const dialog = screen.getByRole("dialog");
		const select = within(dialog).getByRole("combobox", {
			name: "target project",
		});
		await within(dialog).findByRole("option", { name: "gstation · gs" });
		// Not the ticket's own project, nor an archived one.
		expect(
			within(dialog)
				.getAllByRole("option")
				.map((o) => o.textContent),
		).toEqual(["Choose a project…", "gstation · gs"]);
		fireEvent.change(select, { target: { value: "gs" } });
		fireEvent.click(within(dialog).getByRole("checkbox"));
		fireEvent.click(within(dialog).getByRole("button", { name: "Move" }));
		await waitFor(() => expect(router.state.location.pathname).toBe("/t/gs-5"));
		await screen.findByText("title of gs-5");
		const table = screen.getByRole("table", { name: "moved IDs" });
		expect(fake.mutations()[0]?.body).toEqual({
			project: "gs",
			children: false,
		});
		const rows = within(table)
			.getAllByRole("row")
			.map((r) => r.textContent);
		expect(rows).toEqual(["ur-1→gs-5", "ur-2→gs-6"]);
		const moved = screen.getByRole("dialog", { name: "Moved" });
		fireEvent.click(within(moved).getByRole("button", { name: "Close" }));
		expect(screen.queryByRole("table", { name: "moved IDs" })).toBeNull();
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
