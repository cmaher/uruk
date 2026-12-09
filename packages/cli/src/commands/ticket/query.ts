import { routes } from "@uruk/contract";
import type { Ctx } from "../../context.js";
import { ServerError, UsageError } from "../../errors.js";
import { emit } from "../../output.js";
import { formatTicketList } from "./format.js";

export interface QueryOpts {
	query?: string;
	view?: string;
	limit?: number;
	offset?: number;
}

/** The `ticket list` flags that select through `listTickets`, not the query language. */
const FILTER_FLAGS = {
	project: "--project",
	all: "--all",
	tree: "--tree",
	parent: "--parent",
	feature: "--feature",
	type: "--type",
	status: "--status",
	children: "--children",
} as const;

/**
 * Whether `ticket list` runs in query mode (`-q` / `--view`). Mixing that with
 * the filter flags, or paging without it, is a usage error.
 */
export function queryMode(opts: QueryOpts): boolean {
	const query = opts.query !== undefined || opts.view !== undefined;
	if (!query) {
		if (opts.limit !== undefined || opts.offset !== undefined) {
			throw new UsageError("--limit and --offset need -q or --view");
		}
		return false;
	}
	const mixed = Object.entries(FILTER_FLAGS)
		.filter(([key]) => (opts as Record<string, unknown>)[key] !== undefined)
		.map(([, flag]) => flag);
	if (mixed.length > 0) {
		throw new UsageError(
			`${mixed.join(", ")} cannot be combined with -q/--view; write the filter in the query instead (e.g. project:, status:, type:, parent:, feature:)`,
		);
	}
	return true;
}

/**
 * `ticket list -q/--view`: the view's saved query ANDed with `-q` (terms
 * concatenated), one page through `queryTickets`. Text output is the usual
 * table, with `(showing N of TOTAL)` on stderr when the page is not everything.
 */
export async function listByQuery(ctx: Ctx, opts: QueryOpts): Promise<void> {
	const parts: string[] = [];
	if (opts.view !== undefined) {
		const { data: view } = await ctx.client.call(routes.getView, {
			params: { ref: opts.view },
		});
		parts.push(view.query);
	}
	if (opts.query !== undefined) parts.push(opts.query);
	const q = parts.filter((p) => p.trim() !== "").join(" ");
	const reply = await ctx.client
		.call(routes.queryTickets, {
			query: { q, limit: opts.limit, offset: opts.offset },
		})
		.catch((err: unknown) => {
			throw withSpanMarkers(err, q);
		});
	emit(ctx.format(), reply, (d) => formatTicketList(d.tickets));
	const { tickets, total } = reply.data;
	if (tickets.length < total) {
		process.stderr.write(`(showing ${tickets.length} of ${total})\n`);
	}
}

/**
 * A query parse error names spans as `(at S-E)`; append the query with `^`
 * under each span so the bad terms are visible.
 */
function withSpanMarkers(err: unknown, q: string): unknown {
	if (!(err instanceof ServerError) || err.code !== "invalid_argument") {
		return err;
	}
	const spans = [...err.message.matchAll(/\(at (\d+)-(\d+)\)/g)].map((m) => [
		Number(m[1]),
		Number(m[2]),
	]);
	if (spans.length === 0) return err;
	const marks = Array.from({ length: q.length + 1 }, () => " ");
	for (const [start = 0, end = 0] of spans) {
		for (let i = start; i < Math.max(end, start + 1); i++) marks[i] = "^";
	}
	return new ServerError(
		err.code,
		`${err.message}\n  ${q}\n  ${marks.join("").trimEnd()}`,
	);
}
