import { routes } from "@uruk/contract";
import { beforeEach, expect, test } from "vitest";
import { type TestApp, testApp } from "../testing.js";

let t: TestApp;

beforeEach(() => {
	t = testApp();
});

test("features: create, get, list, update and rank", async () => {
	await t.ok(routes.createRoadmap, {}, { body: { title: "Q1" } });
	expect(
		await t.ok(
			routes.createFeature,
			{},
			{
				body: { title: "Search", roadmap: "R-1", status: "planned" },
			},
		),
	).toMatchObject({ id: "F-1", roadmap: "R-1", status: "planned" });
	await t.ok(
		routes.createFeature,
		{},
		{ body: { title: "Sync", roadmap: "R-1" } },
	);

	await t.ok(routes.createProject, {}, { body: { key: "gs" } });
	await t.ok(
		routes.createTicket,
		{},
		{
			body: { project: "gs", title: "x", feature: "F-1" },
		},
	);
	expect(await t.ok(routes.getFeature, { ref: "F-1" })).toMatchObject({
		ticket_counts: { open: 1 },
	});

	expect(
		(await t.ok(routes.listFeatures, {}, { query: { roadmap: "R-1" } })).map(
			(f) => f.id,
		),
	).toEqual(["F-1", "F-2"]);
	expect(
		await t.ok(routes.listFeatures, {}, { query: { status: "planned" } }),
	).toHaveLength(1);
	expect(
		await t.ok(
			routes.listFeatures,
			{},
			{ query: { status: "planned,backlog" } },
		),
	).toHaveLength(2);
	expect(
		await t.ok(
			routes.updateFeature,
			{ ref: "F-1" },
			{
				body: { title: "Find", roadmap: null },
			},
		),
	).toMatchObject({ title: "Find", roadmap: null });
	await t.ok(
		routes.updateFeature,
		{ ref: "F-1" },
		{ body: { roadmap: "R-1" } },
	);
	await t.ok(routes.rankFeature, { ref: "F-2" }, { body: { before: "F-1" } });
	expect(
		(await t.ok(routes.listFeatures, {}, { query: { roadmap: "R-1" } })).map(
			(f) => f.id,
		),
	).toEqual(["F-2", "F-1"]);
});

test("feature errors: not_found and invalid status", async () => {
	expect(await t.fail(routes.getFeature, { ref: "F-9" })).toMatchObject({
		status: 404,
		code: "not_found",
	});
	expect(
		await t.fail(
			routes.createFeature,
			{},
			{ body: { title: "x", status: "done" } },
		),
	).toMatchObject({ status: 400, code: "invalid_argument" });
});

test("roadmaps: create, get, list, update and rank", async () => {
	await t.ok(routes.createRoadmap, {}, { body: { title: "2027" } });
	expect(
		await t.ok(
			routes.createRoadmap,
			{},
			{ body: { title: "Q1", parent: "R-1" } },
		),
	).toMatchObject({ id: "R-2", parent: "R-1" });
	await t.ok(
		routes.createRoadmap,
		{},
		{ body: { title: "Q2", parent: "R-1" } },
	);
	await t.ok(
		routes.createFeature,
		{},
		{ body: { title: "f", roadmap: "R-2" } },
	);

	expect(await t.ok(routes.getRoadmap, { ref: "R-1" })).toMatchObject({
		feature_counts: { backlog: 1 },
	});
	expect(
		(await t.ok(routes.listRoadmaps, {}, { query: { parent: "R-1" } })).map(
			(r) => r.id,
		),
	).toEqual(["R-2", "R-3"]);
	expect(
		await t.ok(
			routes.listRoadmaps,
			{},
			{ query: { status: "backlog,canceled" } },
		),
	).toHaveLength(3);
	expect(
		await t.ok(
			routes.updateRoadmap,
			{ ref: "R-3" },
			{
				body: { status: "in_progress" },
			},
		),
	).toMatchObject({ status: "in_progress" });
	await t.ok(routes.rankRoadmap, { ref: "R-3" }, { body: { before: "R-2" } });
	expect(
		(await t.ok(routes.listRoadmaps, {}, { query: { parent: "R-1" } })).map(
			(r) => r.id,
		),
	).toEqual(["R-3", "R-2"]);
});

test("reparenting a roadmap under its descendant is a 409 cycle", async () => {
	await t.ok(routes.createRoadmap, {}, { body: { title: "top" } });
	await t.ok(
		routes.createRoadmap,
		{},
		{ body: { title: "mid", parent: "R-1" } },
	);
	expect(
		await t.fail(
			routes.updateRoadmap,
			{ ref: "R-1" },
			{ body: { parent: "R-2" } },
		),
	).toMatchObject({ status: 409, code: "cycle" });
	expect(await t.fail(routes.getRoadmap, { ref: "R-9" })).toMatchObject({
		status: 404,
		code: "not_found",
	});
});

test("planning items in projects: create, filter, move, old IDs", async () => {
	await t.ok(routes.createProject, {}, { body: { key: "gs" } });
	await t.ok(
		routes.createRoadmap,
		{},
		{ body: { title: "Q1", project: "gs" } },
	);
	const feature = (body: Record<string, unknown>) =>
		t.ok(routes.createFeature, {}, { body: { title: "f", ...body } });
	expect(await feature({ roadmap: "gs-R1" })).toMatchObject({
		id: "gs-F1",
		project: "gs",
	});
	expect(await feature({ roadmap: "gs-R1", project: null })).toMatchObject({
		id: "F-1",
		project: null,
		roadmap: "gs-R1",
	});
	const list = async (query: Record<string, string>) =>
		(await t.ok(routes.listFeatures, {}, { query })).map((f) => f.id);
	expect(await list({})).toEqual(["gs-F1", "F-1"]);
	expect(await list({ project: "gs" })).toEqual(["gs-F1"]);
	expect(await list({ general: "true" })).toEqual(["F-1"]);
	expect(
		await t.fail(
			routes.listRoadmaps,
			{},
			{ query: { project: "gs", general: "true" } },
		),
	).toMatchObject({ status: 400, code: "invalid_argument" });
	expect(
		await t.fail(
			routes.createFeature,
			{},
			{ body: { title: "x", project: "zz" } },
		),
	).toMatchObject({ status: 404, code: "not_found" });

	await t.ok(
		routes.createTicket,
		{},
		{ body: { project: "gs", title: "t", feature: "F-1" } },
	);
	expect(
		await t.ok(
			routes.updateFeature,
			{ ref: "F-1" },
			{ body: { project: "gs" } },
		),
	).toMatchObject({ id: "gs-F2", project: "gs" });
	expect(await t.ok(routes.getFeature, { ref: "f-1" })).toMatchObject({
		id: "gs-F2",
	});
	for (const ref of ["F-1", "gs-f2"]) {
		const { tickets } = await t.ok(
			routes.queryTickets,
			{},
			{ query: { q: `feature:${ref}` } },
		);
		expect(tickets.map((x) => x.feature)).toEqual(["gs-F2"]);
	}
});
