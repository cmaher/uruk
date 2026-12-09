import { routes } from "@uruk/contract";
import { type Command, InvalidArgumentError } from "commander";
import {
	allSections,
	covers,
	isSection,
	sections,
	setSections,
	withoutSection,
} from "../../brain-git.js";
import type { Ctx } from "../../context.js";
import { UsageError } from "../../errors.js";
import { emitLocal } from "../../output.js";

const ACTIONS = ["add", "remove"] as const;
type Action = (typeof ACTIONS)[number];

export function registerBrainSections(brain: Command, ctx: Ctx): void {
	brain
		.command("sections")
		.description(
			"Show or change a brain's sparse-checkout sections (cone mode)",
		)
		.argument("<name>", "brain name")
		.argument("[action]", "add or remove", action)
		.argument("[sections...]", "sections such as shared or projects/gs")
		.action(
			async (
				name: string,
				act: Action | undefined,
				list: string[] | undefined,
			) => {
				const { data: b } = await ctx.client.call(routes.getBrain, {
					params: { name },
				});
				const wanted = (list ?? []).map((s) => s.replace(/\/+$/, ""));
				if (act !== undefined && wanted.length === 0) {
					throw new UsageError(`sections ${act} needs at least one section`);
				}
				for (const section of wanted) {
					if (!(await isSection(b.path, section))) {
						throw new UsageError(`${section} is not a directory in ${name}`);
					}
				}
				if (act === "add") await add(b.path, wanted);
				if (act === "remove") await remove(b.path, wanted);
				const now = await sections(b.path);
				emitLocal(ctx.format(), { brain: name, sections: now }, (d) =>
					d.sections === null ? "all" : d.sections.join("\n"),
				);
			},
		);
}

function action(value: string): Action {
	if (!(ACTIONS as readonly string[]).includes(value)) {
		throw new InvalidArgumentError(`expected add or remove, got '${value}'`);
	}
	return value as Action;
}

async function add(dir: string, wanted: readonly string[]): Promise<void> {
	const set = await sections(dir);
	if (set === null) {
		throw new UsageError(
			`${dir} is not a sparse checkout; it already has every section`,
		);
	}
	const missing = wanted.filter((s) => !covers(set, s));
	if (missing.length > 0) await setSections(dir, [...set, ...missing]);
}

/** On a full checkout, starts cone mode from every top-level directory. */
async function remove(dir: string, wanted: readonly string[]): Promise<void> {
	let set = (await sections(dir)) ?? (await allSections(dir));
	for (const section of wanted) set = await withoutSection(dir, set, section);
	await setSections(dir, set);
}
