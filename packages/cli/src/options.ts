import type { routes } from "@uruk/contract";
import { type Command, InvalidArgumentError } from "commander";
import type { Ctx } from "./context.js";
import { UsageError } from "./errors.js";
import { emit } from "./output.js";

/** Commander parser for an integer option (range is checked by the server). */
export function integer(value: string): number {
	if (!/^-?\d+$/.test(value)) {
		throw new InvalidArgumentError("must be an integer");
	}
	return Number(value);
}

/** Commander parser for repeatable `key=value` options, collected into a record. */
export function keyValue(
	value: string,
	previous: Record<string, string> = {},
): Record<string, string> {
	const eq = value.indexOf("=");
	if (eq <= 0) {
		throw new InvalidArgumentError(`expected key=value, got '${value}'`);
	}
	return { ...previous, [value.slice(0, eq)]: value.slice(eq + 1) };
}

/** The rank request body: exactly one of `--before` / `--after`. */
function rankBody(opts: {
	before?: string;
	after?: string;
}): { before: string } | { after: string } {
	if (opts.before !== undefined && opts.after === undefined) {
		return { before: opts.before };
	}
	if (opts.after !== undefined && opts.before === undefined) {
		return { after: opts.after };
	}
	throw new UsageError("pass exactly one of --before <id> or --after <id>");
}

/**
 * `rank <id> --before|--after` for a ticket, feature or roadmap route. A ticket
 * reports its canonical ID; a plan item echoes the ID as given.
 */
export function rankCommand(
	parent: Command,
	ctx: Ctx,
	what: "ticket" | "feature" | "roadmap" | "view",
	route:
		| typeof routes.rankTicket
		| typeof routes.rankFeature
		| typeof routes.rankRoadmap
		| typeof routes.rankView,
): void {
	parent
		.command("rank")
		.description(`Place a ${what} directly before or after a sibling`)
		.argument("<id>", `${what} ID`)
		.option("--before <id>", "sibling to place it before")
		.option("--after <id>", "sibling to place it after")
		.action(async (id: string, opts: { before?: string; after?: string }) => {
			const reply = await ctx.client.call(route, {
				params: { ref: id },
				body: rankBody(opts),
			});
			emit(
				ctx.format(),
				reply,
				(item) =>
					`Ranked ${what === "ticket" || what === "view" ? item.id : id}`,
			);
		});
}

/** `--x <v>` / `--no-x` pairs: a string sets, `false` clears (null), absent leaves alone. */
export function clearable(
	value: string | false | undefined,
): string | null | undefined {
	return value === false ? null : value;
}

/** Commander parser rejecting empty strings (`""` IDs, keys, statuses). */
export function nonEmpty(value: string): string {
	if (value === "") throw new InvalidArgumentError("must not be empty");
	return value;
}

/** Rejects giving both flags of a set/clear pair, e.g. `--repo x --no-repo`. */
export function exclusive(cmd: Command, a: string, b: string): Command {
	const seen = new Set<string>();
	cmd.on(`option:${a}`, () => seen.add(a));
	cmd.on(`option:${b}`, () => seen.add(b));
	return cmd.hook("preAction", () => {
		if (seen.size === 2) {
			throw new UsageError(`--${a} and --${b} are mutually exclusive`);
		}
	});
}

/** An update body must change something. */
export function requireChange<T extends object>(
	body: T,
	ignore: string[] = [],
): T {
	const changed = Object.entries(body).some(
		([key, value]) => value !== undefined && !ignore.includes(key),
	);
	if (!changed)
		throw new UsageError("nothing to update; pass at least one field flag");
	return body;
}
