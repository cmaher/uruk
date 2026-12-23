// @vitest-environment happy-dom
import {
	act,
	fireEvent,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { invalidateForChange } from "../api/queries.js";
import { errorResponse, fakeApi, renderAt } from "../test/harness.js";
import { ProjectsPage } from "./ProjectsPage.js";

const ROUTES = [{ path: "/projects", element: <ProjectsPage /> }];
const UR = {
	key: "ur",
	name: "uruk",
	root_dir: "/src/uruk",
	brain: null,
	brain_section: null,
	brain_dir: null,
	created_at: null,
	updated_at: null,
	archived_at: null,
};
const OLD = {
	...UR,
	key: "old",
	name: "attic",
	root_dir: null,
	archived_at: "2026-01-01T00:00:00.000Z",
};
const COUNTS = {
	key: "old",
	tickets: 3,
	edges: 2,
	activities: 5,
	meta: 1,
	aliases: 0,
	repos: 1,
	unparented: 1,
	features: 2,
	roadmaps: 1,
	ideas: 4,
};

function api(extra: Record<string, () => unknown> = {}) {
	return fakeApi({
		"GET /api/projects": () => [UR],
		"GET /api/projects/ur/repos": () => [
			{ project: "ur", name: "web", path: "web" },
		],
		...extra,
	});
}

/** ur active, old archived; `deleted` flips once DELETE succeeds. */
function withArchived(extra: Record<string, () => unknown> = {}) {
	let deleted = false;
	const fake = api({
		"GET /api/projects": () => (deleted ? [UR] : [UR, OLD]),
		"GET /api/projects/old/repos": () =>
			deleted
				? errorResponse(404, "not_found", "no project old")
				: [{ project: "old", name: "x", path: "x" }],
		"GET /api/projects/old/deletion": () =>
			deleted ? errorResponse(404, "not_found", "no project old") : COUNTS,
		"DELETE /api/projects/old": () => {
			deleted = true;
			return COUNTS;
		},
		...extra,
	});
	return {
		...fake,
		/** Another tab deleted it. */
		deleteElsewhere: () => {
			deleted = true;
		},
	};
}

describe("ProjectsPage", () => {
	it("warns that IDs change before renaming the key", async () => {
		const fake = api({
			"POST /api/projects/ur/rename": () => ({ ...UR, key: "uk" }),
		});
		renderAt(ROUTES, "/projects", fake.fetchImpl);
		fireEvent.click(await screen.findByRole("button", { name: "Rename key…" }));
		const dialog = screen.getByRole("dialog", { name: "Rename project ur" });
		const rename = within(dialog).getByRole("button", { name: "Rename" });
		expect(rename.hasAttribute("disabled")).toBe(true);
		fireEvent.change(within(dialog).getByRole("textbox", { name: "new key" }), {
			target: { value: "uk" },
		});
		expect(within(dialog).getByRole("alert").textContent).toBe(
			"Every ticket ID changes from ur-N to uk-N. Old IDs keep working as aliases.",
		);
		expect(fake.mutations()).toEqual([]);
		fireEvent.click(rename);
		await waitFor(() =>
			expect(fake.mutations()[0]?.body).toEqual({ new_key: "uk" }),
		);
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	});

	it("lists archived projects in a collapsed section below, with a count", async () => {
		renderAt(ROUTES, "/projects", withArchived().fetchImpl);
		await screen.findByText("attic");
		const summary = screen.getByText("Archived (1)");
		const details = summary.closest("details") as HTMLDetailsElement;
		expect(details.open).toBe(false);
		expect(details.textContent).toContain("attic");
		expect(details.textContent).not.toContain("uruk");
		// Active cards come first, outside the section.
		const order = [...document.querySelectorAll(".card")].map(
			(c) => c.querySelector(".badge")?.textContent,
		);
		expect(order).toEqual(["ur", "old"]);
		fireEvent.click(summary);
		expect(details.open).toBe(true);
	});

	it("archives and unarchives through the project update route", async () => {
		const fake = withArchived({
			"PATCH /api/projects/ur": () => ({ ...UR, archived_at: OLD.archived_at }),
			"PATCH /api/projects/old": () => ({ ...OLD, archived_at: null }),
		});
		renderAt(ROUTES, "/projects", fake.fetchImpl);
		fireEvent.click(await screen.findByRole("button", { name: "Archive" }));
		fireEvent.click(screen.getByRole("button", { name: "Unarchive" }));
		await waitFor(() =>
			expect(fake.mutations().map((m) => [m.method, m.path, m.body])).toEqual([
				["PATCH", "/api/projects/ur", { archived: true }],
				["PATCH", "/api/projects/old", { archived: false }],
			]),
		);
		// Only archived projects can be deleted.
		expect(screen.getAllByRole("button", { name: "Delete…" })).toHaveLength(1);
	});

	it("deletes an archived project only after its key is typed, showing the counts", async () => {
		const fake = withArchived();
		const view = renderAt(ROUTES, "/projects", fake.fetchImpl);
		fireEvent.click(await screen.findByRole("button", { name: "Delete…" }));
		const dialog = screen.getByRole("dialog", { name: "Delete project old" });
		const list = await within(dialog).findByRole("list", {
			name: "what is deleted",
		});
		expect(
			within(list)
				.getAllByRole("listitem")
				.map((li) => li.textContent),
		).toEqual([
			"3 tickets",
			"5 activities",
			"1 metadata entries",
			"2 links and blocks",
			"0 ID aliases",
			"1 repos (files on disk stay)",
			"1 children in other projects made top-level",
			"2 features made general",
			"1 roadmaps made general",
			"4 ideas made general",
		]);
		const del = within(dialog).getByRole("button", { name: "Delete" });
		const confirm = within(dialog).getByRole("textbox", {
			name: "type the project key to confirm",
		});
		expect(del.hasAttribute("disabled")).toBe(true);
		fireEvent.change(confirm, { target: { value: "ol" } });
		expect(del.hasAttribute("disabled")).toBe(true);
		fireEvent.change(confirm, { target: { value: "old" } });
		expect(del.hasAttribute("disabled")).toBe(false);
		expect(fake.mutations()).toEqual([]);
		fireEvent.click(del);
		await waitFor(() => expect(screen.queryByText("attic")).toBeNull());
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(fake.mutations().map((m) => `${m.method} ${m.path}`)).toEqual([
			"DELETE /api/projects/old",
		]);
		// The gone project's repos and counts were never refetched.
		expect(view.toasts()).toEqual([]);
	});

	it.each(["reset", "project"] as const)(
		"a project deleted in another tab (%s event) drops out without refetching its items",
		async (kind) => {
			const fake = withArchived();
			const view = renderAt(ROUTES, "/projects", fake.fetchImpl);
			fireEvent.click(await screen.findByRole("button", { name: "Delete…" }));
			await screen.findByRole("list", { name: "what is deleted" });
			await screen.findByRole("list", { name: "old repos" });
			const seen = fake.requests.length;
			fake.deleteElsewhere();
			await act(() => invalidateForChange(view.queryClient, kind, ["old"]));
			await waitFor(() => expect(screen.queryByText("attic")).toBeNull());
			expect(
				fake.requests.slice(seen).map((r) => `${r.method} ${r.path}`),
			).not.toContainEqual(expect.stringMatching(/\/api\/projects\/old\//));
			expect(view.toasts()).toEqual([]);
		},
	);

	it("orders cards by name, active and archived alike", async () => {
		const fake = withArchived({
			"GET /api/projects": () => [
				UR,
				{ ...UR, key: "ab", name: "Able" },
				OLD,
				{ ...OLD, key: "zz", name: "aardvark" },
			],
			"GET /api/projects/ab/repos": () => [],
			"GET /api/projects/zz/repos": () => [],
		});
		renderAt(ROUTES, "/projects", fake.fetchImpl);
		await screen.findByText("Able");
		const order = [...document.querySelectorAll(".card")].map(
			(c) => c.querySelector(".badge")?.textContent,
		);
		expect(order).toEqual(["ab", "ur", "zz", "old"]);
	});

	it("focuses the key field when the delete dialog opens, and Delete… after it closes", async () => {
		renderAt(ROUTES, "/projects", withArchived().fetchImpl);
		const opener = await screen.findByRole("button", { name: "Delete…" });
		fireEvent.click(opener);
		const dialog = screen.getByRole("dialog", { name: "Delete project old" });
		expect(document.activeElement).toBe(
			within(dialog).getByRole("textbox", {
				name: "type the project key to confirm",
			}),
		);
		fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(document.activeElement).toBe(opener);
	});

	it("creates a project with only the fields given", async () => {
		const fake = api({ "POST /api/projects": () => ({ ...UR, key: "gs" }) });
		renderAt(ROUTES, "/projects", fake.fetchImpl);
		await screen.findByText("uruk");
		fireEvent.change(screen.getByRole("textbox", { name: "new project key" }), {
			target: { value: "gs" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Create project" }));
		await waitFor(() =>
			expect(fake.mutations()[0]).toMatchObject({
				path: "/api/projects",
				body: { key: "gs" },
			}),
		);
	});

	it("adds and removes repos, toasting failures", async () => {
		const fake = api({
			"POST /api/projects/ur/repos": () =>
				errorResponse(409, "conflict", "repo api already exists"),
			"DELETE /api/projects/ur/repos/web": () => ({
				project: "ur",
				name: "web",
				path: "web",
			}),
		});
		const view = renderAt(ROUTES, "/projects", fake.fetchImpl);
		fireEvent.click(
			await screen.findByRole("button", { name: "remove repo web" }),
		);
		fireEvent.change(screen.getByRole("textbox", { name: "ur repo name" }), {
			target: { value: "api" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Add repo" }));
		await waitFor(() =>
			expect(view.toasts()).toEqual([
				"error[conflict]: repo api already exists",
			]),
		);
		expect(fake.mutations().map((m) => `${m.method} ${m.path}`)).toEqual([
			"DELETE /api/projects/ur/repos/web",
			"POST /api/projects/ur/repos",
		]);
		expect(fake.mutations()[1]?.body).toEqual({ name: "api" });
	});
});
