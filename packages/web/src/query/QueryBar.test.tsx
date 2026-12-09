// @vitest-environment happy-dom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { HomePage } from "../pages/HomePage.js";
import { fakeApi, NOW, renderAt } from "../test/harness.js";

const ROUTES = [{ path: "/", element: <HomePage /> }];

function api() {
	return fakeApi({
		"GET /api/projects": () => [
			{ key: "ur", name: "uruk" },
			{ key: "gs", name: "gstation" },
		],
		"GET /api/features": () => [
			{
				id: "F-1",
				title: '<img src=x onerror="alert(1)">',
				body: "",
				status: "planned",
				rank: "a0",
				created_at: NOW,
				updated_at: NOW,
				roadmap: null,
				ticket_counts: {},
			},
		],
		"GET /api/tickets": () => [],
	});
}

const canonical = () => screen.getByTestId("canonical").textContent;
const input = () => screen.getByRole("textbox", { name: "query" });

function type(text: string) {
	fireEvent.change(input(), { target: { value: text } });
	fireEvent.keyDown(input(), { key: "Enter" });
}

function chips() {
	return [...document.querySelectorAll("[data-term]")].map((c) =>
		c.getAttribute("data-term"),
	);
}

describe("QueryBar", () => {
	it("shows a chip per term and emits the canonical string as terms are added", async () => {
		renderAt(ROUTES, "/", api().fetchImpl);
		await screen.findByRole("button", { name: "edit status:open,in_progress" });
		type("Priority:<2");
		type('"login bug"');
		expect(chips()).toEqual([
			"status:open,in_progress",
			"Priority:<2",
			'"login bug"',
		]);
		expect(canonical()).toBe('status:open,in_progress prio:<2 "login bug"');
	});

	it("removes a chip with ×, and the last one with Backspace in an empty draft", async () => {
		renderAt(ROUTES, "/", api().fetchImpl);
		type("type:design");
		type("is:blocked");
		fireEvent.click(screen.getByRole("button", { name: "remove type:design" }));
		expect(canonical()).toBe("status:open,in_progress is:blocked");
		fireEvent.keyDown(input(), { key: "Backspace" });
		expect(canonical()).toBe("status:open,in_progress");
	});

	it("edits an enum chip with its multi-select picker", async () => {
		renderAt(ROUTES, "/", api().fetchImpl);
		fireEvent.click(
			screen.getByRole("button", { name: "edit status:open,in_progress" }),
		);
		const editor = screen.getByRole("dialog", {
			name: "edit status:open,in_progress",
		});
		fireEvent.click(
			within(editor).getByRole("checkbox", { name: "in_progress" }),
		);
		fireEvent.click(within(editor).getByRole("checkbox", { name: "closed" }));
		fireEvent.click(within(editor).getByRole("checkbox", { name: "not" }));
		fireEvent.click(within(editor).getByRole("button", { name: "Apply" }));
		expect(canonical()).toBe("-status:open,closed");
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("edits project and feature chips from the API, rendering titles as text", async () => {
		renderAt(ROUTES, "/", api().fetchImpl);
		type("project:ur");
		fireEvent.click(screen.getByRole("button", { name: "edit project:ur" }));
		const editor = screen.getByRole("dialog", { name: "edit project:ur" });
		fireEvent.click(
			await within(editor).findByRole("checkbox", { name: "gs gstation" }),
		);
		fireEvent.click(within(editor).getByRole("button", { name: "Apply" }));
		expect(canonical()).toBe("status:open,in_progress project:ur,gs");

		type("feature:none");
		fireEvent.click(screen.getByRole("button", { name: "edit feature:none" }));
		const features = screen.getByRole("dialog", { name: "edit feature:none" });
		await within(features).findByText('<img src=x onerror="alert(1)">');
		expect(document.querySelector("img")).toBeNull();
		fireEvent.click(within(features).getByRole("checkbox", { name: /^F-1/ }));
		fireEvent.click(within(features).getByRole("button", { name: "Apply" }));
		expect(canonical()).toBe(
			"status:open,in_progress project:ur,gs feature:none,F-1",
		);
	});

	it("sets a date chip from a preset", async () => {
		renderAt(ROUTES, "/", api().fetchImpl);
		type("updated:<1d");
		fireEvent.click(screen.getByRole("button", { name: "edit updated:<1d" }));
		fireEvent.click(screen.getByRole("button", { name: "<30d" }));
		fireEvent.click(screen.getByRole("button", { name: "Apply" }));
		expect(canonical()).toBe("status:open,in_progress updated:<30d");
	});

	it("underlines a parse error at its span and keeps the last valid query", async () => {
		renderAt(ROUTES, "/", api().fetchImpl);
		type("prio:1,9");
		const chip = document.querySelector(
			'[data-term="prio:1,9"]',
		) as HTMLElement;
		const marked = [...chip.querySelectorAll("[data-error]")].map(
			(e) => e.textContent,
		);
		expect(marked).toEqual(["9"]);
		expect(
			screen.getByRole("list", { name: "query errors" }).textContent,
		).not.toBe("");
		expect(canonical()).toBe("status:open,in_progress");
		fireEvent.click(screen.getByRole("button", { name: "remove prio:1,9" }));
		expect(screen.queryByRole("list", { name: "query errors" })).toBeNull();
	});

	it("autocompletes keys, then values", async () => {
		renderAt(ROUTES, "/", api().fetchImpl);
		fireEvent.change(input(), { target: { value: "ty" } });
		const list = () => screen.getByRole("list", { name: "suggestions" });
		expect(
			within(list())
				.getAllByRole("button")
				.map((b) => b.textContent),
		).toEqual(["type:"]);
		fireEvent.keyDown(input(), { key: "Tab" });
		expect((input() as HTMLInputElement).value).toBe("type:");
		expect(
			within(list())
				.getAllByRole("button")
				.map((b) => b.textContent),
		).toEqual(["task", "design", "reminder"]);
		fireEvent.keyDown(input(), { key: "ArrowDown" });
		fireEvent.keyDown(input(), { key: "ArrowDown" });
		fireEvent.keyDown(input(), { key: "Enter" });
		expect((input() as HTMLInputElement).value).toBe("type:design");
		fireEvent.keyDown(input(), { key: "Enter" });
		expect(canonical()).toBe("status:open,in_progress type:design");
		await waitFor(() =>
			expect(screen.queryByRole("list", { name: "suggestions" })).toBeNull(),
		);
	});
});
