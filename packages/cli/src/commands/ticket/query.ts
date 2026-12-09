import { routes } from "@uruk/contract";
import type { Ctx } from "../../context.js";
import { ServerError, UsageError } from "../../errors.js";
import { emit } from "../../output.js";
import {
	andQueries,
	parseOrThrow,
	spansIn,
	withMarkers,
} from "../../query-text.js";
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
 * `ticket list -q/--view`, one page through `queryTickets`. `-q` is checked
 * locally first; with `--view` the two are ANDed (`andQueries`). Text output
 * is the usual table, with the page's place on stderr when it is not everything.
 */
export async function listByQuery(ctx: Ctx, opts: QueryOpts): Promise<void> {
	const user = opts.query === undefined ? undefined : parseOrThrow(opts.query);
	let q = opts.query ?? "";
	if (opts.view !== undefined) {
		const { data: view } = await ctx.client.call(routes.getView, {
			params: { ref: opts.view },
		});
		if (user !== undefined) q = andQueries(parseOrThrow(view.query), user);
		else q = view.query;
	}
	const reply = await ctx.client
		.call(routes.queryTickets, {
			query: { q, limit: opts.limit, offset: opts.offset },
		})
		.catch((err: unknown) => {
			throw withSpanMarkers(err, q);
		});
	emit(ctx.format(), reply, (d) => formatTicketList(d.tickets));
	const note = pageNote(
		opts.offset ?? 0,
		reply.data.tickets.length,
		reply.data.total,
	);
	if (note !== undefined) process.stderr.write(`${note}\n`);
}

/**
 * `(showing A-B of TOTAL)`, 1-based, when the page is not everything;
 * `(showing 0 of TOTAL)` past the end.
 */
export function pageNote(
	offset: number,
	shown: number,
	total: number,
): string | undefined {
	if (shown === 0) {
		return offset > 0 || total > 0 ? `(showing 0 of ${total})` : undefined;
	}
	if (offset === 0 && shown >= total) return undefined;
	return `(showing ${offset + 1}-${offset + shown} of ${total})`;
}

/** A server parse error gets `^` markers under its spans in the query sent. */
function withSpanMarkers(err: unknown, q: string): unknown {
	if (!(err instanceof ServerError) || err.code !== "invalid_argument") {
		return err;
	}
	const spans = spansIn(err.message);
	if (spans.length === 0) return err;
	return new ServerError(err.code, withMarkers(err.message, q, spans));
}
