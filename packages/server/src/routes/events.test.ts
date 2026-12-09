import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAdaptorServer } from "@hono/node-server";
import { routes } from "@uruk/contract";
import { testManagers } from "@uruk/core";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createApp } from "../app.js";
import { SOCKET_ENV } from "../auth.js";
import { ChangeHub } from "../changes.js";

const TOKEN = "t".repeat(43);
let dir: string;
let hub: ChangeHub;
let app: ReturnType<typeof createApp>;
let server: Server | undefined;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "uruk-events-"));
	writeFileSync(join(dir, "token"), TOKEN);
	hub = new ChangeHub();
	app = createApp(testManagers(), {
		hub,
		tokenPath: join(dir, "token"),
		heartbeatMs: 30,
	});
});

afterEach(async () => {
	if (server) {
		const s = server;
		server = undefined;
		s.closeAllConnections();
		await new Promise((resolve) => s.close(resolve));
	}
	rmSync(dir, { recursive: true, force: true });
});

/** Reads an event stream as raw blocks (each ended by a blank line). */
function blocks(body: ReadableStream<Uint8Array>) {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	return {
		async next(): Promise<string> {
			for (;;) {
				const end = buffer.indexOf("\n\n");
				if (end >= 0) {
					const block = buffer.slice(0, end);
					buffer = buffer.slice(end + 2);
					return block;
				}
				const { done, value } = await reader.read();
				if (done) throw new Error("stream ended");
				buffer += decoder.decode(value, { stream: true });
			}
		},
		/** The next `data:` message, skipping heartbeats, parsed. */
		async event(): Promise<unknown> {
			for (;;) {
				const block = await this.next();
				if (block.startsWith("data: ")) return JSON.parse(block.slice(6));
			}
		},
		cancel: () => reader.cancel(),
	};
}

const socketRequest = (path: string, init: RequestInit = {}) =>
	app.request(path, init, SOCKET_ENV);

const post = (path: string, body: unknown) =>
	socketRequest(path, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});

async function until(check: () => boolean): Promise<void> {
	for (let i = 0; i < 200 && !check(); i++) {
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
	expect(check()).toBe(true);
}

test("the socket stream carries each successful change, never a failed one", async () => {
	const res = await socketRequest(routes.events.path);
	expect(res.status).toBe(200);
	expect(res.headers.get("content-type")).toContain("text/event-stream");
	const stream = blocks(res.body as ReadableStream<Uint8Array>);
	await until(() => hub.size === 1);
	expect((await post("/api/projects", { key: "BAD" })).status).toBe(400);
	expect((await post("/api/projects", { key: "gs" })).status).toBe(200);
	expect(await stream.event()).toEqual({ kind: "project", ids: ["gs"] });
	expect(
		(await post("/api/views", { name: "V", query: "is:ready" })).status,
	).toBe(200);
	expect(await stream.event()).toEqual({ kind: "view", ids: ["V-1"] });
	await stream.cancel();
});

test("heartbeat comments keep the stream alive", async () => {
	const res = await socketRequest(routes.events.path);
	const stream = blocks(res.body as ReadableStream<Uint8Array>);
	// The opening comment, then at least two heartbeats.
	for (let i = 0; i < 3; i++) expect(await stream.next()).toBe(":");
	await stream.cancel();
});

test("cancelling the stream removes the subscriber and its timer", async () => {
	const res = await socketRequest(routes.events.path);
	const stream = blocks(res.body as ReadableStream<Uint8Array>);
	await stream.next();
	expect(hub.size).toBe(1);
	await stream.cancel();
	await until(() => hub.size === 0);
});

async function listen(): Promise<string> {
	const tcp = createAdaptorServer({ fetch: app.fetch }) as Server;
	server = tcp;
	await new Promise<void>((resolve) => tcp.listen(0, "127.0.0.1", resolve));
	return `http://127.0.0.1:${(tcp.address() as AddressInfo).port}`;
}

test("over TCP the stream needs the bearer token", async () => {
	const url = await listen();
	const res = await fetch(url + routes.events.path);
	expect(res.status).toBe(401);
	expect(await res.json()).toMatchObject({
		error: { code: "unauthenticated" },
	});
	expect(hub.size).toBe(0);
});

test("over TCP a client that disconnects is unsubscribed", async () => {
	const url = await listen();
	const controller = new AbortController();
	const res = await fetch(url + routes.events.path, {
		headers: { authorization: `Bearer ${TOKEN}` },
		signal: controller.signal,
	});
	expect(res.status).toBe(200);
	const stream = blocks(res.body as ReadableStream<Uint8Array>);
	await stream.next();
	expect(hub.size).toBe(1);
	expect((await post("/api/projects", { key: "gs" })).status).toBe(200);
	expect(await stream.event()).toEqual({ kind: "project", ids: ["gs"] });
	controller.abort();
	await until(() => hub.size === 0);
});
