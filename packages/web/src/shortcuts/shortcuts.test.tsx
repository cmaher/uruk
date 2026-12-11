// @vitest-environment happy-dom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryBar } from "../query/QueryBar.js";
import { Layout } from "../shell/Layout.js";
import { fakeApi, renderAt } from "../test/harness.js";
import { SHORTCUTS } from "./registry.js";
import { useTabSelector } from "./tabs.js";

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

const selectTab = vi.fn();
function TabStrip() {
	useTabSelector(selectTab);
	return null;
}

function setup() {
	const fake = fakeApi({
		"GET /api/events": () => new Response(new ReadableStream()),
		"GET /api/projects": () => [{ key: "ur", name: "uruk" }],
		"GET /api/features": () => [],
		"GET /api/tickets": () => [],
		"GET /api/projects/ur/repos": () => [],
	});
	const routes = [
		{
			path: "/",
			element: <Layout />,
			children: [
				{
					index: true,
					element: (
						<>
							<QueryDemo />
							<TabStrip />
						</>
					),
				},
				{ path: "roadmaps", element: <p>roadmaps page</p> },
				{ path: "projects", element: <p>projects page</p> },
			],
		},
	];
	return renderAt(routes, "/", fake.fetchImpl);
}

const press = (key: string, target: Element = document.body) =>
	fireEvent.keyDown(target, { key });

afterEach(() => selectTab.mockReset());

describe("global shortcuts", () => {
	it("g r and g p navigate", async () => {
		const { router } = setup();
		press("g");
		press("r");
		expect(router.state.location.pathname).toBe("/roadmaps");
		press("g");
		press("p");
		expect(router.state.location.pathname).toBe("/projects");
		press("r");
		expect(router.state.location.pathname).toBe("/projects");
	});

	it("c opens the create dialog, Esc closes it", async () => {
		setup();
		press("c");
		expect(screen.getByRole("dialog", { name: "Create ticket" })).toBeTruthy();
		press("Escape");
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("are ignored while typing in a field", async () => {
		const { router } = setup();
		const query = screen.getByRole("textbox", { name: "query" });
		press("c", query);
		press("g", query);
		press("r", query);
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(router.state.location.pathname).toBe("/");
		const editable = document.createElement("div");
		editable.contentEditable = "true";
		document.body.append(editable);
		press("c", editable);
		expect(screen.queryByRole("dialog")).toBeNull();
		editable.remove();
	});

	it("are ignored while a modal is open", async () => {
		const { router } = setup();
		press("?");
		press("g");
		press("r");
		press("c");
		expect(router.state.location.pathname).toBe("/");
		expect(screen.queryByRole("dialog", { name: "Create ticket" })).toBeNull();
	});

	it("? lists every shortcut in the registry", async () => {
		setup();
		press("?");
		const table = screen.getByRole("table", { name: "shortcuts" });
		const shown = within(table)
			.getAllByRole("row")
			.map((r) => r.querySelector("kbd")?.textContent);
		expect(shown).toEqual(SHORTCUTS.map((s) => s.keys));
		expect(shown.filter((k) => k === "Esc")).toHaveLength(1);
		expect(shown.filter((k) => k === "⌘/Ctrl ⏎")).toHaveLength(1);
		fireEvent.click(screen.getByRole("button", { name: "Close" }));
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("/ focuses the query bar without typing a slash", async () => {
		setup();
		const event = press("/");
		expect(document.activeElement).toBe(
			screen.getByRole("textbox", { name: "query" }),
		);
		expect(event).toBe(false);
	});

	it("1–9 go to the registered view-tab selector", async () => {
		setup();
		await waitFor(() => expect(screen.getByTestId("canonical")).toBeTruthy());
		press("3");
		expect(selectTab).toHaveBeenCalledWith(3);
		press("0");
		expect(selectTab).toHaveBeenCalledOnce();
	});
	it("leave Enter on a focused SVG link (mermaid's xlink:href) to the link", async () => {
		setup();
		await screen.findByTestId("canonical");
		const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
		const link = document.createElementNS("http://www.w3.org/2000/svg", "a");
		link.setAttributeNS("http://www.w3.org/1999/xlink", "xlink:href", "/t/x-1");
		const label = document.createElementNS(
			"http://www.w3.org/2000/svg",
			"text",
		);
		link.append(label);
		svg.append(link);
		document.body.append(svg);
		// fireEvent returns false when a handler prevented the default.
		expect(fireEvent.keyDown(label, { key: "Enter" })).toBe(true);
		svg.remove();
	});

	it("are ignored while a picker popover is open", async () => {
		setup();
		fireEvent.click(
			await screen.findByRole("button", {
				name: "edit status:open,in_progress",
			}),
		);
		press("c");
		expect(screen.queryByRole("dialog", { name: "Create ticket" })).toBeNull();
		press("Escape", screen.getByRole("checkbox", { name: "open" }));
		expect(screen.queryByRole("dialog")).toBeNull();
		press("c");
		expect(screen.getByRole("dialog", { name: "Create ticket" })).toBeTruthy();
	});
});
