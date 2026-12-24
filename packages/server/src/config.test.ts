import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { loadConfig } from "./config.js";

let home: string;

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "uruk-config-"));
});

afterEach(() => {
	rmSync(home, { recursive: true, force: true });
});

test("defaults to ~/.uruk without URUK_HOME", () => {
	// A fake HOME (os.homedir reads it), so the real ~/.uruk/config.toml is never read.
	vi.stubEnv("HOME", home);
	try {
		expect(homedir()).toBe(home);
		expect(loadConfig({})).toEqual({
			home: join(home, ".uruk"),
			socketPath: join(home, ".uruk", "server.sock"),
			dbPath: join(home, ".uruk", "uruk.db"),
			httpHost: "127.0.0.1",
			wakeIdle: true,
		});
	} finally {
		vi.unstubAllEnvs();
	}
});

test("URUK_HOME relocates everything when config.toml is absent", () => {
	expect(loadConfig({ URUK_HOME: home })).toEqual({
		home,
		socketPath: join(home, "server.sock"),
		dbPath: join(home, "uruk.db"),
		httpHost: "127.0.0.1",
		wakeIdle: true,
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

test("http_port and http_host enable a loopback TCP listener", () => {
	writeFileSync(
		join(home, "config.toml"),
		'http_port = 7477\nhttp_host = "::1"\n',
	);
	expect(loadConfig({ URUK_HOME: home })).toMatchObject({
		httpPort: 7477,
		httpHost: "::1",
	});
	writeFileSync(join(home, "config.toml"), 'http_host = "127.0.0.2"\n');
	expect(loadConfig({ URUK_HOME: home }).httpHost).toBe("127.0.0.2");
});

test.each(["0.0.0.0", "::", "192.168.1.5", "100.64.0.1", "example.com"])(
	"non-loopback http_host %s is refused",
	(host) => {
		writeFileSync(join(home, "config.toml"), `http_host = "${host}"\n`);
		expect(() => loadConfig({ URUK_HOME: home })).toThrow(
			`http_host ${host} is not a loopback address`,
		);
	},
);

test.each(["0", "70000", '"7477"', "74.5"])(
	"http_port %s is invalid",
	(port) => {
		writeFileSync(join(home, "config.toml"), `http_port = ${port}\n`);
		expect(() => loadConfig({ URUK_HOME: home })).toThrow("invalid config");
	},
);

test("[remote] (for the CLI) is parsed and must have exactly url", () => {
	const path = join(home, "config.toml");
	writeFileSync(path, '[remote]\nurl = "https://h:7477"\n');
	expect(loadConfig({ URUK_HOME: home }).remote).toEqual({
		url: "https://h:7477",
	});
	writeFileSync(path, '[remote]\nurl = "https://h:7477"\nother = "x"\n');
	expect(() => loadConfig({ URUK_HOME: home })).toThrow("invalid config");
});

test("a leftover [remote] token is a clear error, never silently accepted", () => {
	writeFileSync(
		join(home, "config.toml"),
		'[remote]\nurl = "https://h:7477"\ntoken = "t"\n',
	);
	expect(() => loadConfig({ URUK_HOME: home })).toThrow(
		"[remote] token: authentication was removed from uruk; delete `token`",
	);
});

test.each([
	["unquoted", "[remote]\nurl = https://h\n"],
	["unterminated", '[remote]\nurl = "https://h\n'],
])("a %s value is a one-line error naming line and column", (_name, text) => {
	writeFileSync(join(home, "config.toml"), text);
	let message = "";
	try {
		loadConfig({ URUK_HOME: home });
	} catch (err) {
		message = (err as Error).message;
	}
	expect(message).toMatch(/^invalid config .*: .+ at line 2, column \d+$/);
});

test("[agents] wake_idle defaults to true and can be turned off", () => {
	const path = join(home, "config.toml");
	expect(loadConfig({ URUK_HOME: home }).wakeIdle).toBe(true);
	writeFileSync(path, "[agents]\nwake_idle = false\n");
	expect(loadConfig({ URUK_HOME: home }).wakeIdle).toBe(false);
	writeFileSync(path, '[agents]\nwake_idle = "no"\n');
	expect(() => loadConfig({ URUK_HOME: home })).toThrow("invalid config");
});
