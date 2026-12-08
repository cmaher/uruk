import { ERROR_CODES, httpStatusFor, routes } from "@uruk/contract";
import { UrukError } from "@uruk/core";
import { afterEach, expect, test, vi } from "vitest";
import { testApp } from "./testing.js";

afterEach(() => {
	vi.restoreAllMocks();
});

test("GET /health", async () => {
	const { app } = testApp();
	const res = await app.request("/health");
	expect(res.status).toBe(200);
	expect(await res.json()).toEqual({ data: { status: "ok" } });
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
