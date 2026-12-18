import type { Command } from "commander";
import type { Ctx } from "../../context.js";
import { registerBrainClone } from "./clone.js";
import { registerBrainCrud } from "./crud.js";
import { registerBrainImportUr } from "./import-ur.js";
import { registerBrainSearch } from "./search.js";
import { registerBrainSections } from "./sections.js";
import { registerBrainSync } from "./sync.js";

export function registerBrain(program: Command, ctx: Ctx): void {
	const brain = program
		.command("brain")
		.description("Manage brains (markdown knowledge repos)");
	registerBrainCrud(brain, ctx);
	registerBrainSearch(brain, ctx);
	registerBrainClone(brain, ctx);
	registerBrainSections(brain, ctx);
	registerBrainSync(brain, ctx);
	registerBrainImportUr(brain, ctx);
}
