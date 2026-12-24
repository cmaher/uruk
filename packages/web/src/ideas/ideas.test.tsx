// @vitest-environment happy-dom
import {
	act,
	fireEvent,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { apiKey } from "../api/queries.js";
import { errorResponse, fakeApi, NOW, renderAt } from "../test/harness.js";
import { IdeaPage } from "./IdeaPage.js";
import { IdeasPage } from "./IdeasPage.js";

const ROUTES = [
	{ path: "/ideas", element: <IdeasPage /> },
	{ path: "/ideas/:id", element: <IdeaPage /> },
];

const idea = (id: string, extra: Record<string, unknown> = {}) => ({
	id,
	title: `idea ${id}`,
	body: "",
	project: /^(.+)-I\d+$/.exec(id)?.[1] ?? null,
	status: "open",
	promoted_to: null,
	created_at: NOW,
	updated_at: NOW,
	...extra,
});

const LONG = Array.from({ length: 12 }, (_, i) => `line ${i}`).join("\n\n");

function api(extra: Parameters<typeof fakeApi>[0] = {}) {
	return fakeApi({
		"GET /api/projects": () => [{ key: "web", name: "web" }],
		"GET /api/roadmaps": () => [{ id: "R-1", title: "Someday" }],
		"GET /api/ideas": () => [
			idea("web-I2", { body: LONG }),
			idea("I-3"),
			idea("web-I1", { status: "promoted", promoted_to: "web-F4" }),
			idea("I-2", { status: "promoted", promoted_to: "web-R1" }),
			idea("I-1", { status: "dropped" }),
		],
		...extra,
	});
}

const shown = async (status = "open") =>
	within(await screen.findByRole("list", { name: `${status} ideas` }))
		.getAllByRole("button", { name: /^edit .* title$/ })
		.map((b) => b.textContent?.replace("idea ", ""));
const button = (name: string) => screen.getByRole("button", { name });
const card = (id: string) =>
	within(screen.getByRole("link", { name: id }).closest("li") as HTMLElement);
function add(place: string, title: string) {
	const box = screen.getByRole<HTMLInputElement>("textbox", {
		name: `New idea in ${place}`,
	});
	fireEvent.change(box, { target: { value: title } });
	fireEvent.submit(box.closest("form") as HTMLFormElement);
	return box;
}

describe("IdeasPage", () => {
	it("lists open ideas in the API's order; status and project filters share the URL", async () => {
		const fake = api();
		const { router } = renderAt(ROUTES, "/ideas", fake.fetchImpl);
		expect(await shown()).toEqual(["web-I2", "I-3"]);
		const get = fake.requests.find((r) => r.path === "/api/ideas");
		expect(get?.search.get("status")).toBe("open,promoted,dropped");
		fireEvent.click(button("promoted"));
		expect(await shown("promoted")).toEqual(["web-I1", "I-2"]);
		expect(
			screen.getByRole("link", { name: "web-F4" }).getAttribute("href"),
		).toBe("/features/web-F4");
		expect(
			screen.getByRole("link", { name: "web-R1" }).getAttribute("href"),
		).toBe("/roadmaps#web-R1");
		fireEvent.change(
			screen.getByRole("combobox", { name: "filter by project" }),
			{ target: { value: "__general__" } },
		);
		expect(await shown("promoted")).toEqual(["I-2"]);
		expect(router.state.location.search).toBe("?status=promoted&general=true");
		fireEvent.click(button("open"));
		expect(await shown()).toEqual(["I-3"]);
		expect(router.state.location.search).toBe("?general=true");
	});

	it.each([
		["", "General", null],
		["?general=true", "General", null],
		["?project=web", "web", "web"],
	])("adds to the place it names (%s)", async (search, place, project) => {
		const fake = api({ "POST /api/ideas": () => idea("I-9", { project }) });
		const { toasts } = renderAt(ROUTES, `/ideas${search}`, fake.fetchImpl);
		await shown();
		const box = add(place, " hover ");
		await waitFor(() => expect(box.value).toBe(""));
		expect(fake.mutations()[0]?.body).toEqual({ title: "hover", project });
		expect(toasts()).toEqual([`added I-9 to ${place}`]);
	});

	it("takes one add at a time: read-only while it saves, kept on failure, cleared on success", async () => {
		let answer: (r: unknown) => void = () => {};
		const fake = api({
			"POST /api/ideas": () =>
				new Promise((resolve) => {
					answer = resolve;
				}),
		});
		renderAt(ROUTES, "/ideas", fake.fetchImpl);
		await shown();
		const box = add("General", "one");
		await waitFor(() => expect(fake.mutations()).toHaveLength(1));
		expect(box.readOnly).toBe(true);
		expect(box.disabled).toBe(false);
		fireEvent.submit(box.closest("form") as HTMLFormElement);
		await act(async () => answer(errorResponse(500, "internal", "no")));
		await waitFor(() => expect(box.readOnly).toBe(false));
		expect(box.value).toBe("one");
		expect(fake.mutations()).toHaveLength(1);
		fireEvent.submit(box.closest("form") as HTMLFormElement);
		await waitFor(() => expect(fake.mutations()).toHaveLength(2));
		await act(async () => answer(idea("I-9")));
		await waitFor(() => expect(box.readOnly).toBe(false));
		expect(box.value).toBe("");
	});

	it("does not promote while the title is open or saving", async () => {
		let answer: (r: unknown) => void = () => {};
		const fake = api({
			"GET /api/ideas": () => [idea("I-3")],
			"PATCH /api/ideas/I-3": () =>
				new Promise((resolve) => {
					answer = resolve;
				}),
		});
		renderAt(ROUTES, "/ideas", fake.fetchImpl);
		await shown();
		const promote = () => button("Promote…") as HTMLButtonElement;
		expect(promote().disabled).toBe(false);
		editTitle("Wind board", "I-3");
		expect(promote().disabled).toBe(true);
		fireEvent.keyDown(screen.getByRole("textbox", { name: "I-3 title" }), {
			key: "Enter",
		});
		await waitFor(() => expect(fake.mutations()).toHaveLength(1));
		expect(promote().disabled).toBe(true);
		await act(async () => answer(idea("I-3")));
		await waitFor(() => expect(promote().disabled).toBe(false));
	});

	it("keeps a notes draft through a failed save and a failed refetch, and promotes only saved notes", async () => {
		let down = false;
		const fake = api({
			"GET /api/ideas": () =>
				down ? errorResponse(500, "internal", "down") : [idea("I-3")],
			"PATCH /api/ideas/I-3": () => errorResponse(500, "internal", "down"),
		});
		const { queryClient } = renderAt(ROUTES, "/ideas", fake.fetchImpl);
		await shown();
		fireEvent.click(button("Add notes"));
		const box = () =>
			screen.getByRole<HTMLTextAreaElement>("textbox", { name: "I-3 notes" });
		fireEvent.change(box(), { target: { value: "a sail" } });
		expect((button("Promote…") as HTMLButtonElement).disabled).toBe(true);
		down = true;
		fireEvent.click(button("Save"));
		await waitFor(() => expect(fake.mutations()).toHaveLength(1));
		await act(() => queryClient.invalidateQueries());
		expect(
			queryClient.getQueryState(
				apiKey("listIdeas", { query: { status: "open,promoted,dropped" } }),
			)?.status,
		).toBe("error");
		expect(box().value).toBe("a sail");
	});

	it("drops, restores and promotes", async () => {
		const status: Record<string, string> = { "I-3": "open", "I-1": "dropped" };
		const list = () =>
			Object.keys(status).map((id) => idea(id, { status: status[id] }));
		const set = (id: string, to: string, extra = {}) => {
			status[id] = to;
			return idea(id, { status: to, ...extra });
		};
		const fake = api({
			"GET /api/ideas": list,
			"POST /api/ideas/I-3/drop": () => set("I-3", "dropped"),
			"POST /api/ideas/I-1/restore": () => set("I-1", "open"),
			"POST /api/ideas/I-1/promote": () =>
				set("I-1", "promoted", { promoted_to: "F-8" }),
		});
		const { toasts } = renderAt(ROUTES, "/ideas", fake.fetchImpl);
		await shown();
		fireEvent.click(button("Drop"));
		await screen.findByText("No open ideas here.");
		fireEvent.click(button("dropped"));
		expect(await shown("dropped")).toEqual(["I-3", "I-1"]);
		fireEvent.click(card("I-1").getByRole("button", { name: "Restore" }));
		await waitFor(async () => expect(await shown("dropped")).toEqual(["I-3"]));
		fireEvent.click(button("open"));
		expect(await shown()).toEqual(["I-1"]);
		fireEvent.click(button("Promote…"));
		await screen.findByRole("option", { name: "R-1 Someday" });
		fireEvent.change(screen.getByRole("combobox", { name: "in roadmap" }), {
			target: { value: "R-1" },
		});
		fireEvent.click(button("Promote"));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(fake.mutations().at(-1)?.body).toEqual({
			to: "feature",
			roadmap: "R-1",
		});
		await waitFor(() =>
			expect(toasts()).toEqual([
				"dropped I-3",
				"restored I-1",
				"I-1 became F-8",
			]),
		);
	});
});

const type = (name: string, value: string) =>
	fireEvent.change(screen.getByRole("textbox", { name }), {
		target: { value },
	});
const editNotes = (value: string, id: string) => {
	fireEvent.click(button("Add notes"));
	type(`${id} notes`, value);
};
const editTitle = (value: string, id: string) => {
	fireEvent.click(button(`edit ${id} title`));
	type(`${id} title`, value);
};

describe("a move while editing", () => {
	/** web-I1, which another client moves to General as I-8. */
	function moving() {
		let current = idea("web-I1");
		const moveAway = (extra = {}) => {
			current = idea("I-8", extra);
		};
		const get = () => current;
		const patch = (r: { body: unknown }) => {
			Object.assign(current, r.body);
			return current;
		};
		const fake = api({
			// The same instant as the idea before it: only one of them moves.
			"GET /api/ideas": () => [current, idea("web-I0")],
			"GET /api/ideas/web-I1": get,
			"GET /api/ideas/I-8": get,
			"PATCH /api/ideas/I-8": patch,
		});
		return { fake, moveAway };
	}

	it.each([
		["the list", "/ideas?project=web"],
		["its page", "/ideas/web-I1"],
	])("keeps drafts on %s and saves them to the moved idea", async (_, url) => {
		const { fake, moveAway } = moving();
		const { queryClient } = renderAt(ROUTES, url, fake.fetchImpl);
		await screen.findByRole("link", { name: "web-I1" });
		const card = within(
			(screen.getByRole("link", { name: "web-I1" }).closest("li") ??
				screen.getByRole("article")) as HTMLElement,
		);
		fireEvent.click(card.getByRole("button", { name: "Add notes" }));
		type("web-I1 notes", "a sail");
		editTitle("Wind board", "web-I1");
		moveAway();
		await act(() => queryClient.invalidateQueries());
		await screen.findByRole("link", { name: "I-8" });
		const value = (name: string) =>
			screen.getByRole<HTMLInputElement>("textbox", { name }).value;
		expect(value("I-8 notes")).toBe("a sail");
		expect(value("I-8 title")).toBe("Wind board");
		fireEvent.keyDown(screen.getByRole("textbox", { name: "I-8 title" }), {
			key: "Enter",
		});
		await waitFor(() => expect(fake.mutations()).toHaveLength(1));
		await screen.findByRole("button", { name: "edit I-8 title" });
		fireEvent.click(button("Save"));
		await waitFor(() => expect(fake.mutations()).toHaveLength(2));
		expect(fake.mutations()).toMatchObject([
			{ path: "/api/ideas/I-8", body: { title: "Wind board" } },
			{ path: "/api/ideas/I-8", body: { body: "a sail" } },
		]);
		// Done editing: the list's filter applies to it again.
		if (url.includes("?")) {
			await waitFor(async () => expect(await shown()).toEqual(["web-I0"]));
		}
	});

	it("keeps a draft when another client drops the idea", async () => {
		let status = "open";
		const fake = api({ "GET /api/ideas": () => [idea("I-3", { status })] });
		const { queryClient } = renderAt(ROUTES, "/ideas", fake.fetchImpl);
		await shown();
		editNotes("a sail", "I-3");
		status = "dropped";
		await act(() => queryClient.invalidateQueries());
		await screen.findByRole("button", { name: "Restore" });
		expect(
			screen.getByRole<HTMLTextAreaElement>("textbox", { name: "I-3 notes" })
				.value,
		).toBe("a sail");
		fireEvent.click(button("Cancel"));
		await screen.findByText("No open ideas here.");
	});

	it("does not carry a draft to another idea", async () => {
		const fake = api({
			"GET /api/ideas/I-1": () => idea("I-1"),
			"GET /api/ideas/I-2": () => idea("I-2"),
		});
		const { router } = renderAt(ROUTES, "/ideas/I-2", fake.fetchImpl);
		await screen.findByRole("link", { name: "I-2" });
		await act(() => router.navigate("/ideas/I-1"));
		await screen.findByRole("link", { name: "I-1" });
		editNotes("for one", "I-1");
		await act(() => router.navigate("/ideas/I-2"));
		await screen.findByRole("link", { name: "I-2" });
		expect(screen.queryByRole("textbox", { name: /notes/ })).toBeNull();
	});
});

describe("IdeaPage", () => {
	it("replaces a retired ID and follows a move to the new one", async () => {
		let current = idea("web-I1", { body: LONG });
		const get = () => current;
		const fake = api({
			"GET /api/ideas/I-7": get,
			"GET /api/ideas/web-I1": get,
			"GET /api/ideas/I-8": get,
			"PATCH /api/ideas/web-I1": () => {
				current = idea("I-8");
				return current;
			},
		});
		const { router, toasts } = renderAt(ROUTES, "/ideas/I-7", fake.fetchImpl);
		await screen.findByRole("link", { name: "web-I1" });
		expect(router.state.location.pathname).toBe("/ideas/web-I1");
		expect(router.state.historyAction).toBe("REPLACE");
		fireEvent.change(screen.getByRole("combobox", { name: "web-I1 project" }), {
			target: { value: "__general__" },
		});
		await screen.findByRole("link", { name: "I-8" });
		expect(router.state.location.pathname).toBe("/ideas/I-8");
		expect(fake.mutations()[0]?.body).toEqual({ project: null });
		expect(toasts()).toEqual(["web-I1 is now I-8"]);
	});
});
