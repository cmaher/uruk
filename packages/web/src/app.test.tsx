// @vitest-environment happy-dom
import { waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { routeTree } from "./app.js";
import { fakeApi, NOW, renderAt } from "./test/harness.js";

describe("routes", () => {
	it.each(["/login#token=abc", "/login-help"])(
		"%s is not a page: it falls through to the first view",
		async (path) => {
			const fake = fakeApi({
				"GET /api/events": () => new Response(new ReadableStream()),
				"GET /api/settings": () => ({ theme: null }),
				"GET /api/projects": () => [],
				"GET /api/features": () => [],
				"GET /api/tickets/query": () => ({ tickets: [], total: 0 }),
				"GET /api/views": () => [
					{
						id: "V-1",
						name: "Open",
						query: "",
						columns: [],
						rank: "a0",
						created_at: NOW,
						updated_at: NOW,
					},
				],
			});
			const { router } = renderAt(routeTree, path, fake.fetchImpl);
			await waitFor(() =>
				expect(router.state.location.pathname).toBe("/v/V-1"),
			);
		},
	);
});
