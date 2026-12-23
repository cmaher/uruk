import { readFileSync } from "node:fs";
import { type ChangeEvent, type Route, routes } from "@uruk/contract";
import { Hono } from "hono";
import { beforeEach, expect, test } from "vitest";
import { ChangeHub } from "./changes.js";
import type { AppEnv } from "./guard.js";
import { mounter } from "./mount.js";
import { type TestApp, testApp } from "./testing.js";

let t: TestApp;
let events: ChangeEvent[];

const FIXTURE = readFileSync(
	new URL("../../core/test/fixtures/ur-export.jsonl", import.meta.url),
	"utf8",
);

async function ticket(title: string, extra: Record<string, unknown> = {}) {
	return t.ok(
		routes.createTicket,
		{},
		{ body: { project: "gs", title, ...extra } },
	);
}

/** The events published while `fn` runs. */
async function during(fn: () => Promise<unknown>): Promise<ChangeEvent[]> {
	events.length = 0;
	await fn();
	return [...events];
}

beforeEach(async () => {
	t = testApp();
	events = [];
	t.hub.subscribe((e) => events.push(e));
	await t.ok(routes.createProject, {}, { body: { key: "gs" } });
	await t.ok(routes.createProject, {}, { body: { key: "ur" } });
	await ticket("epic"); // gs-1
	await ticket("story", { parent: "gs-1" }); // gs-2
	await ticket("leaf", { parent: "gs-2" }); // gs-3
	await ticket("other"); // gs-4
});

test("ticket changes list the ticket and its ancestors", async () => {
	expect(await during(() => ticket("new", { parent: "gs-3" }))).toEqual([
		{ kind: "ticket", ids: ["gs-5", "gs-3", "gs-2", "gs-1"] },
	]);
	expect(
		await during(() =>
			t.ok(routes.setMeta, { ref: "gs-3", key: "k" }, { body: { value: "v" } }),
		),
	).toEqual([{ kind: "ticket", ids: ["gs-3", "gs-2", "gs-1"] }]);
	expect(
		await during(() =>
			t.ok(
				routes.addActivity,
				{ ref: "gs-2" },
				{ body: { author: "me", message: "hi" } },
			),
		),
	).toEqual([{ kind: "ticket", ids: ["gs-2", "gs-1"] }]);
});

test("reparenting lists the old and the new ancestor chain", async () => {
	expect(
		await during(() =>
			t.ok(routes.updateTicket, { ref: "gs-3" }, { body: { parent: "gs-4" } }),
		),
	).toEqual([{ kind: "ticket", ids: ["gs-3", "gs-2", "gs-1", "gs-4"] }]);
});

test("block and link edges list both ends with their ancestors", async () => {
	expect(
		await during(() =>
			t.ok(routes.addBlock, { ref: "gs-4", blockerRef: "gs-3" }),
		),
	).toEqual([{ kind: "ticket", ids: ["gs-4", "gs-3", "gs-2", "gs-1"] }]);
	await t.ok(routes.addLink, { ref: "gs-2", otherRef: "gs-4" });
	expect(
		await during(() =>
			t.ok(routes.removeLink, { ref: "gs-2", otherRef: "gs-4" }),
		),
	).toEqual([{ kind: "ticket", ids: ["gs-2", "gs-1", "gs-4"] }]);
});

test("a move lists old IDs, new IDs and the new chain", async () => {
	expect(
		await during(() =>
			t.ok(routes.moveTicket, { ref: "gs-2" }, { body: { project: "ur" } }),
		),
	).toEqual([
		{ kind: "ticket", ids: ["gs-2", "gs-1", "gs-3", "ur-1", "ur-2"] },
	]);
});

test("a move without children lists children left behind and edge partners", async () => {
	await t.ok(routes.addLink, { ref: "gs-2", otherRef: "gs-4" });
	await t.ok(routes.addBlock, { ref: "gs-1", blockerRef: "gs-2" });
	expect(
		await during(() =>
			t.ok(
				routes.moveTicket,
				{ ref: "gs-2" },
				{ body: { project: "ur", children: false } },
			),
		),
	).toEqual([
		// Old chain and ID, new ID and chain, then the child gs-3 (still in gs,
		// now under ur-1) and the link and block partners gs-4 and gs-1.
		{ kind: "ticket", ids: ["gs-2", "gs-1", "ur-1", "gs-3", "gs-4"] },
	]);
});

test("a failed mutation publishes nothing", async () => {
	expect(
		await during(async () => {
			await t.fail(
				routes.updateTicket,
				{ ref: "gs-9" },
				{ body: { title: "x" } },
			);
			await t.fail(
				routes.updateTicket,
				{ ref: "gs-1" },
				{ body: { parent: "gs-3" } },
			);
			await t.fail(
				routes.createTicket,
				{},
				{ body: { project: "zz", title: "x" } },
			);
			await t.fail(routes.addBlock, { ref: "gs-1", blockerRef: "gs-1" });
			await t.fail(routes.createFeature, {}, { body: { title: "" } });
			await t.fail(routes.importUr, {}, { body: "{oops" });
		}),
	).toEqual([]);
});

test("features, roadmaps and projects publish their own kinds", async () => {
	expect(
		await during(async () => {
			await t.ok(routes.createRoadmap, {}, { body: { title: "Q1" } });
			await t.ok(
				routes.createFeature,
				{},
				{ body: { title: "S", roadmap: "R-1" } },
			);
			await t.ok(routes.updateProject, { key: "gs" }, { body: { name: "G" } });
			await t.ok(
				routes.createRepo,
				{ key: "ur" },
				{ body: { name: "web", path: "web" } },
			);
		}),
	).toEqual([
		{ kind: "roadmap", ids: ["R-1"] },
		{ kind: "feature", ids: ["F-1"] },
		{ kind: "project", ids: ["gs"] },
		{ kind: "project", ids: ["ur"] },
	]);
});

test("moving a feature or roadmap to a project resets clients", async () => {
	await t.ok(routes.createRoadmap, {}, { body: { title: "Q1" } });
	await t.ok(routes.createFeature, {}, { body: { title: "S" } });
	expect(
		await during(async () => {
			await t.ok(
				routes.updateFeature,
				{ ref: "F-1" },
				{ body: { project: "gs" } },
			);
			await t.ok(
				routes.updateRoadmap,
				{ ref: "R-1" },
				{ body: { project: "gs" } },
			);
		}),
	).toEqual([
		{ kind: "reset", ids: [] },
		{ kind: "reset", ids: [] },
	]);
});

test("ideas publish their kind; promoting also the new item, moving a reset", async () => {
	expect(
		await during(async () => {
			await t.ok(routes.createIdea, {}, { body: { title: "a" } });
			await t.ok(routes.dropIdea, { ref: "I-1" });
			await t.ok(routes.restoreIdea, { ref: "I-1" });
			await t.ok(routes.updateIdea, { ref: "I-1" }, { body: { title: "b" } });
			await t.ok(
				routes.promoteIdea,
				{ ref: "i-1" },
				{ body: { to: "feature" } },
			);
			await t.fail(routes.dropIdea, { ref: "I-1" });
			await t.ok(
				routes.updateIdea,
				{ ref: "I-1" },
				{ body: { project: "gs" } },
			);
		}),
	).toEqual([
		...Array(5).fill({ kind: "idea", ids: ["I-1"] }),
		{ kind: "feature", ids: ["F-1"] },
		{ kind: "reset", ids: [] },
	]);
});

test("a brain change reaches the projects using it", async () => {
	await t.ok(routes.createBrain, {}, { body: { name: "b", path: "/b" } });
	await t.ok(routes.updateProject, { key: "ur" }, { body: { brain: "b" } });
	expect(
		await during(() =>
			t.ok(routes.updateBrain, { name: "b" }, { body: { path: "/c" } }),
		),
	).toEqual([{ kind: "project", ids: ["ur"] }]);
});

test("import and project rename reset every client", async () => {
	expect(
		await during(() => t.ok(routes.importUr, {}, { body: FIXTURE })),
	).toEqual([{ kind: "reset", ids: [] }]);
	expect(
		await during(() =>
			t.ok(routes.renameProject, { key: "gs" }, { body: { new_key: "gx" } }),
		),
	).toEqual([{ kind: "reset", ids: [] }]);
});

test("a mutating route registered without emits is refused", () => {
	const mount = mounter(new Hono<AppEnv>(), { hub: new ChangeHub() });
	const route: Route = routes.createView;
	// @ts-expect-error: the type requires emits for a mutating route.
	expect(() => mount(route, () => ({}))).toThrow(
		"POST /api/views is mutating and must declare emits",
	);
});
