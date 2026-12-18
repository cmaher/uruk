// @vitest-environment happy-dom
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
	errorResponse,
	fakeApi,
	type Handler,
	renderAt,
	ticket,
} from "../test/harness.js";
import { CreateDialog, LAST_PROJECT_KEY } from "./CreateDialog.js";

afterEach(() => localStorage.clear());

function setup(create: Handler, tickets: unknown[] = []) {
	let closed = 0;
	const fake = fakeApi({
		"GET /api/projects": () => [
			// API order differs from name order: the default is the first shown.
			{ key: "gs", name: "zeta station" },
			{ key: "ur", name: "uruk" },
			{ key: "old", name: "attic", archived_at: "2026-01-01T00:00:00.000Z" },
		],
		"GET /api/features": () => [],
		"GET /api/tickets": () => tickets,
		"GET /api/projects/ur/repos": () => [],
		"GET /api/projects/gs/repos": () => [
			{ project: "gs", name: "api", path: "api" },
		],
		"POST /api/tickets": create,
	});
	const routes = [
		{ path: "/", element: <CreateDialog onClose={() => closed++} /> },
		{ path: "/t/:id", element: <p>ticket page</p> },
	];
	const view = renderAt(routes, "/", fake.fetchImpl);
	return { ...view, fake, closed: () => closed };
}

const field = (name: string) =>
	screen.getByRole("textbox", { name }) as HTMLInputElement;

describe("CreateDialog", () => {
	it("defaults to the last-used project and creates with ⌘⏎, then opens the ticket", async () => {
		localStorage.setItem(LAST_PROJECT_KEY, "gs");
		const { fake, router, toasts, closed } = setup(() => ticket("gs-9"));
		const project = screen.getByRole("combobox", {
			name: "project",
		}) as HTMLSelectElement;
		await waitFor(() => expect(project.value).toBe("gs"));
		expect(Array.from(project.options).map((o) => o.text)).toEqual([
			"uruk · ur",
			"zeta station · gs",
		]);
		// The repo options load after the project: wait for the one to pick.
		await screen.findByRole("option", { name: "api" });
		fireEvent.change(screen.getByRole("combobox", { name: "repo" }), {
			target: { value: "api" },
		});
		fireEvent.change(field("title"), { target: { value: "Fix it" } });
		fireEvent.change(field("body"), { target: { value: "details" } });
		fireEvent.change(screen.getByRole("combobox", { name: "priority" }), {
			target: { value: "1" },
		});
		fireEvent.keyDown(field("title"), { key: "Enter", metaKey: true });
		await waitFor(() => expect(router.state.location.pathname).toBe("/t/gs-9"));
		expect(fake.mutations()[0]?.body).toEqual({
			project: "gs",
			title: "Fix it",
			body: "details",
			type: "task",
			priority: 1,
			repo: "api",
		});
		expect(toasts()).toEqual(["created gs-9"]);
		expect(closed()).toBe(1);
		expect(localStorage.getItem(LAST_PROJECT_KEY)).toBe("gs");
	});

	it("'create another' stays open, clears title and body, keeps the rest", async () => {
		let n = 0;
		const { fake, router, closed } = setup(() => ticket(`ur-${++n}`));
		await waitFor(() =>
			expect(
				(screen.getByRole("combobox", { name: "project" }) as HTMLSelectElement)
					.value,
			).toBe("ur"),
		);
		fireEvent.click(screen.getByRole("checkbox", { name: "Create another" }));
		fireEvent.change(screen.getByRole("combobox", { name: "type" }), {
			target: { value: "design" },
		});
		fireEvent.change(field("title"), { target: { value: "one" } });
		fireEvent.change(field("body"), { target: { value: "b" } });
		fireEvent.keyDown(field("body"), { key: "Enter", ctrlKey: true });
		await waitFor(() => expect(field("title").value).toBe(""));
		expect(field("body").value).toBe("");
		fireEvent.change(field("title"), { target: { value: "two" } });
		fireEvent.click(screen.getByRole("button", { name: "Create" }));
		await waitFor(() => expect(fake.mutations()).toHaveLength(2));
		expect(fake.mutations()[1]?.body).toEqual({
			project: "ur",
			title: "two",
			type: "design",
			priority: 2,
		});
		expect(router.state.location.pathname).toBe("/");
		expect(closed()).toBe(0);
	});

	it("never defaults to an archived project, even the last-used one", async () => {
		localStorage.setItem(LAST_PROJECT_KEY, "old");
		setup(() => ticket("ur-1"));
		const project = screen.getByRole("combobox", {
			name: "project",
		}) as HTMLSelectElement;
		await waitFor(() => expect(project.value).toBe("ur"));
	});

	it("keeps the dialog and every value when creating fails", async () => {
		const { toasts, closed, router } = setup(() =>
			errorResponse(400, "invalid_argument", "unknown parent ur-404"),
		);
		await waitFor(() =>
			expect(
				(screen.getByRole("combobox", { name: "project" }) as HTMLSelectElement)
					.value,
			).toBe("ur"),
		);
		fireEvent.change(field("title"), { target: { value: "keep me" } });
		fireEvent.change(field("body"), { target: { value: "and me" } });
		fireEvent.keyDown(field("title"), { key: "Enter", metaKey: true });
		await waitFor(() =>
			expect(toasts()).toEqual([
				"error[invalid_argument]: unknown parent ur-404",
			]),
		);
		expect(field("title").value).toBe("keep me");
		expect(field("body").value).toBe("and me");
		expect(closed()).toBe(0);
		expect(router.state.location.pathname).toBe("/");
	});
	it("creates once for two ⌘⏎ in a row", async () => {
		const { fake } = setup(() => ticket("ur-1"));
		await projectChosen("ur");
		fireEvent.change(field("title"), { target: { value: "once" } });
		fireEvent.keyDown(field("title"), { key: "Enter", metaKey: true });
		fireEvent.keyDown(field("title"), { key: "Enter", metaKey: true });
		await waitFor(() => expect(fake.mutations()).toHaveLength(1));
		await new Promise((r) => setTimeout(r, 20));
		expect(fake.mutations()).toHaveLength(1);
	});

	it("takes ⌘⏎ anywhere in the dialog, e.g. on its buttons", async () => {
		const { fake } = setup(() => ticket("ur-1"));
		await projectChosen("ur");
		fireEvent.change(field("title"), { target: { value: "from a button" } });
		fireEvent.keyDown(screen.getByRole("button", { name: "Cancel" }), {
			key: "Enter",
			ctrlKey: true,
		});
		await waitFor(() => expect(fake.mutations()).toHaveLength(1));
	});

	it("Esc closes an open picker list first, then the dialog; an IME Esc does neither", async () => {
		const { closed } = setup(() => ticket("ur-1"), [ticket("ur-7")]);
		await projectChosen("ur");
		fireEvent.keyDown(field("title"), { key: "Escape", isComposing: true });
		expect(closed()).toBe(0);
		const picker = field("parent");
		fireEvent.change(picker, { target: { value: "ur" } });
		await screen.findByRole("button", { name: /ur-7/ });
		fireEvent.keyDown(picker, { key: "Escape" });
		expect(screen.queryByRole("button", { name: /ur-7/ })).toBeNull();
		expect(closed()).toBe(0);
		fireEvent.keyDown(picker, { key: "Escape" });
		expect(closed()).toBe(1);
	});
});

async function projectChosen(key: string) {
	await waitFor(() =>
		expect(
			(screen.getByRole("combobox", { name: "project" }) as HTMLSelectElement)
				.value,
		).toBe(key),
	);
}
