import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { dreamSetup, write } from "./dream-fixture.js";
import { useE2e } from "./harness.js";

const e2e = useE2e();

/**
 * A stub `rex` in `dir`: appends its argv (one line, args separated by `|`) to `log` and
 * answers `ls`, `new` and `run` with canned JSON. `ls` lists the sessions in `$STUB_SESSIONS`.
 */
function stubRex(dir: string): { bin: string; log: string } {
	mkdirSync(dir, { recursive: true });
	const bin = join(dir, "rex");
	const log = join(dir, "rex.log");
	writeFileSync(
		bin,
		`#!/bin/sh
line=""
for a in "$@"; do line="$line|$a"; done
printf '%s\\n' "$line" >>"${log}"
case "$1" in
ls) printf '{"sessions": [%s]}\\n' "$STUB_SESSIONS" ;;
new) printf '{"session_id": "session:1"}\\n' ;;
run) printf '{"block_ids": ["block:42"], "window_id": "window:1"}\\n' ;;
*) exit 9 ;;
esac
`,
	);
	chmodSync(bin, 0o755);
	return { bin, log };
}

const calls = (log: string) =>
	readFileSync(log, "utf8")
		.trim()
		.split("\n")
		.map((l) => l.slice(1).split("|"));

const RUN_ARGS = (brain: string) => [
	"run",
	"-s",
	"main",
	"-c",
	brain,
	"--label",
	"dream",
	"--focus=false",
	"--json",
	"--",
	"claude",
	"/brain:dream main",
];

test("start creates the Rex session when missing, runs /brain:dream and records the run", async () => {
	const t = await dreamSetup(e2e());
	const { bin, log } = stubRex(join(t.dir, "stub"));
	const run = await t.json<{ rex_block: string; outcome: null }>(
		["dream", "start"],
		{ cwd: t.cwd, env: { REX: bin, STUB_SESSIONS: '{"label": "other"}' } },
	);
	expect(run).toMatchObject({
		brain: "main",
		rex_block: "block:42",
		outcome: null,
	});
	expect(calls(log)).toEqual([
		["ls", "--json"],
		["new", "main", "-c", t.brain, "--json"],
		RUN_ARGS(t.brain),
	]);

	// The session exists now: no `new`. rex found on PATH when REX is unset.
	writeFileSync(log, "");
	await t.json(["dream", "start", "--brain", "main"], {
		env: {
			REX: "",
			PATH: join(t.dir, "stub"),
			STUB_SESSIONS: '{"label": "main"}',
		},
	});
	expect(calls(log)).toEqual([["ls", "--json"], RUN_ARGS(t.brain)]);

	const runs = await t.json<{ runs: { outcome: string | null }[] }>([
		"dream",
		"finish",
		"--brain",
		"main",
		"--outcome",
		"ok",
	]);
	expect(runs).toMatchObject({ outcome: "ok" });
	const bad = await t.run([
		"dream",
		"finish",
		"--brain",
		"main",
		"--outcome",
		"meh",
	]);
	expect(bad.code).toBe(2);
});

test("start without rex exits 2 and records nothing", async () => {
	const t = await dreamSetup(e2e());
	const empty = join(t.dir, "empty");
	mkdirSync(empty);
	const res = await t.run(["dream", "start", "--brain", "main"], {
		env: { REX: "", PATH: empty },
	});
	expect(res.code).toBe(2);
	expect(res.stderr).toContain("rex not found");
	const missing = await t.run(["dream", "start", "--brain", "main"], {
		env: { REX: join(empty, "rex") },
	});
	expect(missing.code).toBe(2);
	const failing = join(t.dir, "failing");
	mkdirSync(failing);
	writeFileSync(join(failing, "rex"), "#!/bin/sh\necho boom >&2\nexit 3\n");
	chmodSync(join(failing, "rex"), 0o755);
	const broken = await t.run(["dream", "start", "--brain", "main"], {
		env: { REX: join(failing, "rex") },
	});
	expect(broken.code).toBe(1);
	expect(broken.stderr).toContain("boom");
	const finish = await t.run([
		"dream",
		"finish",
		"--brain",
		"main",
		"--outcome",
		"ok",
	]);
	expect(finish.code).toBe(1);
	expect(finish.stderr).toContain("no unfinished dream run");
});

test("due reindexes first: a link written since counts", async () => {
	const t = await dreamSetup(e2e());
	write(
		t.brain,
		"projects/gs/reference/a.md",
		"See [x](../../../shared/x.md)\n",
	);
	const due = await t.json<{ reasons: { reason: string }[] }>([
		"dream",
		"due",
		"--brain",
		"main",
	]);
	expect(due.reasons.map((r) => r.reason)).toEqual(["days_since", "new_links"]);
});

test("links and due", async () => {
	const t = await dreamSetup(e2e());
	write(
		t.brain,
		"projects/gs/reference/a.md",
		"See [x](../../hyp/reference/x.md), gs-1\n",
	);
	write(t.brain, "projects/hyp/reference/x.md", "# Token rotation\ngs-1\n");
	write(t.brain, "shared/reference/y.md", "# Token Rotation\n");
	await t.json(["project", "add", "hyp"]);
	await t.json(["project", "update", "hyp", "--brain", "main"]);
	await t.json(["ticket", "create", "one", "-p", "gs"]);
	await t.json(["ticket", "create", "two", "-p", "hyp"]);
	await t.json(["ticket", "add-block", "hyp-1", "gs-1"]);
	const links = await t.json<{ kind: string; sections: string[] }[]>([
		"dream",
		"links",
		"--brain",
		"main",
	]);
	expect(links.map((l) => [l.kind, l.sections.join(",")])).toEqual([
		["markdown", "projects/gs,projects/hyp"],
		["ref", "projects/gs,projects/hyp"],
		["ticket", "projects/gs,projects/hyp"],
		["duplicate", "projects/hyp,shared"],
	]);
	const due = await t.json<{ due: boolean; reasons: { reason: string }[] }>([
		"dream",
		"due",
		"--brain",
		"main",
	]);
	expect(due.due).toBe(true);
	expect(due.reasons.map((r) => r.reason)).toEqual(["days_since", "new_links"]);
	expect(existsSync(join(t.brain, ".dream", "state.json"))).toBe(false);
});
