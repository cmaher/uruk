import { readFileSync } from "node:fs";
import { routes } from "@uruk/contract";
import { expect, test } from "vitest";
import { testApp } from "../testing.js";
import { IMPORT_MAX_BYTES } from "./import.js";

const FIXTURE = readFileSync(
	new URL("../../../core/test/fixtures/ur-export.jsonl", import.meta.url),
	"utf8",
);

test("POST /import/ur imports a JSONL body and the ur IDs resolve", async () => {
	const t = testApp();
	const result = await t.ok(routes.importUr, {}, { body: FIXTURE });
	expect(result.imported).toMatchObject({ projects: 2, tickets: 10 });
	expect(result.skipped).toMatchObject({ ticket_comments: 1 });
	expect(await t.ok(routes.getTicket, { ref: "ur-k3x9a" })).toMatchObject({
		title: "Import pipeline",
	});
});

test("import errors map to invalid_argument and conflict", async () => {
	const t = testApp();
	expect(await t.fail(routes.importUr, {}, { body: "" })).toMatchObject({
		status: 400,
		code: "invalid_argument",
	});
	expect(await t.fail(routes.importUr, {}, { body: "{oops" })).toMatchObject({
		status: 400,
		code: "invalid_argument",
		message: expect.stringMatching(/^line 1: invalid JSON/),
	});
	await t.ok(routes.importUr, {}, { body: FIXTURE });
	expect(await t.fail(routes.importUr, {}, { body: FIXTURE })).toMatchObject({
		status: 409,
		code: "conflict",
	});
});

test("a body over the size limit is rejected before parsing", async () => {
	const t = testApp();
	const res = await t.request(routes.importUr.path, {
		method: "POST",
		headers: {
			"content-type": "application/x-ndjson",
			"content-length": String(IMPORT_MAX_BYTES + 1),
		},
		body: "x",
	});
	expect(res.status).toBe(400);
	expect(await res.json()).toMatchObject({
		error: { code: "invalid_argument", message: "import body exceeds 100 MB" },
	});
});
