import type { Command } from "commander";
import type { Ctx } from "../../context.js";
import { registerBrainCrud } from "./crud.js";
import { registerBrainSearch } from "./search.js";

export function registerBrain(program: Command, ctx: Ctx): void {
	const brain = program
		.command("brain")
		.description("Manage brains (markdown knowledge repos)");
	registerBrainCrud(brain, ctx);
	registerBrainSearch(brain, ctx);
}
