// @vitest-environment happy-dom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fakeApi, NOW, renderAt } from "../test/harness.js";
import { RoadmapsPage } from "./RoadmapsPage.js";

const ROUTES = [{ path: "/roadmaps", element: <RoadmapsPage /> }];

function roadmap(id: string, rank: string, parent: string | null = null) {
	return {
		id,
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
		expect(counts?.textContent).toBe("open 3in progress 0in review 0closed 1");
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
