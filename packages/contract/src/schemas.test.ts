import { describe, expect, test } from "vitest";
import type { z } from "zod";
import { dataEnvelope, errorEnvelopeSchema } from "./envelope.js";
import { ERROR_CODES, httpStatusFor } from "./errors.js";
import { importUrResponse } from "./import.js";
import { featureSchema, roadmapSchema } from "./planning.js";
import { createProjectRequest, resolveCwdResponse } from "./projects.js";
import { buildPath, routes } from "./routes.js";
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
};
const ticketCounts = { open: 1, in_progress: 0, closed: 3 };
const feature = {
	id: "F-3",
	roadmap: "R-1",
	title: "Core",
	body: "",
	status: "planned",
	rank: "a0",
	created_at: now,
	updated_at: now,
	ticket_counts: ticketCounts,
};

const { roadmap: _roadmap, ...planItem } = feature;
const roadmap = {
	...planItem,
	id: "R-1",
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
			{ imported: { ticket: 3 }, skipped: { ticket_comment: 1 } },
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
	});

	test("list tickets query parses lists and booleans", () => {
		expect(
			listTicketsQuery.parse({ project: "gs,ur", status: "open", all: "true" }),
		).toEqual({
			project: ["gs", "ur"],
			status: "open",
			all: true,
		});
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

	test("buildPath encodes params and rejects missing ones", () => {
		expect(buildPath(routes.setMeta.path, { ref: "gs-1", key: "a/b" })).toBe(
			"/tickets/gs-1/meta/a%2Fb",
		);
		expect(() => buildPath(routes.getTicket.path)).toThrow(
			/missing path param :ref/,
		);
	});
});
