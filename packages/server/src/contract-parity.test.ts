import * as contract from "@uruk/contract";
import * as core from "@uruk/core";
import { expect, test } from "vitest";

// contract must not import core, so it mirrors core's string unions; the server
// depends on both and checks they have not drifted apart.
test.each([
	["ERROR_CODES", contract.ERROR_CODES, core.ERROR_CODES],
	["TICKET_TYPES", contract.TICKET_TYPES, core.TICKET_TYPES],
	["TICKET_STATUSES", contract.TICKET_STATUSES, core.TICKET_STATUSES],
	["PLAN_STATUSES", contract.PLAN_STATUSES, core.PLAN_STATUSES],
	["IDEA_STATUSES", contract.IDEA_STATUSES, core.IDEA_STATUSES],
	["EDGE_KINDS", contract.EDGE_KINDS, core.EDGE_KINDS],
	["AGENT_HARNESSES", contract.AGENT_HARNESSES, core.AGENT_HARNESSES],
	["STREAM_STATES", contract.STREAM_STATES, core.STREAM_STATES],
	["DREAM_OUTCOMES", contract.DREAM_OUTCOMES, core.DREAM_OUTCOMES],
	["LINK_KINDS", contract.LINK_KINDS, core.LINK_KINDS],
	["VIEW_COLUMNS", contract.VIEW_COLUMNS, core.VIEW_COLUMNS],
	["PRIORITIES", contract.PRIORITIES, core.PRIORITIES],
	[
		"settings keys",
		Object.keys(contract.uiSettingsSchema.shape),
		core.UI_SETTING_KEYS,
	],
])("contract %s matches core", (_, fromContract, fromCore) => {
	expect([...fromContract]).toEqual([...fromCore]);
});

test("contract priority range matches core PRIORITIES and default", () => {
	const accepted = [-1, 0, 1, 2, 3, 4, 5].filter(
		(n) => contract.prioritySchema.safeParse(n).success,
	);
	expect(accepted).toEqual([...core.PRIORITIES]);
	expect(contract.DEFAULT_PRIORITY).toBe(core.DEFAULT_PRIORITY);
});

test("DAISYUI_THEMES is every theme of the installed daisyui package", async () => {
	const url = new URL(
		"../../web/node_modules/daisyui/theme/object.js",
		import.meta.url,
	);
	const themes = (await import(url.href)) as { default: object };
	expect([...contract.DAISYUI_THEMES]).toEqual(
		Object.keys(themes.default).sort(),
	);
});

test("core's query compiler and the CLI share contract DEFAULT_QUERY_STATUSES", () => {
	expect([...contract.DEFAULT_QUERY_STATUSES]).toEqual([
		"open",
		"in_progress",
		"in_review",
	]);
	for (const status of contract.DEFAULT_QUERY_STATUSES) {
		expect(core.TICKET_STATUSES).toContain(status);
	}
	const m = core.testManagers();
	m.projects.add({ key: "gs" });
	for (const status of core.TICKET_STATUSES) {
		const { id } = m.tickets.create({ project: "gs", title: status });
		m.tickets.update(id, { status });
	}
	const matched = m.tickets
		.query(core.parseTicketQuery(""))
		.tickets.map((t) => t.status);
	expect(matched.sort()).toEqual([...contract.DEFAULT_QUERY_STATUSES].sort());
});
