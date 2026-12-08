import { readFileSync, rmSync, writeFileSync } from "node:fs";

/**
 * Takes the single-writer lock `<dbPath>.lock` (created exclusively, holding
 * our pid). A lock whose pid is alive means another server owns the DB; one
 * whose pid is dead (or unreadable) was left by a crash and is taken over.
 * Returns the lock path; remove it with `releaseDbLock`.
 */
export function acquireDbLock(dbPath: string): string {
	const lockPath = `${dbPath}.lock`;
	for (;;) {
		try {
			writeFileSync(lockPath, `${process.pid}\n`, { flag: "wx", mode: 0o600 });
			return lockPath;
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
		}
		const pid = lockOwner(lockPath);
		if (pid !== undefined && isAlive(pid)) {
			throw new Error(`uruk-server already running (pid ${pid}) for ${dbPath}`);
		}
		rmSync(lockPath, { force: true });
	}
}

export function releaseDbLock(lockPath: string): void {
	rmSync(lockPath, { force: true });
}

function lockOwner(lockPath: string): number | undefined {
	let text: string;
	try {
		text = readFileSync(lockPath, "utf8");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw err;
	}
	const pid = Number(text.trim());
	return Number.isInteger(pid) && pid > 0 ? pid : undefined;
}

function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		// EPERM: the process exists but belongs to someone else.
		return (err as NodeJS.ErrnoException).code === "EPERM";
	}
}
