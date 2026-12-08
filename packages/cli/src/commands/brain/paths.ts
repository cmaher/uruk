import { homedir } from "node:os";
import { resolve } from "node:path";
import type { Ctx } from "../../context.js";

/** `dir` as an absolute path: a leading `~` is the home dir, relative is from the cwd. */
export function absoluteDir(ctx: Ctx, dir: string): string {
	if (dir === "~" || dir.startsWith("~/")) {
		return resolve(homedir(), dir.slice(2));
	}
	return resolve(ctx.cwd, dir);
}
