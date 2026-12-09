// @vitest-environment happy-dom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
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
