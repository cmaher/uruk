import type { Command } from "commander";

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
		options: [cmd, ...inherited]
			.flatMap((c) => c.options)
			.map((o) => ({
				flags: o.flags,
				name: o.attributeName(),
				description: o.description,
				takes_value: o.required || o.optional,
				required: o.mandatory,
				...(o.defaultValue === undefined ? {} : { default: o.defaultValue }),
				...(o.argChoices ? { choices: o.argChoices } : {}),
			})),
		subcommands: cmd.commands.map(describe),
	};
}

/** The command `--describe` targets: the deepest subcommand named in argv. */
export function describeTarget(
	root: Command,
	argv: readonly string[],
): Command {
	let cmd = root;
	for (const token of argv) {
		if (token.startsWith("-")) continue;
		const next = cmd.commands.find(
			(c) => c.name() === token || c.aliases().includes(token),
		);
		if (!next) break;
		cmd = next;
	}
	return cmd;
}

function commandPath(cmd: Command): string {
	const names: string[] = [];
	for (let c: Command | null = cmd; c; c = c.parent) names.unshift(c.name());
	return names.join(" ");
}
