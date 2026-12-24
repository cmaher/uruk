// @vitest-environment happy-dom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { invalidateForChange } from "../api/queries.js";
import { fakeApi, NOW, renderAt } from "../test/harness.js";
import { linkPath } from "./Mermaid.js";
import { StreamsPage } from "./StreamsPage.js";

const mermaid = vi.hoisted(() => ({
	initialize: vi.fn(),
	render: vi.fn(async (id: string, text: string) => ({
		svg: `<svg id="${id}" data-source="${text.split("\n")[0]}"><a href="/t/uk-2"><g><text>uk-2</text></g></a></svg>`,
	})),
}));
vi.mock("mermaid", () => ({ default: mermaid }));

const ROUTES = [
	{ path: "/streams", element: <StreamsPage /> },
	{ path: "/t/:id", element: <p>ticket page</p> },
];

function session(id: number, name: string) {
	return {
		id,
		name,
		harness: "claude",
		harness_session_id: `h${id}`,
		host: "box",
		pid: 100 + id,
		cwd: "/work",
		project: null,
		repo: null,
		branch: null,
		started_at: NOW,
		last_seen_at: NOW,
		ended_at: null,
		stale: false,
		claims: [],
	};
}

const STREAM = {
	root: "uk-1",
	nodes: [
		{
			id: "uk-1",
			title: "Epic one",
			status: "open",
			state: "ready",
			parent: null,
			claim: null,
		},
		{
			id: "uk-2",
			title: "Child",
			status: "in_progress",
			state: "in_progress",
			parent: "uk-1",
			claim: null,
		},
	],
	edges: [],
	mermaid: 'flowchart LR\n  t_uk_2["uk-2 Child"]',
};

describe("StreamsPage", () => {
	it("renders one card per stream, the idle agents, and navigates on a node click", async () => {
		const fake = fakeApi({
			"GET /api/streams": () => ({
				streams: [STREAM],
				idle: [session(3, "claude@box#3")],
			}),
		});
		const { router } = renderAt(ROUTES, "/streams", fake.fetchImpl);
		const card = await screen.findByRole("article", { name: "stream uk-1" });
		expect(within(card).getByRole("link", { name: "uk-1" })).toBeTruthy();
		expect(within(card).getByText("Epic one")).toBeTruthy();
		const idle = screen.getByRole("list", { name: "idle agents" });
		expect(within(idle).getByText("claude@box#3")).toBeTruthy();

		const graph = within(card).getByRole("img", { name: "graph of uk-1" });
		await waitFor(() => expect(graph.querySelector("svg")).toBeTruthy());
		expect(mermaid.initialize).toHaveBeenCalledWith(
			expect.objectContaining({ securityLevel: "strict" }),
		);
		expect(mermaid.render).toHaveBeenCalledWith(
			expect.any(String),
			STREAM.mermaid,
		);
		fireEvent.click(graph.querySelector("text") as Element);
		await screen.findByText("ticket page");
		expect(router.state.location.pathname).toBe("/t/uk-2");
	});

	it("lists the holder and worker of claimed nodes, and tolerates none", async () => {
		const claim = {
			session: 3,
			name: "claude@box#3",
			harness: "claude",
			host: "box",
			last_seen_at: new Date().toISOString(),
			stale: false,
			worker: null,
		};
		const held = {
			...STREAM,
			nodes: [STREAM.nodes[0], { ...STREAM.nodes[1], claim }],
		};
		const fake = fakeApi({
			"GET /api/streams": () => ({ streams: [held], idle: [] }),
		});
		renderAt(ROUTES, "/streams", fake.fetchImpl);
		const list = await screen.findByRole("list", { name: "holders" });
		expect(within(list).getAllByRole("listitem")).toHaveLength(1);
		expect(list.textContent).toContain("uk-2 claude@box#3 · last seen 0m ago");
	});

	it("says so when nothing is in flight, and refetches on a ticket change", async () => {
		let streams: unknown[] = [];
		const fake = fakeApi({
			"GET /api/streams": () => ({ streams, idle: [] }),
		});
		const { queryClient } = renderAt(ROUTES, "/streams", fake.fetchImpl);
		await screen.findByText("No work in flight");
		expect(screen.queryByRole("list", { name: "idle agents" })).toBeNull();
		streams = [STREAM];
		await invalidateForChange(queryClient, "ticket", ["uk-2"]);
		await screen.findByRole("article", { name: "stream uk-1" });
	});

	it("shows a render failure in place, leaving nothing of mermaid's in the page", async () => {
		let failedId = "";
		mermaid.render.mockImplementationOnce(async (id: string) => {
			// As mermaid does: a temporary container in <body> for the render.
			failedId = id;
			const temp = document.createElement("div");
			temp.id = `d${id}`;
			document.body.append(temp);
			throw new Error("Parse error");
		});
		const fake = fakeApi({
			"GET /api/streams": () => ({ streams: [STREAM], idle: [] }),
		});
		renderAt(ROUTES, "/streams", fake.fetchImpl);
		expect((await screen.findByRole("alert")).textContent).toContain(
			"Parse error",
		);
		expect(mermaid.initialize).toHaveBeenCalledWith(
			expect.objectContaining({ suppressErrorRendering: true }),
		);
		expect(document.getElementById(`d${failedId}`)).toBeNull();
	});

	it("keeps the shown graph until a re-render replaces it", async () => {
		let text = STREAM.mermaid;
		const fake = fakeApi({
			"GET /api/streams": () => ({
				streams: [{ ...STREAM, mermaid: text }],
				idle: [],
			}),
		});
		const { queryClient } = renderAt(ROUTES, "/streams", fake.fetchImpl);
		const graph = await screen.findByRole("img", { name: "graph of uk-1" });
		await waitFor(() => expect(graph.querySelector("svg")).toBeTruthy());
		// mermaid removes any element with the render id before it renders.
		const clashes: boolean[] = [];
		mermaid.render.mockImplementationOnce(async (id: string, src: string) => {
			clashes.push(document.getElementById(id) !== null);
			return { svg: `<svg id="${id}" data-source="${src}"></svg>` };
		});
		text = "flowchart LR\n  t_uk_3";
		await invalidateForChange(queryClient, "ticket", ["uk-3"]);
		await waitFor(() =>
			expect(graph.querySelector("svg")?.dataset.source).toBe(text),
		);
		expect(clashes).toEqual([false]);
	});

	it("leaves modified and middle clicks on a node to the browser", async () => {
		const fake = fakeApi({
			"GET /api/streams": () => ({ streams: [STREAM], idle: [] }),
		});
		const { router } = renderAt(ROUTES, "/streams", fake.fetchImpl);
		const graph = await screen.findByRole("img", { name: "graph of uk-1" });
		await waitFor(() => expect(graph.querySelector("text")).toBeTruthy());
		const node = graph.querySelector("text") as Element;
		for (const init of [
			{ metaKey: true },
			{ ctrlKey: true },
			{ shiftKey: true },
			{ altKey: true },
			{ button: 1 },
		]) {
			// fireEvent returns false when the handler prevented the default.
			expect(fireEvent.click(node, init)).toBe(true);
		}
		expect(router.state.location.pathname).toBe("/streams");
	});
});

describe("linkPath", () => {
	it("returns only same-origin paths of the enclosing link", () => {
		const host = document.createElement("div");
		host.innerHTML =
			'<a href="/t/uk-1"><span id="in"></span></a><a href="//evil/x"><span id="ext"></span></a><span id="none"></span>';
		expect(linkPath(host.querySelector("#in"))).toBe("/t/uk-1");
		expect(linkPath(host.querySelector("#ext"))).toBeNull();
		expect(linkPath(host.querySelector("#none"))).toBeNull();
		expect(linkPath(null)).toBeNull();
	});
});
