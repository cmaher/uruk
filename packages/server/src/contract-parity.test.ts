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
	["EDGE_KINDS", contract.EDGE_KINDS, core.EDGE_KINDS],
	["DREAM_OUTCOMES", contract.DREAM_OUTCOMES, core.DREAM_OUTCOMES],
	["LINK_KINDS", contract.LINK_KINDS, core.LINK_KINDS],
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
