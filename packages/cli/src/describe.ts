import type { Command, Option } from "commander";
import { UsageError } from "./errors.js";

export interface CommandSchema {
	name: string;
	description: string;
	args: { name: string; required: boolean; variadic: boolean }[];
	options: {
		flags: string;
		name: string;
		description: string;
		takes_value: boolean;
		required: boolean;
		default?: unknown;
		choices?: readonly string[];
	}[];
	subcommands: CommandSchema[];
}

/** The command's args, options (including inherited global ones) and subcommands. */
export function describe(cmd: Command): CommandSchema {
	const inherited: Command[] = [];
	for (let p = cmd.parent; p; p = p.parent) inherited.push(p);
	return {
		name: commandPath(cmd),
		description: cmd.description(),
		args: cmd.registeredArguments.map((a) => ({
			name: a.name(),
			required: a.required,
			variadic: a.variadic,
		})),
		options: [cmd, ...inherited].flatMap((c) =>
			c.options.map((o) => {
				const fallback = defaultOf(c, o);
				return {
					flags: o.flags,
					name: o.attributeName(),
					description: o.description,
					takes_value: o.required || o.optional,
					required: o.mandatory,
					...(fallback === undefined ? {} : { default: fallback }),
					...(o.argChoices ? { choices: o.argChoices } : {}),
				};
			}),
		),
		subcommands: cmd.commands.map(describe),
	};
}

/**
 * A lone `--no-x` defaults x to true (commander sets that on the command, not
 * the option); a `--x`/`--no-x` pair has no default.
 */
function defaultOf(cmd: Command, o: Option): unknown {
	if (o.defaultValue !== undefined || !o.negate) return o.defaultValue;
	const paired = cmd.options.some(
		(p) => p !== o && p.attributeName() === o.attributeName(),
	);
	return paired ? undefined : true;
}

/**
 * The command `--describe` targets: the deepest subcommand named in argv.
 * Option values are skipped; an unknown word where a subcommand is expected
 * is a usage error.
 */
export function describeTarget(
	root: Command,
	argv: readonly string[],
): Command {
	let cmd = root;
	for (let i = 0; i < argv.length; i++) {
		const token = argv[i] ?? "";
		if (token.startsWith("-")) {
			if (!token.includes("=") && takesValue(cmd, token)) i++;
			continue;
		}
		if (cmd.commands.length === 0) break;
		const next = cmd.commands.find(
			(c) => c.name() === token || c.aliases().includes(token),
		);
		if (!next) {
			throw new UsageError(
				`unknown command '${token}' for '${commandPath(cmd)}'`,
			);
		}
		cmd = next;
	}
	return cmd;
}

/** Whether `flag` is an option of `cmd` or an ancestor that consumes the next token. */
function takesValue(cmd: Command, flag: string): boolean {
	for (let c: Command | null = cmd; c; c = c.parent) {
		const option = c.options.find((o) => o.long === flag || o.short === flag);
		if (option) return option.required || option.optional;
	}
	return false;
}

function commandPath(cmd: Command): string {
	const names: string[] = [];
	for (let c: Command | null = cmd; c; c = c.parent) names.unshift(c.name());
	return names.join(" ");
}
