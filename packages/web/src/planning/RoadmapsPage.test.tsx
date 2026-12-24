// @vitest-environment happy-dom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { errorResponse, fakeApi, NOW, renderAt } from "../test/harness.js";
import { RoadmapsPage } from "./RoadmapsPage.js";

const ROUTES = [{ path: "/roadmaps", element: <RoadmapsPage /> }];

/** The project an ID names: `web-R1` → `web`, `R-1` → null. */
const projectOf = (id: string) => /^(.+)-[FR]\d+$/.exec(id)?.[1] ?? null;

function roadmap(id: string, rank: string, parent: string | null = null) {
	return {
		id,
		project: projectOf(id),
		title: `roadmap ${id}`,
		body: "",
		status: "planned",
		rank,
		created_at: NOW,
		updated_at: NOW,
		parent,
		feature_counts: {},
		ticket_counts: { open: 3, in_progress: 0, closed: 1 },
	};
}

function feature(id: string, rank: string, roadmapId: string | null) {
	return {
		id,
		project: projectOf(id),
		title: `feature ${id}`,
		body: "",
		status: "in_progress",
		rank,
		created_at: NOW,
		updated_at: NOW,
		roadmap: roadmapId,
		ticket_counts: { open: 1, in_progress: 1, closed: 2 },
	};
}

function api() {
	return fakeApi({
		"GET /api/roadmaps": () => [
			roadmap("R-2", "a1"),
			roadmap("R-1", "a0"),
			roadmap("R-3", "a0", "R-1"),
		],
		"GET /api/features": () => [
			feature("F-1", "a0", "R-1"),
			feature("F-2", "a0", null),
		],
		"POST /api/roadmaps/R-1/rank": () => roadmap("R-1", "a2"),
		"POST /api/features": () => feature("F-3", "a1", "R-2"),
	});
}

describe("RoadmapsPage", () => {
	it("shows the roadmap tree in rank order with features and progress from the rollups", async () => {
		const fake = api();
		renderAt(ROUTES, "/roadmaps", fake.fetchImpl);
		const top = await screen.findByRole("list", { name: "roadmaps" });
		const ids = within(top)
			.getAllByRole("listitem")
			.map((li) => li.getAttribute("data-id"))
			.filter((id) => id?.startsWith("R-"));
		expect(ids).toEqual(["R-1", "R-3", "R-2"]);
		expect(
			screen.getByRole("list", { name: "roadmaps under R-1" }),
		).toBeTruthy();
		const f1 = screen.getByRole("list", { name: "features in R-1" });
		expect(within(f1).getByTestId("progress").textContent).toBe("2/4 (50%)");
		expect(
			screen.getByRole("list", { name: "features in no roadmap" }),
		).toBeTruthy();
		const r1 = top.querySelector('[data-id="R-1"]') as HTMLElement;
		expect(within(r1).getAllByTestId("progress")[0]?.textContent).toBe(
			"1/4 (25%)",
		);
		// Per-status counts wrap on narrow screens rather than disappear.
		const counts = within(r1).getAllByTestId("counts")[0];
		expect(counts?.textContent).toBe(
			"open 3in progress 0in review 0to verify 0closed 1",
		);
		expect(counts?.className.split(" ")).not.toContain("hidden");
	});

	it("persists a rank move and creates features inline", async () => {
		const fake = api();
		renderAt(ROUTES, "/roadmaps", fake.fetchImpl);
		const top = await screen.findByRole("list", { name: "roadmaps" });
		fireEvent.keyDown(top.querySelector('[data-id="R-1"]') as HTMLElement, {
			key: "ArrowDown",
			altKey: true,
		});
		await waitFor(() =>
			expect(fake.mutations()[0]).toMatchObject({
				path: "/api/roadmaps/R-1/rank",
				body: { after: "R-2" },
			}),
		);
		fireEvent.change(
			screen.getByRole("textbox", { name: "New feature in R-2" }),
			{
				target: { value: "shiny" },
			},
		);
		fireEvent.submit(
			screen
				.getByRole("textbox", { name: "New feature in R-2" })
				.closest("form") as HTMLFormElement,
		);
		await waitFor(() =>
			expect(fake.mutations()[1]?.body).toEqual({
				title: "shiny",
				roadmap: "R-2",
			}),
		);
	});
});

const project = (key: string, archived_at: string | null = null) => ({
	key,
	name: key,
	root_dir: null,
	archived_at,
	created_at: NOW,
	updated_at: NOW,
});

/** web-R1 (with a general child R-2 holding web-R3 and web-F2), app-R1, and loose features. */
function mixed(extra: Parameters<typeof fakeApi>[0] = {}) {
	return fakeApi({
		"GET /api/projects": () => [
			project("web"),
			project("app"),
			project("gone", NOW),
		],
		"GET /api/roadmaps": () => [
			roadmap("web-R1", "a0"),
			roadmap("app-R1", "a1"),
			roadmap("web-R4", "a2"),
			roadmap("R-2", "a0", "web-R1"),
			roadmap("web-R3", "a0", "R-2"),
		],
		"GET /api/features": () => [
			feature("web-F1", "a0", "web-R1"),
			feature("web-F2", "a0", "R-2"),
			feature("F-9", "a1", "R-2"),
			feature("web-F5", "a2", "R-2"),
			feature("app-F1", "a0", null),
		],
		...extra,
	});
}

const rows = () =>
	[...document.querySelectorAll("[data-id]")].map((e) =>
		e.getAttribute("data-id"),
	);
const list = (name: string) => screen.findByRole("list", { name });
const select = (name: string) =>
	screen.getByRole<HTMLSelectElement>("combobox", { name });
const pick = (name: string, value: string) =>
	fireEvent.change(select(name), { target: { value } });
function add(name: string, value: string) {
	const box = screen.getByRole("textbox", { name });
	fireEvent.change(box, { target: { value } });
	fireEvent.submit(box.closest("form") as HTMLFormElement);
}

describe("RoadmapsPage project filter", () => {
	it("filters from the URL and lists items of hidden roadmaps at the top level", async () => {
		renderAt(ROUTES, "/roadmaps?project=web", mixed().fetchImpl);
		await list("roadmaps");
		expect(rows()).toEqual([
			"web-R1",
			"web-F1",
			"web-R4",
			"web-R3",
			"web-F2",
			"web-F5",
		]);
		expect(screen.getByText("roadmap R-2", { exact: false })).toBeTruthy();
		expect(
			(await list("roadmaps under R-2")).closest('[data-id="web-R1"]'),
		).toBeNull();
		await waitFor(() =>
			expect(select("filter by project").selectedOptions[0]?.text).toBe("web"),
		);
		const options = [...select("filter by project").options].map((o) => o.text);
		expect(options).toEqual(["All", "General", "app", "web"]);
	});

	it("keeps the choice in the history, so back undoes it", async () => {
		const { router } = renderAt(ROUTES, "/roadmaps", mixed().fetchImpl);
		await list("roadmaps");
		expect(rows()).toHaveLength(10);
		pick("filter by project", "__general__");
		await waitFor(() => expect(rows()).toEqual(["R-2", "F-9"]));
		expect(router.state.location.search).toBe("?general=true");
		await waitFor(() =>
			expect(select("filter by project").options).toHaveLength(4),
		);
		pick("filter by project", "app");
		await waitFor(() => expect(rows()).toEqual(["app-R1", "app-F1"]));
		expect(router.state.location.search).toBe("?project=app");
		await router.navigate(-1);
		await waitFor(() => expect(rows()).toEqual(["R-2", "F-9"]));
	});

	it("shows items whose roadmap is missing from the list", async () => {
		const fake = mixed({ "GET /api/roadmaps": () => [] });
		renderAt(ROUTES, "/roadmaps", fake.fetchImpl);
		await list("features in web-R1");
		expect(rows()).toHaveLength(5);
	});

	it.each([
		["?project=web", { title: "new", project: "web" }],
		["?general=true", { title: "new", project: null }],
		["", { title: "new" }],
	])("creates a roadmap in the filter's project (%s)", async (search, body) => {
		const fake = mixed({ "POST /api/roadmaps": () => roadmap("R-8", "a9") });
		renderAt(ROUTES, `/roadmaps${search}`, fake.fetchImpl);
		await list(search === "?general=true" ? "features in R-2" : "roadmaps");
		add("New roadmap", "new");
		await waitFor(() => expect(fake.mutations()[0]?.body).toEqual(body));
	});

	it("ranks past a hidden sibling at once, and only among siblings", async () => {
		const fake = mixed({
			"POST /api/roadmaps/web-R1/rank": () => new Promise(() => {}),
			"POST /api/features/web-F2/rank": () =>
				errorResponse(500, "internal", "no"),
		});
		renderAt(ROUTES, "/roadmaps?project=web", fake.fetchImpl);
		await list("roadmaps");
		const down = (id: string) =>
			fireEvent.keyDown(
				document.querySelector(`[data-id="${id}"]`) as HTMLElement,
				{ key: "ArrowDown", altKey: true },
			);
		down("web-R3"); // alone under R-2: nothing to rank against
		down("web-R1");
		await waitFor(() => expect(rows()[0]).toBe("web-R4"));
		expect(fake.mutations()).toMatchObject([
			{ path: "/api/roadmaps/web-R1/rank", body: { after: "web-R4" } },
		]);
		down("web-F2");
		await waitFor(() =>
			expect(fake.mutations()[1]).toMatchObject({ body: { after: "web-F5" } }),
		);
	});

	it("moves a feature or roadmap and says its new ID", async () => {
		let moved = false;
		const fake = mixed({
			"GET /api/features": () => [
				feature(moved ? "app-F2" : "web-F1", "a0", "web-R1"),
			],
			"PATCH /api/features/web-F1": () => {
				moved = true;
				return feature("app-F2", "a0", "web-R1");
			},
			"PATCH /api/roadmaps/web-R4": () => roadmap("R-7", "a2"),
		});
		const { toasts } = renderAt(
			ROUTES,
			"/roadmaps?project=web",
			fake.fetchImpl,
		);
		await list("features in web-R1");
		await waitFor(() =>
			expect(select("web-F1 project").options).toHaveLength(3),
		);
		pick("web-F1 project", "app");
		await waitFor(() => expect(toasts()).toEqual(["web-F1 is now app-F2"]));
		expect(rows()).not.toContain("web-F1");
		pick("web-R4 project", "__general__");
		await waitFor(() => expect(toasts()).toContain("web-R4 is now R-7"));
		expect(fake.mutations().map((m) => m.body)).toEqual([
			{ project: "app" },
			{ project: null },
		]);
	});
});
