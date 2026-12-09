import { mkdirSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Config } from "./config.js";
import { defaultAsOf, harvest, recordHarvest } from "./harvest.js";
import { emptyState, sessionKey } from "./state.js";
import { tempDir } from "./testing.js";
import { formatInstant, parseInstant } from "./time.js";

const HOME = "/home/nobody";
const NOW = new Date();

function setMtime(path: string, secsAgo: number): void {
	const t = (NOW.getTime() - secsAgo * 1000) / 1000;
	utimesSync(path, t, t);
}

function cfg(extra = ""): Config {
	return Config.parse(
		`\`\`\`toml\n[harvest]\ntranscripts = ["t/*"]\nmemory = ["mem"]\n${extra}\`\`\`\n`,
	);
}

const HUMAN = `{"type":"user","origin":{"kind":"human"},"cwd":"/w","timestamp":"T1","message":{"content":"why is X slow?<system-reminder>noise</system-reminder>"}}`;
const TOOL_RESULT = `{"type":"user","message":{"content":[{"type":"tool_result","content":"big output"}]}}`;
const NOTIFY = `{"type":"user","origin":{"kind":"task-notification"},"message":{"content":"<task-notification>x</task-notification>"}}`;
const THINK = `{"type":"assistant","message":{"content":[{"type":"thinking","thinking":"hmm"}]}}`;
const SAY1 = `{"type":"assistant","timestamp":"T2","message":{"content":[{"type":"text","text":"Because Y."}]}}`;
const TOOL_USE = `{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash"}]}}`;
const SAY2 = `{"type":"assistant","message":{"content":[{"type":"text","text":"Fixed."}]}}`;
const SIDE = `{"type":"assistant","isSidechain":true,"message":{"content":[{"type":"text","text":"sub"}]}}`;
const TITLE = `{"type":"ai-title","aiTitle":"Slow X"}`;
const OLD_HUMAN = `{"type":"user","message":{"content":[{"type":"text","text":"and Z?"}]}}`;

describe("harvest", () => {
	it("digests human and assistant prose only", () => {
		const b = tempDir();
		mkdirSync(join(b, "t/a"), { recursive: true });
		const f = join(b, "t/a/s1.jsonl");
		const all = [
			HUMAN,
			TOOL_RESULT,
			NOTIFY,
			THINK,
			SAY1,
			TOOL_USE,
			SAY2,
			SIDE,
			TITLE,
		];
		writeFileSync(f, [...all, OLD_HUMAN, "not json", "42"].join("\n"));
		setMtime(f, 7200);
		const c = cfg("max_message_chars = 9\n");
		const { report } = harvest(b, c, emptyState(), defaultAsOf(c, NOW), HOME);
		expect(report.errors).toEqual([]);
		expect(report.sessions).toHaveLength(1);
		const s = report.sessions[0];
		expect(s).toMatchObject({
			session: "s1",
			title: "Slow X",
			cwd: "/w",
			from_line: 1,
			through_line: 12,
		});
		expect(
			s?.messages.map((m) => [m.line, m.role, m.text, m.truncated ?? false]),
		).toEqual([
			[1, "user", "why is X ", true],
			[5, "assistant", "Because Y", true],
			[10, "user", "and Z?", false],
		]);
	});

	it("cursors, live files, since and max_sessions", () => {
		const b = tempDir();
		mkdirSync(join(b, "t/a"), { recursive: true });
		mkdirSync(join(b, "mem"));
		const mk = (name: string, secsAgo: number) => {
			const p = join(b, "t/a", name);
			writeFileSync(p, `${HUMAN}\n${SAY1}\n`);
			setMtime(p, secsAgo);
			return p;
		};
		const old = mk("old.jsonl", 9000);
		const mid = mk("mid.jsonl", 8000);
		mk("live.jsonl", 10);
		mk("ancient.jsonl", 60 * 60 * 24 * 400);
		writeFileSync(join(b, "t/a/notes.txt"), "x");
		writeFileSync(join(b, "mem/fact.md"), "x");
		setMtime(join(b, "mem/fact.md"), 5000);

		const since = new Date(NOW.getTime() - 30 * 86_400_000);
		const p = (n: number) => String(n).padStart(2, "0");
		const sinceStr = `${since.getFullYear()}-${p(since.getMonth() + 1)}-${p(since.getDate())}`;
		const c = cfg(`max_sessions = 1\nsince = "${sinceStr}"\n`);
		const st = emptyState();
		const asOf = defaultAsOf(c, NOW);
		let h = harvest(b, c, st, asOf, HOME);
		expect(h.report.sessions.map((s) => s.session)).toEqual(["old"]);
		expect(h.report.remaining).toBe(1);
		expect(h.report.memory.map((m) => m.text)).toEqual(["x"]);
		expect(h.report.globs).toHaveLength(2);
		recordHarvest(st, h);
		expect(st.harvest.sessions[sessionKey(old, HOME)]?.lines).toBe(2);

		// Same cutoff again: old is done, mid comes up; memory already listed.
		h = harvest(b, c, st, asOf, HOME);
		expect(h.report.sessions.map((s) => s.session)).toEqual(["mid"]);
		expect(h.report.remaining).toBe(0);
		expect(h.report.memory).toEqual([]);

		// old grows after it was harvested: only the new lines come back.
		writeFileSync(old, `${HUMAN}\n${SAY1}\n${OLD_HUMAN}\n`);
		setMtime(old, 2000);
		const later = BigInt(NOW.getTime() - 30 * 60_000) * 1_000_000n;
		st.harvest.sessions[sessionKey(mid, HOME)] = {
			lines: 2,
			harvested_at: formatInstant(later),
		};
		h = harvest(b, c, st, later, HOME);
		expect(
			h.report.sessions.map((s) => [s.session, s.from_line, s.through_line]),
		).toEqual([["old", 3, 3]]);
		expect(h.report.sessions[0]?.messages[0]?.text).toBe("and Z?");
	});

	it("an undecodable transcript is reported, not fatal", () => {
		const b = tempDir();
		mkdirSync(join(b, "t/a"), { recursive: true });
		const f = join(b, "t/a/bad.jsonl");
		writeFileSync(f, Buffer.from([0xff, 0xfe, 0x0a]));
		setMtime(f, 7200);
		const c = cfg();
		const { report, cursors } = harvest(
			b,
			c,
			emptyState(),
			defaultAsOf(c, NOW),
			HOME,
		);
		expect(report.errors.map((e) => e.path)).toEqual([f]);
		expect(cursors).toEqual([]);
	});

	it("skips symlink loops and unreadable entries instead of failing", () => {
		const b = tempDir();
		mkdirSync(join(b, "t/a"), { recursive: true });
		symlinkSync("loop", join(b, "t/loop"));
		symlinkSync("bad.jsonl", join(b, "t/a/bad.jsonl"));
		const f = join(b, "t/a/s.jsonl");
		writeFileSync(f, `${HUMAN}\n`);
		setMtime(f, 7200);
		const c = cfg();
		const { report } = harvest(b, c, emptyState(), defaultAsOf(c, NOW), HOME);
		expect(report.sessions.map((s) => s.session)).toEqual(["s"]);
	});

	it("** descends into symlinked directories, once around a loop", () => {
		const b = tempDir();
		mkdirSync(join(b, "real"), { recursive: true });
		mkdirSync(join(b, "t"));
		symlinkSync("../real", join(b, "t/link"));
		symlinkSync("..", join(b, "real/up"));
		const f = join(b, "real/s.jsonl");
		writeFileSync(f, `${HUMAN}\n`);
		setMtime(f, 7200);
		const c = Config.parse('```toml\n[harvest]\ntranscripts = ["t/**"]\n```\n');
		const { report } = harvest(b, c, emptyState(), defaultAsOf(c, NOW), HOME);
		expect(report.sessions.map((s) => s.file)).toEqual([
			join(b, "t/link/s.jsonl"),
		]);
	});

	it("trims like Rust and skips lines serde_json rejects", () => {
		const b = tempDir();
		mkdirSync(join(b, "t/a"), { recursive: true });
		const f = join(b, "t/a/s.jsonl");
		const user = (text: string) =>
			JSON.stringify({ type: "user", message: { content: text } });
		writeFileSync(
			f,
			[
				// U+FEFF is not whitespace to Rust: this is not a harness message.
				user("\uFEFF<command-name>x"),
				// U+0085 is whitespace to Rust, and trimmed.
				user("\u0085hi\u0085"),
				'{"type":"user","message":{"content":"lone \\ud800"}}',
				user("ok"),
			].join("\n"),
		);
		setMtime(f, 7200);
		const c = cfg();
		const { report } = harvest(b, c, emptyState(), defaultAsOf(c, NOW), HOME);
		expect(report.sessions[0]?.messages.map((m) => [m.line, m.text])).toEqual([
			[1, "\uFEFF<command-name>x"],
			[2, "hi"],
			[4, "ok"],
		]);
	});

	it("config rejects bad harvest values", () => {
		const bad = (body: string) => () =>
			Config.parse(`\`\`\`toml\n[harvest]\n${body}\n\`\`\`\n`);
		expect(bad('since = "last week"')).toThrow();
		expect(bad("max_sessions = 0")).toThrow();
		expect(bad('transcripts = ["["]')).toThrow();
		expect(bad("transcript = []")).toThrow();
		expect(bad('since = "2026-01-01"\nmemory = ["~/m"]')).not.toThrow();
	});
});

describe("instants", () => {
	it("format like chrono and round-trip", () => {
		const t = 1_767_225_600_123_456_000n;
		expect(formatInstant(t)).toBe("2026-01-01T00:00:00.123456+00:00");
		expect(formatInstant(1_767_225_600_000_000_000n)).toBe(
			"2026-01-01T00:00:00+00:00",
		);
		expect(formatInstant(1_767_225_600_100_000_000n)).toBe(
			"2026-01-01T00:00:00.100+00:00",
		);
		expect(formatInstant(1_767_225_600_000_000_001n)).toBe(
			"2026-01-01T00:00:00.000000001+00:00",
		);
		expect(parseInstant(formatInstant(t))).toBe(t);
		expect(parseInstant("2026-01-01T02:00:00+02:00")).toBe(
			1_767_225_600_000_000_000n,
		);
		expect(parseInstant("2026-01-01T00:00:00Z")).toBe(
			1_767_225_600_000_000_000n,
		);
		expect(parseInstant("yesterday")).toBeNull();
		expect(parseInstant("2026-02-30T00:00:00Z")).toBeNull();
	});
});
