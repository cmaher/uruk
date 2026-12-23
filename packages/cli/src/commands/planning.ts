import {
	type Feature,
	PLAN_STATUSES,
	type PlanStatus,
	type Roadmap,
} from "@uruk/contract";
import { type Command, Option } from "commander";
import type { Ctx } from "../context.js";
import { exclusive, nonEmpty } from "../options.js";
import { table } from "../output.js";
import { resolveCwd } from "../resolve.js";

/** Shared pieces of the feature, roadmap and idea commands. */

export const STATUS_HELP =
	"backlog, planned, in_progress, completed or canceled";

/** Help for `update`'s `-p` and `--general`. */
export const MOVE_HELP =
	"move to this project under a new ID (the old one stays an alias; its contents stay put)";
export const GENERAL_HELP = "move out of its project, likewise";

/** `-p <key>` or `--general`: where a feature, roadmap or idea lives. */
export interface PlaceOpts {
	project?: string;
	general?: boolean;
}

/** Adds `-p, --project <key>` and `--general`, which exclude each other. */
export function placeOptions(
	cmd: Command,
	project: string,
	general: string,
): Command {
	return exclusive(
		cmd
			.option("-p, --project <key>", project, nonEmpty)
			.option("--general", general),
		"project",
		"general",
	);
}

/** The project the flags name: null for `--general`, undefined without a flag. */
export function flaggedProject(opts: PlaceOpts): string | null | undefined {
	return opts.general ? null : opts.project;
}

/**
 * A new item's project: the flags, else undefined with a `container` (the
 * server uses that roadmap's project), else the cwd's project, if any.
 */
export async function createProject(
	ctx: Ctx,
	opts: PlaceOpts,
	container: string | undefined,
): Promise<string | null | undefined> {
	const flagged = flaggedProject(opts);
	if (flagged !== undefined || container !== undefined) return flagged;
	return (await resolveCwd(ctx))?.project.key;
}

/**
 * A listing's project filter: the flags, else none with `--all` or a
 * `container`, else the cwd's project; outside any project, everything.
 */
export async function listPlace(
	ctx: Ctx,
	opts: PlaceOpts & { all?: boolean },
	container: string | undefined,
): Promise<{ project?: string | undefined; general?: "true" }> {
	if (opts.general) return { general: "true" };
	if (opts.project !== undefined) return { project: opts.project };
	if (opts.all || container !== undefined) return {};
	return { project: (await resolveCwd(ctx))?.project.key };
}

/** `list`'s `-p`, `--general` and `--all`, at most one of them. */
export function listPlaceOptions(cmd: Command): Command {
	placeOptions(
		cmd,
		"only this project's (default: the cwd's project; everything outside one)",
		"only general ones (in no project)",
	).option("--all", "from every project, and general ones");
	exclusive(cmd, "project", "all");
	return exclusive(cmd, "general", "all");
}

/** The `list` flags features and roadmaps share. */
export function listOptions(cmd: Command): Command {
	return listPlaceOptions(cmd).option(
		"--status <list>",
		`comma-separated: ${STATUS_HELP}`,
		nonEmpty,
	);
}

export interface PlanCreateOpts extends PlaceOpts {
	body?: string;
	status?: PlanStatus;
}

export interface PlanListOpts extends PlaceOpts {
	all?: boolean;
	status?: string;
}

export interface PlanUpdateOpts extends PlanCreateOpts {
	title?: string;
}

/** `--status <status>`, one plan status. */
export function statusOption(): Option {
	return new Option("--status <status>", STATUS_HELP).choices(PLAN_STATUSES);
}

/** `status n, …` for the non-zero counts, or `none`. */
export function counts(record: Partial<Record<string, number>>): string {
	const parts = Object.entries(record)
		.filter(([, n]) => n)
		.map(([status, n]) => `${status} ${n}`);
	return parts.length ? parts.join(", ") : "none";
}

/** `closed/total` from ticket counts. */
export function ticketProgress(c: Feature["ticket_counts"]): string {
	const total = Object.values(c).reduce((sum, n) => sum + n, 0);
	return `${c.closed ?? 0}/${total}`;
}

export function featureTable(features: readonly Feature[]): string {
	if (features.length === 0) return "No features found.";
	return table(
		["ID", "STATUS", "ROADMAP", "TICKETS", "TITLE"],
		features.map((f) => [
			f.id,
			f.status,
			f.roadmap ?? "",
			ticketProgress(f.ticket_counts),
			f.title,
		]),
	);
}

export function roadmapTable(roadmaps: readonly Roadmap[]): string {
	if (roadmaps.length === 0) return "No roadmaps found.";
	return table(
		["ID", "STATUS", "PARENT", "TICKETS", "TITLE"],
		roadmaps.map((r) => [
			r.id,
			r.status,
			r.parent ?? "",
			ticketProgress(r.ticket_counts),
			r.title,
		]),
	);
}

/** Indents every line of `text` by `prefix`. */
export function indent(text: string, prefix = "  "): string {
	return text
		.split("\n")
		.map((line) => (line ? prefix + line : line))
		.join("\n");
}
