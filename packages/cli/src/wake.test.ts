import type { WakeTarget } from "@uruk/contract";
import { expect, test } from "vitest";
import { WAKE_TEXT, type WakeDeps, wakeTargets } from "./wake.js";

const target = (over: Partial<WakeTarget> = {}): WakeTarget => ({
	session: 1,
	name: "claude@laptop#1",
	host: "laptop",
	pid: 4242,
	rex_block: "b7",
	rex_server: null,
	...over,
});

function deps(over: Partial<WakeDeps> = {}) {
	const calls: string[][] = [];
	const warnings: string[] = [];
	const d: WakeDeps = {
		rex: async (args) => {
			calls.push(args);
		},
		host: "laptop",
		alive: () => true,
		warn: (line) => warnings.push(line),
		...over,
	};
	return { d, calls, warnings };
}

test("runs send then send-key for a local target, with -S for a remote Rex server", async () => {
	const { d, calls } = deps();
	await wakeTargets(
		[target(), target({ rex_server: "srv", rex_block: "b8" })],
		d,
	);
	expect(calls).toEqual([
		["send", "-b", "b7", WAKE_TEXT],
		["send-key", "-b", "b7", "enter"],
		["-S", "srv", "send", "-b", "b8", WAKE_TEXT],
		["-S", "srv", "send-key", "-b", "b8", "enter"],
	]);
});

test("skips other hosts and dead processes without a warning; no wake field is fine", async () => {
	const other = deps({ alive: (pid) => pid !== 9 });
	await wakeTargets([target({ host: "desk" }), target({ pid: 9 })], other.d);
	await wakeTargets(undefined, other.d);
	expect(other.calls).toEqual([]);
	expect(other.warnings).toEqual([]);
});

test("a failing rex is one warning and never throws; later targets still wake", async () => {
	const calls: string[][] = [];
	let n = 0;
	const { d, warnings } = deps({
		rex: async (args) => {
			calls.push(args);
			if (n++ === 0) throw new Error("no such block");
		},
	});
	await wakeTargets([target(), target({ name: "claude@laptop#2" })], d);
	expect(warnings).toEqual([
		"warning: could not wake claude@laptop#1: no such block",
	]);
	// the first target stops after its failed send; the second runs both calls
	expect(calls).toHaveLength(3);
});
