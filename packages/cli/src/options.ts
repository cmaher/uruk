import { InvalidArgumentError } from "commander";
import { UsageError } from "./errors.js";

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
export function rankBody(opts: {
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

/** `--x <v>` / `--no-x` pairs: a string sets, `false` clears (null), absent leaves alone. */
export function clearable(
	value: string | false | undefined,
): string | null | undefined {
	return value === false ? null : value;
}
