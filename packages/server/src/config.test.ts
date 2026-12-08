import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { loadConfig } from "./config.js";

let home: string;

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "uruk-config-"));
});

afterEach(() => {
	rmSync(home, { recursive: true, force: true });
});

test("defaults to ~/.uruk without URUK_HOME", () => {
	expect(loadConfig({})).toEqual({
		home: join(homedir(), ".uruk"),
		socketPath: join(homedir(), ".uruk", "server.sock"),
		dbPath: join(homedir(), ".uruk", "uruk.db"),
	});
});

test("URUK_HOME relocates everything when config.toml is absent", () => {
	expect(loadConfig({ URUK_HOME: home })).toEqual({
		home,
		socketPath: join(home, "server.sock"),
		dbPath: join(home, "uruk.db"),
	});
});

test("config.toml overrides paths; relative ones resolve against home", () => {
	writeFileSync(
		join(home, "config.toml"),
		'socket_path = "/run/u.sock"\ndb_path = "data/u.db"\n',
	);
	expect(loadConfig({ URUK_HOME: home })).toMatchObject({
		socketPath: "/run/u.sock",
		dbPath: join(home, "data", "u.db"),
	});
});

test("~/ in config paths expands to the user's home", () => {
	writeFileSync(join(home, "config.toml"), 'socket_path = "~/u/s.sock"\n');
	expect(loadConfig({ URUK_HOME: home }).socketPath).toBe(
		join(homedir(), "u", "s.sock"),
	);
});

test("unknown keys and bad TOML are rejected", () => {
	writeFileSync(join(home, "config.toml"), 'port = "1"\n');
	expect(() => loadConfig({ URUK_HOME: home })).toThrow("invalid config");
	writeFileSync(join(home, "config.toml"), "socket_path = \n");
	expect(() => loadConfig({ URUK_HOME: home })).toThrow("invalid config");
});
