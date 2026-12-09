// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { TOKEN_KEY } from "../auth.js";
import { errorResponse, fakeApi, renderAt } from "../test/harness.js";
import { LOGIN_HELP_PATH, LoginPage } from "./LoginPage.js";

afterEach(() => localStorage.clear());

/** The server accepts only `valid` tokens on health. */
function loginAt(url: string, valid: readonly string[]) {
	const fake = fakeApi({
		"GET /api/health": () => ({ status: "ok" }),
	});
	const fetchImpl: typeof fetch = async (input, init) => {
		const auth = new Headers(init?.headers).get("authorization") ?? "";
		const token = auth.replace(/^Bearer /, "");
		if (!valid.includes(token))
			return errorResponse(401, "unauthenticated", "bad token");
		return fake.fetchImpl(input, init);
	};
	const { router } = renderAt(
		[
			{ path: "/login", element: <LoginPage /> },
			{ path: "*", element: null },
		],
		url,
		fetchImpl,
	);
	return router;
}

describe("LoginPage", () => {
	it("stores a #token that health accepts, drops it from the URL, and goes home", async () => {
		const router = loginAt("/login#token=tok-abc", ["tok-abc"]);
		await expect.poll(() => router.state.location.pathname).toBe("/");
		expect(localStorage.getItem(TOKEN_KEY)).toBe("tok-abc");
		expect(router.state.location.hash).toBe("");
		expect(router.state.historyAction).toBe("REPLACE");
	});

	it("replaces an old stored token with a working new one", async () => {
		localStorage.setItem(TOKEN_KEY, "old");
		const router = loginAt("/login#token=new", ["old", "new"]);
		await expect.poll(() => router.state.location.pathname).toBe("/");
		expect(localStorage.getItem(TOKEN_KEY)).toBe("new");
	});

	it("keeps a working old token when the new one is refused", async () => {
		localStorage.setItem(TOKEN_KEY, "old");
		const router = loginAt("/login#token=stale-link", ["old"]);
		await expect.poll(() => router.state.location.pathname).toBe("/");
		expect(localStorage.getItem(TOKEN_KEY)).toBe("old");
	});

	it("goes to login help when neither the new nor the old token works", async () => {
		localStorage.setItem(TOKEN_KEY, "old");
		const router = loginAt("/login#token=stale-link", []);
		await expect
			.poll(() => router.state.location.pathname)
			.toBe(LOGIN_HELP_PATH);
		expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
	});

	it("without a hash: home with a stored token, else login help", async () => {
		localStorage.setItem(TOKEN_KEY, "tok");
		const home = loginAt("/login", []);
		await expect.poll(() => home.state.location.pathname).toBe("/");
		localStorage.clear();
		const help = loginAt("/login#token=", []);
		await expect.poll(() => help.state.location.pathname).toBe(LOGIN_HELP_PATH);
	});
});
