import { routes } from "@uruk/contract";
import {
	DreamError,
	dreamCandidates,
	dreamCheck,
	dreamConfig,
	dreamHarvest,
	dreamLint,
	dreamRefs,
	dreamReview,
	dreamReviewed,
	dreamStatus,
	dreamTry,
	OUTCOMES,
	type Outcome,
	type TicketLookup,
} from "@uruk/dream";
import { type Command, InvalidArgumentError } from "commander";
import type { Ctx } from "../context.js";
import { FailedError, ServerError, UsageError } from "../errors.js";
import { nonEmpty } from "../options.js";
import { noProject, resolveCwd } from "../resolve.js";
import { registerDreamKickoff } from "./dream-kickoff.js";

export interface BrainOpts {
	brain?: string;
}

/**
 * `uruk dream`: the mechanical half of the brain:dream skill (`@uruk/dream`), run in the CLI
 * process on the local brain. Output is the result as JSON: an envelope with `--output json`,
 * pretty-printed otherwise.
 */
export function registerDream(program: Command, ctx: Ctx): void {
	const dream = program
		.command("dream")
		.description("Brain consolidation helpers for the brain:dream skill");

	dream
		.command("path")
		.description(
			"Print the brain's root (with --project, that project's brain dir)",
		)
		.option("--brain <name>", "brain (default: the cwd's project's brain)")
		.option("-p, --project <key>", "print this project's brain_dir instead")
		.action(
			failing(async (opts: BrainOpts & { project?: string }) => {
				if (opts.project !== undefined && opts.brain !== undefined) {
					throw new UsageError("pass --brain or --project, not both");
				}
				const path =
					opts.project === undefined
						? await brainRoot(ctx, opts)
						: await projectBrainDir(ctx, opts.project);
				print(ctx, { brain: path }, () => path);
			}),
		);

	const sub = (name: string, description: string) =>
		dream
			.command(name)
			.description(description)
			.option("--brain <name>", "brain (default: the cwd's project's brain)");

	sub("config", "Validate the DREAM.md config block and print it").action(
		failing(async (opts: BrainOpts) =>
			print(ctx, dreamConfig(await brainRoot(ctx, opts))),
		),
	);
	sub(
		"lint",
		"Broken links, index gaps, orphans, long index entries, empty and unlisted folders",
	).action(
		failing(async (opts: BrainOpts) =>
			print(ctx, dreamLint(await brainRoot(ctx, opts))),
		),
	);
	sub(
		"refs",
		"Scratch streams: status, recorded and discovered refs, last change",
	).action(
		failing(async (opts: BrainOpts) =>
			print(ctx, dreamRefs(await brainRoot(ctx, opts))),
		),
	);
	sub(
		"check",
		"Check active streams' refs (tickets through uruk, other kinds by their DREAM.md command) and record the results",
	).action(
		failing(async (opts: BrainOpts) =>
			print(
				ctx,
				await dreamCheck(await brainRoot(ctx, opts), {
					ticketLookup: ticketLookup(ctx),
				}),
			),
		),
	);
	sub(
		"candidates",
		"Classify active streams for promotion from cached checks; never runs checks",
	).action(
		failing(async (opts: BrainOpts) =>
			print(ctx, dreamCandidates(await brainRoot(ctx, opts))),
		),
	);
	sub(
		"status",
		"Where the last run stopped: newest report, run commit, uncommitted paths, 'Needs a human' items",
	).action(
		failing(async (opts: BrainOpts) =>
			print(ctx, dreamStatus(await brainRoot(ctx, opts))),
		),
	);
	sub(
		"harvest",
		"New messages from idle agent transcripts and changed memory files named by [harvest]",
	).action(
		failing(async (opts: BrainOpts) =>
			print(ctx, dreamHarvest(await brainRoot(ctx, opts))),
		),
	);
	sub("try", "Parse TEXT as a ref of KIND and run its check once")
		.argument("<kind>", "ref kind")
		.argument("<text>", "ref text")
		.action(
			failing(async (kind: string, text: string, opts: BrainOpts) =>
				print(
					ctx,
					await dreamTry(await brainRoot(ctx, opts), kind, text, {
						ticketLookup: ticketLookup(ctx),
					}),
				),
			),
		);
	sub(
		"review",
		"Durable docs by review due date; `pick` is what to review this run",
	).action(
		failing(async (opts: BrainOpts) =>
			print(ctx, dreamReview(await brainRoot(ctx, opts))),
		),
	);
	sub("reviewed", "Record a review of each FILE and adapt its review interval")
		.argument(
			"<files-and-outcome...>",
			`FILE... (brain-relative) then the outcome (${OUTCOMES.join(" or ")})`,
			collect,
		)
		.option("--note <text>", "what the review found or changed")
		.option(
			"--at <repo=sha>",
			"commit of a DREAM.md repo the docs were checked against (repeatable)",
			collect,
		)
		.action(
			failing(
				async (
					args: string[],
					opts: BrainOpts & { note?: string; at?: string[] },
				) => {
					const outcome = args.at(-1) as string;
					const files = args.slice(0, -1);
					if (!(OUTCOMES as readonly string[]).includes(outcome)) {
						throw new UsageError(
							`the last argument must be the outcome (${OUTCOMES.join(" or ")}), got '${outcome}'`,
						);
					}
					if (files.length === 0) {
						throw new UsageError("name at least one FILE before the outcome");
					}
					const recs = dreamReviewed(
						await brainRoot(ctx, opts),
						files,
						outcome as Outcome,
						{ note: opts.note, at: opts.at },
					);
					print(ctx, recs);
				},
			),
		);
	registerDreamKickoff(sub, ctx);
}

/**
 * A dream failure (bad DREAM.md, a git or I/O error, a bad FILE) exits 1, as `ur dream` does;
 * exit 2 stays for CLI usage errors.
 */
export function failing<A extends unknown[]>(
	fn: (...args: A) => void | Promise<void>,
): (...args: A) => Promise<void> {
	return async (...args) => {
		try {
			await fn(...args);
		} catch (e) {
			if (e instanceof DreamError) throw new FailedError(e.message);
			throw e;
		}
	};
}

/** Commander parser for repeatable values; also keeps them non-empty. */
function collect(value: string, previous: string[] | undefined): string[] {
	try {
		return [...(previous ?? []), nonEmpty(value)];
	} catch (e) {
		throw new InvalidArgumentError((e as Error).message);
	}
}

/** `--brain`'s path, else the brain of the cwd's project. */
async function brainRoot(ctx: Ctx, opts: BrainOpts): Promise<string> {
	return (await brainOf(ctx, opts)).path;
}

/** `--brain`, else the brain of the cwd's project: its name and path. */
export async function brainOf(
	ctx: Ctx,
	opts: BrainOpts,
): Promise<{ name: string; path: string }> {
	const name = opts.brain ?? (await cwdBrain(ctx));
	const { data } = await ctx.client.call(routes.getBrain, { params: { name } });
	return { name: data.name, path: data.path };
}

async function cwdBrain(ctx: Ctx): Promise<string> {
	const resolved = await resolveCwd(ctx);
	if (!resolved) throw noProject(ctx, " <key> (dream path) or --brain <name>,");
	const { key, brain } = resolved.project;
	if (brain === null) {
		throw new UsageError(
			`project ${key} has no brain; pass --brain <name> or \`uruk project update ${key} --brain <name>\``,
		);
	}
	return brain;
}

async function projectBrainDir(ctx: Ctx, key: string): Promise<string> {
	const { data } = await ctx.client.call(routes.getProject, {
		params: { key },
	});
	if (data.brain_dir === null) {
		throw new UsageError(`project ${key} has no brain`);
	}
	return data.brain_dir;
}

/** Ticket refs resolved through the server: closed, open (any other status) or missing. */
export function ticketLookup(ctx: Ctx): TicketLookup {
	return async (id) => {
		try {
			const { data } = await ctx.client.call(routes.getTicket, {
				params: { ref: id },
			});
			return data.status === "closed" ? "closed" : "open";
		} catch (e) {
			if (e instanceof ServerError && e.code === "not_found") return "missing";
			throw e;
		}
	};
}

/** `{data}` with `--output json`; otherwise `text(data)`, by default pretty JSON as `ur dream`. */
export function print<T>(
	ctx: Ctx,
	data: T,
	text: (data: T) => string = (d) => JSON.stringify(d, null, 2),
): void {
	process.stdout.write(
		`${ctx.format() === "json" ? JSON.stringify({ data }) : text(data)}\n`,
	);
}
