import { type ResolveCwdResponse, routes } from "@uruk/contract";
import type { Ctx } from "./context.js";
import { UsageError } from "./errors.js";

/** The project and repo whose root contains the cwd, or null. */
export async function resolveCwd(ctx: Ctx): Promise<ResolveCwdResponse> {
	const { data } = await ctx.client.call(routes.resolveCwd, {
		query: { cwd: ctx.cwd },
	});
	return data;
}

/** `explicit` when given, else the cwd's project; errors when neither exists. */
export async function projectKey(
	ctx: Ctx,
	explicit: string | undefined,
	alternative = "",
): Promise<string> {
	if (explicit) return explicit;
	const resolved = await resolveCwd(ctx);
	if (!resolved) throw noProject(ctx, alternative);
	return resolved.project.key;
}

export function noProject(ctx: Ctx, alternative = ""): UsageError {
	return new UsageError(
		`no project for ${ctx.cwd}; pass -p${alternative} or \`uruk project add <key> --root <dir>\``,
	);
}
