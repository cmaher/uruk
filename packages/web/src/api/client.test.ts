// @vitest-environment happy-dom
import { routes } from "@uruk/contract";
import { createMemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createQueryClient,
	LOGIN_HELP_PATH,
	loginHelpRedirect,
} from "../app.js";
import { TOKEN_KEY } from "../auth.js";
import { ToastStore } from "../toast.js";
import {
	ApiClient,
	ApiError,
	apiPath,
	formatError,
	isAbort,
} from "./client.js";

/** A fetch that only settles when its signal aborts. */
const hang: typeof fetch = (_url, init) =>
	new Promise((_, reject) => {
		const signal = init?.signal;
		signal?.addEventListener("abort", () => reject(signal.reason));
	});

function reply(status: number, body: unknown): typeof fetch {
	return vi.fn(
		async () =>
			new Response(typeof body === "string" ? body : JSON.stringify(body), {
				status,
			}),
	);
}

const unauthenticated = {
	error: { code: "unauthenticated", message: "open the link from uruk web" },
};

afterEach(() => localStorage.clear());

describe("ApiClient", () => {
	it("sends the stored token as a bearer header, and none without one", async () => {
		const fetchImpl = reply(200, { data: { status: "ok" } });
		const client = new ApiClient(() => {}, fetchImpl);
		await client.call(routes.health);
		localStorage.setItem(TOKEN_KEY, "tok-1");
		await client.call(routes.health);
		const auth = (n: number) =>
			new Headers(vi.mocked(fetchImpl).mock.calls[n]?.[1]?.headers).get(
				"authorization",
			);
		expect(auth(0)).toBeNull();
		expect(auth(1)).toBe("Bearer tok-1");
		expect(
			vi.mocked(fetchImpl).mock.calls[1]?.[1]?.credentials,
		).toBeUndefined();
	});

	it("sends same-origin requests under /api with params, query and JSON body", async () => {
		const fetchImpl = reply(200, { data: { id: "ur-1" } });
		const client = new ApiClient(() => {}, fetchImpl);
		await client.call(routes.updateTicket, {
			params: { ref: "ur-1" },
			body: { title: "x" },
		});
		await client.call(routes.listTickets, { query: { project: "ur" } });
		expect(fetchImpl).toHaveBeenNthCalledWith(
			1,
			"/api/tickets/ur-1",
			expect.objectContaining({
				method: "PATCH",
				body: '{"title":"x"}',
			}),
		);
		expect(fetchImpl).toHaveBeenNthCalledWith(
			2,
			"/api/tickets?project=ur",
			expect.objectContaining({ method: "GET" }),
		);
	});

	it("returns the envelope data", async () => {
		const client = new ApiClient(
			() => {},
			reply(200, { data: [{ key: "ur" }] }),
		);
		await expect(client.call(routes.listProjects)).resolves.toEqual([
			{ key: "ur" },
		]);
	});

	it("throws ApiError with the envelope code and message", async () => {
		const client = new ApiClient(
			() => {},
			reply(404, { error: { code: "not_found", message: "no ticket ur-9" } }),
		);
		const err = await client
			.call(routes.getTicket, { params: { ref: "ur-9" } })
			.catch((e: unknown) => e);
		expect(err).toBeInstanceOf(ApiError);
		expect(formatError(err)).toBe("error[not_found]: no ticket ur-9");
	});

	it("reports non-envelope failures and network errors", async () => {
		const bad = new ApiClient(() => {}, reply(502, "Bad Gateway"));
		await expect(bad.call(routes.health)).rejects.toMatchObject({
			code: "malformed",
			message: "HTTP 502: Bad Gateway",
		});
		const down = new ApiClient(
			() => {},
			() => Promise.reject(new TypeError("Failed to fetch")),
		);
		await expect(down.call(routes.health)).rejects.toMatchObject({
			code: "unreachable",
		});
	});

	it("clears the stored token and navigates to login help on 401", async () => {
		localStorage.setItem(TOKEN_KEY, "stale");
		const router = createMemoryRouter([{ path: "*", element: null }], {
			initialEntries: ["/projects"],
		});
		const client = new ApiClient(
			loginHelpRedirect(router),
			reply(401, unauthenticated),
		);
		await expect(client.call(routes.listProjects)).rejects.toMatchObject({
			code: "unauthenticated",
			status: 401,
		});
		expect(router.state.location.pathname).toBe(LOGIN_HELP_PATH);
		expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
	});

	it("keeps the token on other errors", async () => {
		localStorage.setItem(TOKEN_KEY, "tok-1");
		const client = new ApiClient(
			() => {},
			reply(403, { error: { code: "forbidden", message: "no" } }),
		);
		await expect(client.call(routes.health)).rejects.toMatchObject({
			status: 403,
		});
		expect(localStorage.getItem(TOKEN_KEY)).toBe("tok-1");
	});

	it("times out as unreachable", async () => {
		const client = new ApiClient(() => {}, hang, 20);
		await expect(client.call(routes.health)).rejects.toMatchObject({
			code: "unreachable",
			message: expect.stringContaining("timed out"),
		});
	});

	it("rethrows a caller abort as-is, not as an ApiError", async () => {
		const client = new ApiClient(() => {}, hang);
		const controller = new AbortController();
		const pending = client.call(
			routes.health,
			{},
			{ signal: controller.signal },
		);
		controller.abort();
		const err = await pending.catch((e: unknown) => e);
		expect(err).not.toBeInstanceOf(ApiError);
		expect(isAbort(err)).toBe(true);
	});

	it("keeps an existing /api prefix", () => {
		expect(apiPath("/api/tickets")).toBe("/api/tickets");
		expect(apiPath("/tickets")).toBe("/api/tickets");
	});
});

describe("ApiClient 401 handling", () => {
	it("leaves a newer token alone when a request with an older one gets 401", async () => {
		localStorage.setItem(TOKEN_KEY, "old");
		const onUnauthenticated = vi.fn();
		const client = new ApiClient(onUnauthenticated, async () => {
			localStorage.setItem(TOKEN_KEY, "new"); // a login finished meanwhile
			return new Response(JSON.stringify(unauthenticated), { status: 401 });
		});
		await expect(client.call(routes.health)).rejects.toMatchObject({
			status: 401,
		});
		expect(localStorage.getItem(TOKEN_KEY)).toBe("new");
		expect(onUnauthenticated).not.toHaveBeenCalled();
	});

	it("does not clear or redirect when a probed token is refused", async () => {
		localStorage.setItem(TOKEN_KEY, "stored");
		const onUnauthenticated = vi.fn();
		const fetchImpl = reply(401, unauthenticated);
		const client = new ApiClient(onUnauthenticated, fetchImpl);
		await expect(
			client.call(routes.health, {}, { token: "probe" }),
		).rejects.toMatchObject({ status: 401 });
		expect(
			new Headers(vi.mocked(fetchImpl).mock.calls[0]?.[1]?.headers).get(
				"authorization",
			),
		).toBe("Bearer probe");
		expect(localStorage.getItem(TOKEN_KEY)).toBe("stored");
		expect(onUnauthenticated).not.toHaveBeenCalled();
	});

	it("replaces the history entry when sending the user to login help", async () => {
		const router = createMemoryRouter([{ path: "*", element: null }], {
			initialEntries: ["/", "/projects"],
			initialIndex: 1,
		});
		const client = new ApiClient(
			loginHelpRedirect(router),
			reply(401, unauthenticated),
		);
		await client.call(routes.listProjects).catch(() => {});
		expect(router.state.location.pathname).toBe(LOGIN_HELP_PATH);
		expect(router.state.historyAction).toBe("REPLACE");
	});
});

describe("createQueryClient", () => {
	it("toasts failed queries and mutations as error[code]: message", async () => {
		const store = new ToastStore();
		const qc = createQueryClient(store);
		await qc
			.fetchQuery({
				queryKey: ["getTicket"],
				queryFn: () =>
					Promise.reject(new ApiError("not_found", "no ticket ur-9", 404)),
			})
			.catch(() => {});
		await qc
			.getMutationCache()
			.build(qc, {
				mutationFn: () =>
					Promise.reject(new ApiError("conflict", "rank clash", 409)),
			})
			.execute(undefined)
			.catch(() => {});
		expect(store.snapshot().map((t) => t.text)).toEqual([
			"error[not_found]: no ticket ur-9",
			"error[conflict]: rank clash",
		]);
	});

	it("does not toast a caller abort", async () => {
		const store = new ToastStore();
		const qc = createQueryClient(store);
		await qc
			.getMutationCache()
			.build(qc, {
				mutationFn: () =>
					Promise.reject(new DOMException("aborted", "AbortError")),
			})
			.execute(undefined)
			.catch(() => {});
		expect(store.snapshot()).toEqual([]);
	});

	it("does not toast a 401", async () => {
		const store = new ToastStore();
		const qc = createQueryClient(store);
		await qc
			.fetchQuery({
				queryKey: ["listProjects"],
				queryFn: () =>
					Promise.reject(new ApiError("unauthenticated", "x", 401)),
			})
			.catch(() => {});
		expect(store.snapshot()).toEqual([]);
	});
});
