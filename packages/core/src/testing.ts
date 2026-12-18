import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Clock } from "./agents/presence.js";
import type { AgentSession } from "./agents/sessions.js";
import { type Db, openDatabase } from "./db.js";
import { UrukError } from "./errors.js";
import { createManagers, type Managers } from "./managers.js";
import { migrate } from "./migrate.js";

/** A fresh, fully migrated in-memory DB for tests. */
export function testDb(): Db {
	const db = openDatabase(":memory:");
	migrate(db);
	return db;
}

/** Every manager over a fresh test DB (and `clock`, if given), plus the DB itself. */
export function testManagers(clock?: Clock): Managers & { db: Db } {
	const db = testDb();
	return { db, ...createManagers(db, clock) };
}

/** A clock tests move by hand: `clock()` is now, `clock.advance(minutes)` moves it on. */
export function testClock(
	start = "2026-01-01T00:00:00.000Z",
): Clock & { advance(minutes: number): void } {
	let at = Date.parse(start);
	return Object.assign(() => new Date(at), {
		advance(minutes: number) {
			at += minutes * 60 * 1000;
		},
	});
}

/** Registers (or refreshes) Claude session `id` as `claude@laptop#<n>` with harness process `pid`. */
export function testSession(
	m: Pick<Managers, "sessions">,
	id: string,
	pid = 1,
): AgentSession {
	return m.sessions.register({
		harness: "claude",
		harnessSessionId: id,
		host: "laptop",
		pid,
		cwd: "/w",
	});
}

/** The `UrukError` code `fn` throws; fails when it throws nothing or something else. */
export function errorCode(fn: () => unknown): string {
	try {
		fn();
	} catch (err) {
		if (err instanceof UrukError) return err.code;
		throw err;
	}
	throw new Error("expected an UrukError");
}

/** Writes `text` to `dir/rel`, creating parent directories; `mtimeSec` sets its mtime. */
export function writeFile(
	dir: string,
	rel: string,
	text: string,
	mtimeSec?: number,
): void {
	const path = join(dir, rel);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
	if (mtimeSec !== undefined) utimesSync(path, mtimeSec, mtimeSec);
}

/**
 * A fresh temp directory (real path) holding `files`; it is pushed onto
 * `cleanup` for the caller's afterEach to remove.
 */
export function tempBrain(
	cleanup: string[],
	files: Record<string, string>,
): string {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "uruk-brain-")));
	cleanup.push(dir);
	for (const [rel, text] of Object.entries(files)) writeFile(dir, rel, text);
	return dir;
}
