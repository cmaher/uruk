import { describe, expect, test } from "vitest";
import type { z } from "zod";
import { dataEnvelope, errorEnvelopeSchema } from "./envelope.js";
import { ERROR_CODES, httpStatusFor } from "./errors.js";
import { importUrResponse } from "./import.js";
import { featureSchema, roadmapSchema } from "./planning.js";
import { createProjectRequest, resolveCwdResponse } from "./projects.js";
import { buildPath, type Route, routes, routeUrl } from "./routes.js";
import {
	createTicketRequest,
	listTicketsQuery,
	moveTicketRequest,
	rankRequest,
	ticketDetailSchema,
	updateTicketRequest,
} from "./tickets.js";

const now = "2026-12-08T20:24:36Z";
const project = {
	key: "gs",
	name: "gstation",
	root_dir: "/src/gs",
	brain: "main",
	brain_section: "projects/gs",
	brain_dir: "/b/main/projects/gs",
	archived_at: now,
	created_at: now,
	updated_at: now,
};
const ticket = {
	id: "gs-42",
	project: "gs",
	repo: "web",
	feature: "F-3",
	parent: "gs-1",
	type: "task",
	status: "open",
	priority: 2,
	rank: "a0",
	title: "Fix move",
	body: "",
	branch: null,
	created_at: now,
	updated_at: now,
	children_total: 2,
	children_closed: 1,
	blocked: false,
	claim: {
		session: 3,
		name: "claude@laptop#3",
		harness: "claude",
		host: "laptop",
		last_seen_at: now,
		stale: false,
		worker: null,
	},
};
const ticketCounts = {
	open: 1,
	in_progress: 0,
	in_review: 2,
	to_verify: 0,
	closed: 3,
};
const feature = {
	id: "gs-F3",
	project: "gs",
	roadmap: "R-1",
	title: "Core",
	body: "",
	status: "planned",
	rank: "a0",
	idea: "gs-I2",
	created_at: now,
	updated_at: now,
	ticket_counts: ticketCounts,
};

const { roadmap: _roadmap, ...planItem } = feature;
const roadmap = {
	...planItem,
	id: "R-1",
	project: null,
	parent: null,
	feature_counts: {
		backlog: 0,
		planned: 1,
		in_progress: 0,
		completed: 0,
		canceled: 0,
	},
};

function roundTrip(schema: z.ZodType, payload: unknown): void {
	expect(schema.parse(JSON.parse(JSON.stringify(payload)))).toEqual(payload);
}

describe("response schemas round-trip", () => {
	test.each([
		[
			"ticket detail",
			ticketDetailSchema,
			{
				...ticket,
				meta: { pr: "12" },
				edges: [{ kind: "blocks", direction: "incoming", other: "gs-7" }],
				activities: [
					{ timestamp: now, author: "chris", message: "started", meta: {} },
				],
			},
		],
		["feature", featureSchema, feature],
		["roadmap", roadmapSchema, roadmap],
		[
			"resolve hit",
			resolveCwdResponse,
			{ project, repo: { project: "gs", name: "web", path: "web" } },
		],
		["resolve miss", resolveCwdResponse, null],
		[
			"import counts",
			importUrResponse,
			{
				imported: { projects: 1, tickets: 3, edges: 2, meta: 1, activities: 4 },
				skipped: {
					lifecycle: 1,
					ticket_comments: 1,
					edges_other: 0,
					edges_missing: 0,
					edges_duplicate: 1,
					meta_other: 0,
					meta_missing: 0,
					activities_missing: 0,
					parents_missing: 0,
					kinds_other: 0,
				},
			},
		],
		[
			"data envelope",
			dataEnvelope(ticketDetailSchema.pick({ id: true })),
			{ data: { id: "gs-42" } },
		],
		[
			"error envelope",
			errorEnvelopeSchema,
			{ error: { code: "not_found", message: "no ticket gs-9" } },
		],
	] as const)("%s", (_, schema, payload) => {
		roundTrip(schema, payload);
	});

	test("timestamps must be UTC with a Z suffix", () => {
		expect(
			ticketDetailSchema.safeParse({
				...ticket,
				meta: {},
				edges: [],
				activities: [],
			}).success,
		).toBe(true);
		const offset = {
			...ticket,
			created_at: "2026-12-08T22:24:36+02:00",
			meta: {},
			edges: [],
			activities: [],
		};
		expect(ticketDetailSchema.safeParse(offset).success).toBe(false);
	});

	test("ticket rejects internal integer ids", () => {
		expect(() =>
			ticketDetailSchema.parse({
				...ticket,
				id: 42,
				meta: {},
				edges: [],
				activities: [],
			}),
		).toThrow();
	});
});

describe("request schemas", () => {
	test("create ticket accepts type aliases and rejects unknown fields", () => {
		roundTrip(createTicketRequest, {
			project: "gs",
			title: "t",
			type: "epic",
			parent: "gs-1",
		});
		expect(
			createTicketRequest.safeParse({ project: "gs", title: "t", projectId: 1 })
				.success,
		).toBe(false);
		expect(
			createTicketRequest.safeParse({ project: "gs", title: "t", priority: 5 })
				.success,
		).toBe(false);
	});

	test("update ticket allows clearing nullable references", () => {
		roundTrip(updateTicketRequest, {
			parent: null,
			repo: null,
			feature: null,
			branch: null,
			force: true,
		});
	});

	test("project keys are lowercase", () => {
		expect(createProjectRequest.safeParse({ key: "gs-web" }).success).toBe(
			true,
		);
		expect(createProjectRequest.safeParse({ key: "F" }).success).toBe(false);
		expect(createProjectRequest.safeParse({ key: "gs-" }).success).toBe(false);
	});

	test("move defaults children to true", () => {
		expect(moveTicketRequest.parse({ project: "ur" })).toEqual({
			project: "ur",
			children: true,
		});
	});

	test("rank takes exactly one of before/after", () => {
		roundTrip(rankRequest, { before: "gs-1" });
		roundTrip(rankRequest, { after: "F-2" });
		expect(rankRequest.safeParse({}).success).toBe(false);
		expect(
			rankRequest.safeParse({ before: "gs-1", after: "gs-2" }).success,
		).toBe(false);
		expect(rankRequest.safeParse({}).error?.issues[0]?.message).toBe(
			"exactly one of before/after is required",
		);
	});

	test("list tickets query parses lists and booleans", () => {
		expect(
			listTicketsQuery.parse({ project: "gs,ur", status: "open", all: "true" }),
		).toEqual({
			project: ["gs", "ur"],
			status: ["open"],
			all: true,
		});
		expect(listTicketsQuery.parse({ status: "open,closed" }).status).toEqual([
			"open",
			"closed",
		]);
		expect(listTicketsQuery.safeParse({ status: "open,nope" }).success).toBe(
			false,
		);
		expect(listTicketsQuery.safeParse({ bogus: "1" }).success).toBe(false);
		expect(listTicketsQuery.safeParse({ all: "yes" }).success).toBe(false);
	});
});

describe("errors", () => {
	test("every code maps to the designed HTTP status", () => {
		expect(
			Object.fromEntries(
				ERROR_CODES.map((code) => [code, httpStatusFor(code)]),
			),
		).toEqual({
			not_found: 404,
			invalid_argument: 400,
			invalid_parent: 400,
			cycle: 409,
			conflict: 409,
			forbidden: 403,
			internal: 500,
		});
	});
});

describe("routes", () => {
	test("method + path pairs are unique", () => {
		const keys = Object.values(routes).map(
			(route) => `${route.method} ${route.path}`,
		);
		expect(new Set(keys).size).toBe(keys.length);
	});

	test("covers exactly the designed routes", () => {
		const pairs = Object.values(routes)
			.map((route) => `${route.method} ${route.path}`)
			.sort();
		expect(pairs).toEqual([
			"DELETE /api/brains/:name",
			"DELETE /api/projects/:key",
			"DELETE /api/projects/:key/repos/:name",
			"DELETE /api/queues/:name/items/:ref",
			"DELETE /api/tickets/:ref/blocks/:blockerRef",
			"DELETE /api/tickets/:ref/links/:otherRef",
			"DELETE /api/tickets/:ref/meta/:key",
			"DELETE /api/views/:ref",
			"GET /api/agents/sessions",
			"GET /api/agents/sessions/:id/inbox",
			"GET /api/agents/workers",
			"GET /api/brain-docs",
			"GET /api/brain-resolve",
			"GET /api/brains",
			"GET /api/brains/:name",
			"GET /api/brains/:name/dream-runs",
			"GET /api/brains/:name/links",
			"GET /api/events",
			"GET /api/features",
			"GET /api/features/:ref",
			"GET /api/health",
			"GET /api/ideas",
			"GET /api/ideas/:ref",
			"GET /api/projects",
			"GET /api/projects/:key",
			"GET /api/projects/:key/deletion",
			"GET /api/projects/:key/repos",
			"GET /api/queues",
			"GET /api/queues/:name",
			"GET /api/queues/:name/next",
			"GET /api/resolve",
			"GET /api/roadmaps",
			"GET /api/roadmaps/:ref",
			"GET /api/settings",
			"GET /api/streams",
			"GET /api/tickets",
			"GET /api/tickets/:ref",
			"GET /api/tickets/:ref/activities",
			"GET /api/tickets/:ref/ready",
			"GET /api/tickets/query",
			"GET /api/views",
			"GET /api/views/:ref",
			"PATCH /api/brains/:name",
			"PATCH /api/features/:ref",
			"PATCH /api/ideas/:ref",
			"PATCH /api/projects/:key",
			"PATCH /api/roadmaps/:ref",
			"PATCH /api/settings",
			"PATCH /api/tickets/:ref",
			"PATCH /api/views/:ref",
			"POST /api/agents/messages",
			"POST /api/agents/sessions",
			"POST /api/agents/sessions/:id/end",
			"POST /api/agents/sessions/:id/heartbeat",
			"POST /api/agents/sessions/:id/queue",
			"POST /api/agents/sessions/:id/turn-end",
			"POST /api/agents/sessions/:id/workers",
			"POST /api/agents/sessions/:id/workers/:worker/beat",
			"POST /api/agents/sessions/:id/workers/:worker/end",
			"POST /api/brain-docs/reindex",
			"POST /api/brains",
			"POST /api/brains/:name/dream-runs",
			"POST /api/brains/:name/dream-runs/finish",
			"POST /api/features",
			"POST /api/features/:ref/rank",
			"POST /api/ideas",
			"POST /api/ideas/:ref/drop",
			"POST /api/ideas/:ref/promote",
			"POST /api/ideas/:ref/restore",
			"POST /api/import/ur",
			"POST /api/projects",
			"POST /api/projects/:key/rename",
			"POST /api/projects/:key/repos",
			"POST /api/queues/:name/items",
			"POST /api/queues/:name/items/:ref/rank",
			"POST /api/roadmaps",
			"POST /api/roadmaps/:ref/rank",
			"POST /api/tickets",
			"POST /api/tickets/:ref/activities",
			"POST /api/tickets/:ref/blocks/:blockerRef",
			"POST /api/tickets/:ref/claim",
			"POST /api/tickets/:ref/links/:otherRef",
			"POST /api/tickets/:ref/move",
			"POST /api/tickets/:ref/rank",
			"POST /api/tickets/:ref/release",
			"POST /api/views",
			"POST /api/views/:ref/rank",
			"PUT /api/tickets/:ref/meta/:key",
		]);
	});

	test("import takes an application/x-ndjson body; everything else defaults to JSON", () => {
		const types = Object.entries(routes).map(([name, route]) => [
			name,
			"contentType" in route ? route.contentType : "application/json",
		]);
		expect(types.filter(([, type]) => type !== "application/json")).toEqual([
			["importUr", "application/x-ndjson"],
		]);
	});

	test("only the event stream is not a JSON response", () => {
		const streams = Object.entries(routes)
			.filter(
				([, route]) =>
					((route as Route).responseType ?? "application/json") !==
					"application/json",
			)
			.map(([name]) => name);
		expect(streams).toEqual(["events"]);
	});

	test("routeUrl adds the defined query entries to the built path", () => {
		expect(routeUrl(routes.getTicket, { params: { ref: "gs-1" } })).toBe(
			"/api/tickets/gs-1",
		);
		expect(
			routeUrl(routes.queryTickets, {
				query: { q: "is:ready a&b", limit: 5, offset: undefined },
			}),
		).toBe("/api/tickets/query?q=is%3Aready+a%26b&limit=5");
		expect(routeUrl(routes.listTickets, { query: {} })).toBe("/api/tickets");
	});

	test("buildPath encodes params and rejects missing ones", () => {
		expect(buildPath(routes.setMeta.path, { ref: "gs-1", key: "a/b" })).toBe(
			"/api/tickets/gs-1/meta/a%2Fb",
		);
		expect(() => buildPath(routes.getTicket.path)).toThrow(
			/missing path param :ref/,
		);
	});
});
