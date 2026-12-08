import type { Command } from "commander";
import type { Ctx } from "../../context.js";
import { registerTicketCrud } from "./crud.js";
import { registerTicketGraph } from "./graph.js";

export function registerTicket(program: Command, ctx: Ctx): void {
	const ticket = program.command("ticket").description("Manage tickets");
	registerTicketCrud(ticket, ctx);
	registerTicketGraph(ticket, ctx);
}
