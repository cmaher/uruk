import { ERROR_CODES, httpStatusFor, routes } from "@uruk/contract";
import { UrukError } from "@uruk/core";
import { afterEach, expect, test, vi } from "vitest";
import { testApp } from "./testing.js";

afterEach(() => {
	vi.restoreAllMocks();
});

test("health is a contract route", async () => {
	const t = testApp();
	expect(await t.ok(routes.health)).toEqual({ status: "ok" });
});

test("in tests, a response with keys the contract lacks is a failure", async () => {
	const t = testApp();
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(t.m.projects, "list").mockReturnValue([
		{
			key: "gs",
			name: "gs",
			root_dir: null,
			created_at: null,
			updated_at: null,
			secret_id: 7,
		} as never,
	]);
	expect(await t.fail(routes.listProjects)).toMatchObject({
		status: 500,
		code: "internal",
	});
});

test("unknown query parameters are rejected by name", async () => {
	const t = testApp();
	const err = await t.fail(routes.listTickets, {}, { query: { bogus: "1" } });
	expect(err).toMatchObject({ status: 400, code: "invalid_argument" });
	expect(err.message).toContain("bogus");
});

test("a repeated query parameter asks for a comma-separated list", async () => {
	const { app } = testApp();
	const res = await app.request("/tickets?status=open&status=closed");
	expect(res.status).toBe(400);
	expect(await res.json()).toEqual({
		error: {
			code: "invalid_argument",
			message:
				"query parameter status given more than once; use a comma-separated list",
		},
	});
});

test("an invalid rank body says exactly one of before/after is required", async () => {
	const t = testApp();
	for (const body of [{}, { before: "gs-1", after: "gs-2" }]) {
		const err = await t.fail(routes.rankTicket, { ref: "gs-1" }, { body });
		expect(err).toMatchObject({ status: 400, code: "invalid_argument" });
		expect(err.message).toContain("exactly one of before/after is required");
	}
});

test("unknown route is a not_found envelope", async () => {
	const { app } = testApp();
	const res = await app.request("/nope");
	expect(res.status).toBe(404);
	expect(await res.json()).toEqual({
		error: { code: "not_found", message: "no route for GET /nope" },
	});
});

test.each(ERROR_CODES)("UrukError %s maps to its status", async (code) => {
	const t = testApp();
	vi.spyOn(t.m.projects, "list").mockImplementation(() => {
		throw new UrukError(code, `boom ${code}`);
	});
	expect(await t.fail(routes.listProjects)).toEqual({
		status: httpStatusFor(code),
		code,
		message: `boom ${code}`,
	});
});

test("unknown error is 500 internal without leaking details", async () => {
	const t = testApp();
	const log = vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(t.m.projects, "list").mockImplementation(() => {
		throw new Error("secret detail");
	});
	expect(await t.fail(routes.listProjects)).toEqual({
		status: 500,
		code: "internal",
		message: "internal server error",
	});
	expect(log).toHaveBeenCalledOnce();
	expect(String(log.mock.calls[0]?.[1])).toContain("secret detail");
});

test("body failing the contract schema is 400 invalid_argument", async () => {
	const t = testApp();
	const err = await t.fail(routes.createProject, {}, { body: { key: "BAD" } });
	expect(err.status).toBe(400);
	expect(err.code).toBe("invalid_argument");
	expect(err.message).toContain("body.key");
});

test("unknown body field is rejected", async () => {
	const t = testApp();
	const err = await t.fail(
		routes.createProject,
		{},
		{ body: { key: "ok", extra: 1 } },
	);
	expect(err.code).toBe("invalid_argument");
});

test("malformed or missing JSON body is 400 invalid_argument", async () => {
	const { app } = testApp();
	for (const body of ["{not json", undefined]) {
		const res = await app.request("/projects", { method: "POST", body });
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({
			error: { code: "invalid_argument", message: "request body must be JSON" },
		});
	}
});

test("query failing the contract schema is 400 invalid_argument", async () => {
	const t = testApp();
	const err = await t.fail(routes.resolveCwd);
	expect(err.status).toBe(400);
	expect(err.message).toContain("query.cwd");
});
