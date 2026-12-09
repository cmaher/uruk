// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { TOKEN_KEY } from "../auth.js";
import { LOGIN_HELP_PATH, LoginPage } from "./LoginPage.js";

afterEach(() => {
	cleanup();
	localStorage.clear();
});

function loginAt(url: string) {
	const router = createMemoryRouter(
		[
			{ path: "/login", element: <LoginPage /> },
			{ path: "*", element: null },
		],
		{ initialEntries: ["/", url], initialIndex: 1 },
	);
	render(<RouterProvider router={router} />);
	return router;
}

describe("LoginPage", () => {
	it("stores the #token, drops it from the URL and history, and goes home", async () => {
		const router = loginAt("/login#token=tok-abc");
		await expect.poll(() => router.state.location.pathname).toBe("/");
		expect(localStorage.getItem(TOKEN_KEY)).toBe("tok-abc");
		expect(router.state.location.hash).toBe("");
		expect(router.state.historyAction).toBe("REPLACE");
		await router.navigate(-1);
		expect(router.state.location.hash).toBe("");
	});

	it("replaces an old stored token", async () => {
		localStorage.setItem(TOKEN_KEY, "old");
		const router = loginAt("/login#token=new");
		await expect.poll(() => router.state.location.pathname).toBe("/");
		expect(localStorage.getItem(TOKEN_KEY)).toBe("new");
	});

	it("goes home without a hash when a token is already stored", async () => {
		localStorage.setItem(TOKEN_KEY, "tok");
		const router = loginAt("/login");
		await expect.poll(() => router.state.location.pathname).toBe("/");
	});

	it("sends a visitor with no token to login help", async () => {
		const router = loginAt("/login#token=");
		await expect
			.poll(() => router.state.location.pathname)
			.toBe(LOGIN_HELP_PATH);
		expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
	});
});
