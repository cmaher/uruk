import { type Route, routes } from "@uruk/contract";
import type { Command } from "commander";
import type { Ctx } from "../../context.js";
import { keyValue } from "../../options.js";
import { emit } from "../../output.js";
import { formatActivities, formatTicketList } from "./format.js";

/** Meta, activities, block/link edges and ready. */
export function registerTicketGraph(ticket: Command, ctx: Ctx): void {
	ticket
		.command("set-meta")
		.description("Set a metadata key-value pair on a ticket")
		.argument("<id>", "ticket ID")
		.argument("<key>", "metadata key")
		// May be empty, so it opts out of the non-empty check on positionals.
		.argument("<value>", "metadata value", (v: string) => v)
		.action(async (id: string, key: string, value: string) => {
			const reply = await ctx.client.call(routes.setMeta, {
				params: { ref: id, key },
				body: { value },
			});
			emit(ctx.format(), reply, (t) => `Set ${key}=${value} on ${t.id}`);
		});

	ticket
		.command("delete-meta")
		.description("Delete a metadata key from a ticket")
		.argument("<id>", "ticket ID")
		.argument("<key>", "metadata key")
		.action(async (id: string, key: string) => {
			const reply = await ctx.client.call(routes.deleteMeta, {
				params: { ref: id, key },
			});
			emit(ctx.format(), reply, (t) => `Deleted ${key} from ${t.id}`);
		});

	ticket
		.command("add-activity")
		.description("Add an activity note to a ticket")
		.argument("<id>", "ticket ID")
		.argument("<message>", "activity message")
		.option("--author <name>", "activity author", "cli")
		.option("--meta <key=value>", "metadata pair (repeatable)", keyValue)
		.action(
			async (
				id: string,
				message: string,
				opts: { author: string; meta?: Record<string, string> },
			) => {
				const reply = await ctx.client.call(routes.addActivity, {
					params: { ref: id },
					body: { author: opts.author, message, meta: opts.meta },
				});
				emit(ctx.format(), reply, () => `Added activity to ${id}`);
			},
		);

	ticket
		.command("list-activities")
		.description("List activities on a ticket, oldest first")
		.argument("<id>", "ticket ID")
		.option("--author <name>", "only this author's activities")
		.action(async (id: string, opts: { author?: string }) => {
			const reply = await ctx.client.call(routes.listActivities, {
				params: { ref: id },
				query: { author: opts.author },
			});
			emit(ctx.format(), reply, (activities) =>
				formatActivities(id, activities),
			);
		});

	edgeCommand(ticket, ctx, {
		name: "add-block",
		description: "Add a blocking dependency (<blocker> blocks <id>)",
		other: ["blocker", "blockerRef"],
		route: routes.addBlock,
		text: (id, other) => `${other} now blocks ${id}`,
	});
	edgeCommand(ticket, ctx, {
		name: "remove-block",
		description: "Remove a blocking dependency",
		other: ["blocker", "blockerRef"],
		route: routes.removeBlock,
		text: (id, other) => `${other} no longer blocks ${id}`,
	});
	edgeCommand(ticket, ctx, {
		name: "add-link",
		description: "Link two tickets (relates_to)",
		other: ["other", "otherRef"],
		route: routes.addLink,
		text: (id, other) => `Linked ${id} <-> ${other}`,
	});
	edgeCommand(ticket, ctx, {
		name: "remove-link",
		description: "Remove a link between two tickets",
		other: ["other", "otherRef"],
		route: routes.removeLink,
		text: (id, other) => `Unlinked ${id} <-> ${other}`,
	});

	ticket
		.command("ready")
		.description(
			"Open descendants of a parent with no unclosed blocker, by priority then rank",
		)
		.argument("<parent-id>", "parent ticket ID")
		.action(async (parent: string) => {
			const reply = await ctx.client.call(routes.readyTickets, {
				params: { ref: parent },
			});
			emit(ctx.format(), reply, formatTicketList);
		});
}

interface EdgeSpec {
	name: string;
	description: string;
	/** CLI argument name and contract path param. */
	other: [string, string];
	route: Route;
	text: (id: string, other: string) => string;
}

function edgeCommand(ticket: Command, ctx: Ctx, spec: EdgeSpec): void {
	const [argName, param] = spec.other;
	ticket
		.command(spec.name)
		.description(spec.description)
		.argument("<id>", "ticket ID")
		.argument(`<${argName}>`, "other ticket ID")
		.action(async (id: string, other: string) => {
			const reply = await ctx.client.call(spec.route, {
				params: { ref: id, [param]: other },
			});
			emit(ctx.format(), reply, () => spec.text(id, other));
		});
}
