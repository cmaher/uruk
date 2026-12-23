// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { fakeApi, NOW, renderAt } from "../test/harness.js";
import { FeaturePage } from "./FeaturePage.js";

const ROUTES = [{ path: "/features/:id", element: <FeaturePage /> }];

const feature = (id: string, project: string | null) => ({
	id,
	project,
	title: "Search",
	body: "",
	status: "planned",
	rank: "a0",
	created_at: NOW,
	updated_at: NOW,
	roadmap: null,
	ticket_counts: {},
});

const BASE = {
	"GET /api/projects": () => [],
	"GET /api/roadmaps": () => [],
	"GET /api/tickets": () => [],
};

it("replaces a retired ID with the current one", async () => {
	const fake = fakeApi({
		...BASE,
		"GET /api/features/F-3": () => feature("web-F1", "web"),
		"GET /api/features/web-F1": () => feature("web-F1", "web"),
	});
	const { router } = renderAt(ROUTES, "/features/F-3", fake.fetchImpl);
	await screen.findByText("web-F1");
	expect(router.state.location.pathname).toBe("/features/web-F1");
	expect(router.state.historyAction).toBe("REPLACE");
	const tickets = fake.requests.filter((r) => r.path === "/api/tickets");
	expect(tickets.map((r) => r.search.get("feature"))).toEqual(["web-F1"]);
});

it("moves to General and lands on the new ID", async () => {
	let current = feature("web-F1", "web");
	const fake = fakeApi({
		...BASE,
		"GET /api/features/web-F1": () => current,
		"GET /api/features/F-94": () => current,
		"PATCH /api/features/web-F1": () => {
			current = feature("F-94", null);
			return current;
		},
	});
	const { router, toasts } = renderAt(
		ROUTES,
		"/features/web-F1",
		fake.fetchImpl,
	);
	fireEvent.change(await screen.findByRole("combobox", { name: "project" }), {
		target: { value: "__general__" },
	});
	await screen.findByText("F-94");
	expect(router.state.location.pathname).toBe("/features/F-94");
	expect(fake.mutations()[0]?.body).toEqual({ project: null });
	await waitFor(() => expect(toasts()).toEqual(["web-F1 is now F-94"]));
});

it.each(["here", "by another client"])(
	"keeps unsaved text when the feature moves %s, and saves it to the moved feature",
	async (by) => {
		let current = feature("web-F1", "web");
		const moveAway = () => {
			current = feature("F-94", null);
			return current;
		};
		const fake = fakeApi({
			...BASE,
			"GET /api/features/web-F1": () => current,
			"GET /api/features/F-94": () => current,
			"PATCH /api/features/web-F1": moveAway,
			"PATCH /api/features/F-94": () => current,
		});
		const { router, queryClient } = renderAt(
			ROUTES,
			"/features/web-F1",
			fake.fetchImpl,
		);
		fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
		fireEvent.change(screen.getByRole("textbox", { name: "description" }), {
			target: { value: "half a thought" },
		});
		fireEvent.click(screen.getByRole("button", { name: "edit title" }));
		fireEvent.change(screen.getByRole("textbox", { name: "title" }), {
			target: { value: "Find" },
		});
		if (by === "here") {
			fireEvent.change(screen.getByRole("combobox", { name: "project" }), {
				target: { value: "__general__" },
			});
		} else {
			moveAway();
			await act(() => queryClient.invalidateQueries());
		}
		await screen.findByText("F-94");
		await waitFor(() =>
			expect(router.state.location.pathname).toBe("/features/F-94"),
		);
		expect(
			screen.getByRole<HTMLInputElement>("textbox", { name: "title" }).value,
		).toBe("Find");
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(fake.mutations().at(-1)).toMatchObject({
				path: "/api/features/F-94",
				body: { body: "half a thought" },
			}),
		);
	},
);
