// @vitest-environment happy-dom
import {
	createEvent,
	fireEvent,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Layout } from "../shell/Layout.js";
import {
	errorResponse,
	type FakeRequest,
	fakeApi,
	NOW,
	renderAt,
	ticket,
} from "../test/harness.js";
import { HomeRedirect, ViewPage } from "./ViewPage.js";

interface FakeView {
	id: string;
	name: string;
	query: string;
	columns: string[];
	rank: string;
	created_at: string;
	updated_at: string;
}

const mkView = (id: string, name: string, query: string, rank: string) => ({
	id,
	name,
	query,
	columns: [],
	rank,
	created_at: NOW,
	updated_at: NOW,
});

/** A views server: list/get/create/update/delete/rank over an in-memory list. */
function setup(path = "/", failSave = false) {
	const views: FakeView[] = [
		mkView("V-1", "Open", "status:open,in_progress", "a1"),
		mkView("V-2", "Ready", "is:ready", "a0"),
	];
	let seq = 3;
	const byRef = (req: FakeRequest) =>
		views.find((v) => req.path.endsWith(`/${v.id}`)) as FakeView;
	const handlers: Record<string, (req: FakeRequest) => unknown> = {
		"GET /api/events": () => new Response(new ReadableStream()),
		"GET /api/settings": () => ({ theme: null }),
		"GET /api/projects": () => [
			{ key: "ur", name: "uruk" },
			{ key: "gs", name: "gstation" },
			{ key: "old", name: "attic", archived_at: "2026-01-01T00:00:00.000Z" },
		],
		"GET /api/features": () => [],
		"GET /api/tickets/query": () => ({ tickets: [ticket("ur-1")], total: 1 }),
		"GET /api/views": () => views,
		"POST /api/views": (req) => {
			const body = req.body as {
				name: string;
				query: string;
				columns?: string[];
			};
			const v = {
				...mkView(`V-${seq++}`, body.name, body.query, "b0"),
				columns: body.columns ?? [],
			};
			views.push(v);
			return v;
		},
	};
	for (const id of ["V-1", "V-2", "V-3"]) {
		handlers[`GET /api/views/${id}`] = (req) =>
			byRef(req) ?? errorResponse(404, "not_found", "no view");
		handlers[`PATCH /api/views/${id}`] = (req) => {
			if (failSave) return errorResponse(400, "invalid_argument", "nope");
			const v = byRef(req);
			Object.assign(v, req.body);
			return v;
		};
		handlers[`DELETE /api/views/${id}`] = (req) => {
			const v = byRef(req);
			views.splice(views.indexOf(v), 1);
			return v;
		};
		handlers[`POST /api/views/${id}/rank`] = (req) => {
			const v = views.find((x) => req.path === `/api/views/${x.id}/rank`);
			if (!v) return errorResponse(404, "not_found", "no view");
			v.rank = "before" in (req.body as object) ? "0" : "z";
			return v;
		};
	}
	const fake = fakeApi(handlers);
	const routes = [
		{
			path: "/",
			element: <Layout />,
			children: [
				{ index: true, element: <HomeRedirect /> },
				{ path: "v/:viewId", element: <ViewPage /> },
			],
		},
	];
	return { ...fake, ...renderAt(routes, path, fake.fetchImpl), views };
}

const tabs = () =>
	within(screen.getByRole("tablist"))
		.getAllByRole("tab")
		.map((t) => t.textContent);
const queries = (requests: FakeRequest[]) =>
	requests
		.filter((r) => r.path === "/api/tickets/query")
		.map((r) => r.search.get("q"));
const projectSelect = () =>
	screen.getByRole("combobox", { name: "project" }) as HTMLSelectElement;

describe("view tabs", () => {
	it("home redirects to the first view by rank; tabs are in rank order", async () => {
		const { router } = setup();
		await waitFor(() => expect(router.state.location.pathname).toBe("/v/V-2"));
		await waitFor(() => expect(tabs()).toEqual(["Ready", "Open"]));
	});

	it("1–9 switch tabs through the shortcut registry", async () => {
		const { router } = setup("/v/V-2");
		await waitFor(() => expect(tabs()).toHaveLength(2));
		fireEvent.keyDown(document.body, { key: "2" });
		expect(router.state.location.pathname).toBe("/v/V-1");
		fireEvent.keyDown(document.body, { key: "1" });
		expect(router.state.location.pathname).toBe("/v/V-2");
	});

	it("the project switcher still shows an archived project the query names", async () => {
		setup("/v/V-1");
		await waitFor(() => expect(projectSelect().disabled).toBe(false));
		await waitFor(() => screen.getByRole("option", { name: "gstation · gs" }));
		const query = screen.getByRole("textbox", { name: "query" });
		fireEvent.change(query, { target: { value: "project:old" } });
		fireEvent.keyDown(query, { key: "Enter" });
		await waitFor(() => expect(projectSelect().value).toBe("old"));
		expect(Array.from(projectSelect().options).map((o) => o.text)).toEqual([
			"All projects",
			"attic · old",
			"gstation · gs",
			"uruk · ur",
		]);
	});

	it("the project switcher rewrites the tab's project term; Save persists it and clears the dot", async () => {
		const { requests, mutations, views, queryClient } = setup("/v/V-1");
		await waitFor(() => expect(projectSelect().disabled).toBe(false));
		await waitFor(() => screen.getByRole("option", { name: "gstation · gs" }));
		// By name, not by the API's key order (ur, gs).
		expect(Array.from(projectSelect().options).map((o) => o.text)).toEqual([
			"All projects",
			"gstation · gs",
			"uruk · ur",
		]);
		fireEvent.change(projectSelect(), { target: { value: "gs" } });
		await waitFor(() =>
			expect(queries(requests)).toContain("status:open,in_progress project:gs"),
		);
		expect(screen.getByRole("img", { name: "modified" })).toBeTruthy();
		expect(projectSelect().value).toBe("gs");
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(mutations()).toEqual([
				expect.objectContaining({
					method: "PATCH",
					path: "/api/views/V-1",
					body: {
						query: "status:open,in_progress project:gs",
						columns: ["id", "title", "status", "type", "priority", "updated"],
					},
				}),
			]),
		);
		await waitFor(() =>
			expect(screen.queryByRole("img", { name: "modified" })).toBeNull(),
		);
		// Saved: the tab follows the server again (e.g. an edit from another device).
		const v1 = views.find((v) => v.id === "V-1");
		if (v1) v1.query = "is:blocked";
		void queryClient.invalidateQueries();
		await waitFor(() => expect(queries(requests).at(-1)).toBe("is:blocked"));
		expect(screen.queryByRole("img", { name: "modified" })).toBeNull();
	});

	it("columns chosen in the picker are saved into the view", async () => {
		const { mutations } = setup("/v/V-2");
		await waitFor(() => screen.getByRole("checkbox", { name: "Repo" }));
		fireEvent.click(screen.getByRole("checkbox", { name: "Repo" }));
		expect(screen.getByRole("img", { name: "modified" })).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(mutations()).toEqual([
				expect.objectContaining({
					path: "/api/views/V-2",
					body: {
						query: "is:ready",
						columns: [
							"id",
							"title",
							"status",
							"type",
							"priority",
							"repo",
							"updated",
						],
					},
				}),
			]),
		);
	});

	it("a failed save keeps the working state; Revert drops it", async () => {
		const { requests, toasts } = setup("/v/V-1", true);
		await waitFor(() => screen.getByRole("option", { name: "uruk · ur" }));
		fireEvent.change(projectSelect(), { target: { value: "ur" } });
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(toasts()).toEqual(["error[invalid_argument]: nope"]),
		);
		expect(screen.getByRole("img", { name: "modified" })).toBeTruthy();
		expect(projectSelect().value).toBe("ur");
		// Working state survives a tab switch.
		fireEvent.keyDown(document.body, { key: "1" });
		fireEvent.keyDown(document.body, { key: "2" });
		await screen.findByRole("tab", { name: /Open/, selected: true });
		await waitFor(() => expect(projectSelect().value).toBe("ur"));
		fireEvent.click(await screen.findByRole("button", { name: "Revert" }));
		await waitFor(() =>
			expect(screen.queryByRole("img", { name: "modified" })).toBeNull(),
		);
		expect(projectSelect().value).toBe("");
		await waitFor(() =>
			expect(queries(requests).at(-1)).toBe("status:open,in_progress"),
		);
	});

	it("Save as creates a view from the working state and leaves the original saved", async () => {
		const { router, mutations } = setup("/v/V-1");
		await waitFor(() => screen.getByRole("option", { name: "uruk · ur" }));
		fireEvent.change(projectSelect(), { target: { value: "ur" } });
		fireEvent.click(screen.getByRole("button", { name: "Save as…" }));
		const name = screen.getByRole("textbox", { name: "view name" });
		fireEvent.change(name, { target: { value: "Mine" } });
		fireEvent.keyDown(name, { key: "Enter" });
		await waitFor(() => expect(router.state.location.pathname).toBe("/v/V-3"));
		expect(mutations()).toEqual([
			expect.objectContaining({
				method: "POST",
				path: "/api/views",
				body: {
					name: "Mine",
					query: "status:open,in_progress project:ur",
					columns: ["id", "title", "status", "type", "priority", "updated"],
				},
			}),
		]);
		await waitFor(() => expect(tabs()).toEqual(["Ready", "Open", "Mine"]));
		expect(screen.queryByRole("img", { name: "modified" })).toBeNull();
	});

	it("+ creates a view and opens it; rename and delete (confirmed) the active tab", async () => {
		const { router, mutations, toasts } = setup("/v/V-1");
		await waitFor(() => expect(tabs()).toHaveLength(2));
		fireEvent.click(screen.getByRole("button", { name: "new view" }));
		fireEvent.change(screen.getByRole("textbox", { name: "view name" }), {
			target: { value: "Bugs" },
		});
		fireEvent.click(
			within(screen.getByRole("dialog", { name: "New view" })).getByRole(
				"button",
				{ name: "Create" },
			),
		);
		await waitFor(() => expect(router.state.location.pathname).toBe("/v/V-3"));
		expect(mutations().at(-1)?.body).toEqual({
			name: "Bugs",
			query: "status:open,in_progress,in_review,to_verify",
		});

		// The menu acts on the active tab: wait until the new view is it.
		await screen.findByRole("tab", { name: "Bugs", selected: true });
		const menu = screen.getByText("⋯").closest("details");
		if (!menu) throw new Error("no view menu");
		menu.open = true;
		fireEvent.click(screen.getByRole("button", { name: "Rename…" }));
		expect(menu.open).toBe(false);
		const name = await screen.findByRole("textbox", { name: "view name" });
		await waitFor(() => expect((name as HTMLInputElement).value).toBe("Bugs"));
		fireEvent.change(name, { target: { value: "Defects" } });
		fireEvent.click(screen.getByRole("button", { name: "Rename" }));
		await screen.findByRole("tab", { name: "Defects", selected: true });
		expect(mutations().at(-1)).toMatchObject({
			method: "PATCH",
			path: "/api/views/V-3",
			body: { name: "Defects" },
		});

		fireEvent.click(screen.getByRole("button", { name: "Delete…" }));
		// Nothing is deleted until the confirm.
		await screen.findByRole("dialog", { name: "Delete view Defects?" });
		expect(mutations().at(-1)?.method).toBe("PATCH");
		fireEvent.click(screen.getByRole("button", { name: "Delete" }));
		await waitFor(() => expect(router.state.location.pathname).toBe("/v/V-2"));
		expect(mutations().at(-1)).toMatchObject({
			method: "DELETE",
			path: "/api/views/V-3",
		});
		await waitFor(() => expect(tabs()).toEqual(["Ready", "Open"]));
		// Leaving before the delete: the deleted view is never refetched.
		await new Promise((r) => setTimeout(r, 50));
		expect(toasts()).toEqual([]);
	});

	it("dragging a tab onto another persists the rank", async () => {
		const { mutations } = setup("/v/V-1");
		await waitFor(() => expect(tabs()).toEqual(["Ready", "Open"]));
		const [ready, open] = within(screen.getByRole("tablist")).getAllByRole(
			"tab",
		) as [HTMLElement, HTMLElement];
		const data = new Map<string, string>();
		const dataTransfer = {
			setData: (k: string, v: string) => data.set(k, v),
			getData: (k: string) => data.get(k) ?? "",
			effectAllowed: "",
		};
		fireEvent(open, createEvent.dragStart(open, { dataTransfer }));
		fireEvent(ready, createEvent.drop(ready, { dataTransfer }));
		await waitFor(() =>
			expect(mutations()).toEqual([
				expect.objectContaining({
					method: "POST",
					path: "/api/views/V-1/rank",
					body: { before: "V-2" },
				}),
			]),
		);
		await waitFor(() => expect(tabs()).toEqual(["Open", "Ready"]));
	});
});
