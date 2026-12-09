import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { routes } from "@uruk/contract";
import type { Ctx } from "../../context.js";
import { UsageError } from "../../errors.js";

/** `dir` as an absolute path: a leading `~` is the home dir, relative is from the cwd. */
export function absoluteDir(ctx: Ctx, dir: string): string {
	if (dir === "~" || dir.startsWith("~/")) {
		return resolve(homedir(), dir.slice(2));
	}
	return resolve(ctx.cwd, dir);
}

export const DEFAULT_BRAIN_HELP =
	"the brain's working tree (default: $URUK_HOME/brain, i.e. ~/.uruk/brain)";

/**
 * `--path` as an absolute dir, else `$URUK_HOME/brain` — refused when another
 * registered brain already lives there, or in remote mode (that default is
 * this machine's).
 */
export async function brainPath(
	ctx: Ctx,
	given: string | undefined,
): Promise<string> {
	if (given !== undefined) return absoluteDir(ctx, given);
	const target = ctx.target();
	if (target.kind === "remote") {
		throw new UsageError(
			"pass --path in remote mode: the default $URUK_HOME/brain is on this machine",
		);
	}
	const path = join(target.config.home, "brain");
	const { data: brains } = await ctx.client.call(routes.listBrains);
	const taken = brains.find((b) => b.path === path);
	if (taken) {
		throw new UsageError(
			`brain ${taken.name} already uses ${path}; pass --path for this one`,
		);
	}
	return path;
}
