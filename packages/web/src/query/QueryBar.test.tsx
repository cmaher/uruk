// @vitest-environment happy-dom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Modal } from "../components/Modal.js";
import { fakeApi, NOW, renderAt } from "../test/harness.js";
import { QueryBar } from "./QueryBar.js";

/** The query bar with its emitted canonical query shown (was the W8 demo home). */
function QueryDemo() {
	const [query, setQuery] = useState("status:open,in_progress");
	return (
		<>
			<QueryBar value={query} onChange={setQuery} />
			<code data-testid="canonical">{query}</code>
		</>
	);
}

const ROUTES = [{ path: "/", element: <QueryDemo /> }];

function api() {
	return fakeApi({
		"GET /api/projects": () => [
			{ key: "ur", name: "uruk" },
			{ key: "gs", name: "gstation" },
			{ key: "old", name: "attic", archived_at: "2026-01-01T00:00:00.000Z" },
		],
		"GET /api/features": () => [
			{
				id: "ur-F1",
				project: "ur",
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
		await within(editor).findByRole("checkbox", { name: "gstation gs" });
		// Chosen first, then the rest by name; the search matches names.
		const boxes = () =>
			within(editor)
				.getAllByRole("checkbox")
				.map((b) => b.closest("label")?.textContent)
				.filter((t) => t !== "not");
		expect(boxes()).toEqual(["urukur", "gstationgs"]);
		const search = (value: string) =>
			fireEvent.change(
				within(editor).getByRole("textbox", { name: "search projects" }),
				{ target: { value } },
			);
		search("zzz");
		expect(boxes()).toEqual(["urukur"]);
		search("STAT");
		expect(boxes()).toEqual(["urukur", "gstationgs"]);
		fireEvent.click(
			await within(editor).findByRole("checkbox", { name: "gstation gs" }),
		);
		fireEvent.click(within(editor).getByRole("button", { name: "Apply" }));
		expect(canonical()).toBe("status:open,in_progress project:ur,gs");

		type("feature:none");
		fireEvent.click(screen.getByRole("button", { name: "edit feature:none" }));
		const features = screen.getByRole("dialog", { name: "edit feature:none" });
		await within(features).findByText('<img src=x onerror="alert(1)">');
		expect(document.querySelector("img")).toBeNull();
		fireEvent.click(within(features).getByRole("checkbox", { name: /^ur-F1/ }));
		fireEvent.click(within(features).getByRole("button", { name: "Apply" }));
		expect(canonical()).toBe(
			"status:open,in_progress project:ur,gs feature:none,ur-F1",
		);
		type("feature:UR-f1");
		expect(canonical()).toMatch(/ feature:ur-F1$/);
	});

	it("the project picker keeps a chosen archived project, by name", async () => {
		renderAt(ROUTES, "/", api().fetchImpl);
		type("project:old");
		fireEvent.click(screen.getByRole("button", { name: "edit project:old" }));
		const editor = screen.getByRole("dialog", { name: "edit project:old" });
		const old = await within(editor).findByRole("checkbox", {
			name: "attic old",
		});
		// Unchecking it in the draft keeps it listed, so it can be re-checked.
		fireEvent.click(old);
		expect(
			within(editor).getByRole("checkbox", { name: "attic old" }),
		).toBeTruthy();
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

	it("suggests projects by name, sorted by name, inserting the key", async () => {
		renderAt(ROUTES, "/", api().fetchImpl);
		const labels = () =>
			within(screen.getByRole("list", { name: "suggestions" }))
				.getAllByRole("button")
				.map((b) => b.textContent);
		fireEvent.change(input(), { target: { value: "project:" } });
		await waitFor(() =>
			expect(labels()).toEqual(["gstation · gs", "uruk · ur"]),
		);
		fireEvent.change(input(), { target: { value: "project:STAT" } });
		expect(labels()).toEqual(["gstation · gs"]);
		fireEvent.keyDown(input(), { key: "Tab" });
		expect((input() as HTMLInputElement).value).toBe("project:gs");
	});

	it("leaves keys alone while an IME composition is in progress", async () => {
		renderAt(ROUTES, "/", api().fetchImpl);
		fireEvent.change(input(), { target: { value: "type:design" } });
		fireEvent.keyDown(input(), { key: "Enter", isComposing: true });
		fireEvent.keyDown(input(), { key: "Enter", keyCode: 229 });
		expect(canonical()).toBe("status:open,in_progress");
		expect((input() as HTMLInputElement).value).toBe("type:design");
	});

	it("shows values the picker does not list as checked rows that can be unchecked", async () => {
		renderAt(ROUTES, "/", api().fetchImpl);
		type("prio:<2");
		type("type:epic");
		type("updated:>=2026-01-01");
		fireEvent.click(screen.getByRole("button", { name: "edit prio:<2" }));
		let editor = screen.getByRole("dialog", { name: "edit prio:<2" });
		const lt2 = within(editor).getByRole("checkbox", {
			name: "<2",
		}) as HTMLInputElement;
		expect(lt2.checked).toBe(true);
		fireEvent.click(lt2);
		fireEvent.click(within(editor).getByRole("checkbox", { name: "1" }));
		fireEvent.click(within(editor).getByRole("button", { name: "Apply" }));
		expect(canonical()).toBe(
			"status:open,in_progress prio:1 type:task updated:>=2026-01-01",
		);

		fireEvent.click(screen.getByRole("button", { name: "edit type:epic" }));
		editor = screen.getByRole("dialog", { name: "edit type:epic" });
		expect(
			(
				within(editor).getByRole("checkbox", {
					name: "epic",
				}) as HTMLInputElement
			).checked,
		).toBe(true);
		fireEvent.click(within(editor).getByRole("button", { name: "Cancel" }));

		fireEvent.click(
			screen.getByRole("button", { name: "edit updated:>=2026-01-01" }),
		);
		editor = screen.getByRole("dialog", { name: "edit updated:>=2026-01-01" });
		const date = within(editor).getByRole("checkbox", {
			name: ">=2026-01-01",
		}) as HTMLInputElement;
		expect(date.checked).toBe(true);
		fireEvent.click(date);
		fireEvent.click(within(editor).getByRole("button", { name: "Apply" }));
		expect(canonical()).toBe("status:open,in_progress prio:1 type:task");
	});
	it("Esc in a chip picker inside a dialog closes only the picker", async () => {
		const onClose = vi.fn();
		const routes = [
			{
				path: "/",
				element: (
					<Modal title="host" onClose={onClose} actions={null}>
						<QueryBar value="status:open" onChange={() => {}} />
					</Modal>
				),
			},
		];
		renderAt(routes, "/", api().fetchImpl);
		fireEvent.click(screen.getByRole("button", { name: "edit status:open" }));
		const editor = screen.getByRole("dialog", { name: "edit status:open" });
		fireEvent.keyDown(within(editor).getByRole("checkbox", { name: "open" }), {
			key: "Escape",
		});
		expect(
			screen.queryByRole("dialog", { name: "edit status:open" }),
		).toBeNull();
		expect(onClose).not.toHaveBeenCalled();
	});
});
