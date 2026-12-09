import { generateKeyBetween } from "fractional-indexing";
import type { Db } from "./db.js";
import { UrukError } from "./errors.js";
import { now } from "./paths.js";
import type { RankTarget } from "./rank.js";
import type { SettingsManager } from "./settings.js";
import { parseTicketQuery } from "./tickets/query.js";

/** Columns a view may show, in the order clients list them. */
export const VIEW_COLUMNS = [
	"id",
	"title",
	"status",
	"type",
	"priority",
	"project",
	"repo",
	"feature",
	"parent",
	"children",
	"blocked",
	"updated",
	"created",
	"branch",
] as const;
export type ViewColumn = (typeof VIEW_COLUMNS)[number];

/** A saved ticket query as clients see it. */
export interface View {
	/** `V-<seq>` */
	id: string;
	name: string;
	query: string;
	/** Empty: the client's default columns. */
	columns: ViewColumn[];
	rank: string;
	created_at: string;
	updated_at: string;
}

export interface CreateView {
	name: string;
	query: string;
	columns?: string[] | undefined;
}

export interface UpdateView {
	name?: string | undefined;
	query?: string | undefined;
	columns?: string[] | undefined;
}

/** Internal ids — never serialize. */
interface ViewRow {
	id: number;
	seq: number;
	name: string;
	query: string;
	columns: string;
	rank: string;
	created_at: string;
	updated_at: string;
}

/** Created once by `seedDefaults`, on the first start with no views. */
export const DEFAULT_VIEWS: readonly CreateView[] = [
	{ name: "Open", query: "status:open,in_progress" },
	{ name: "Ready", query: "is:ready" },
	{
		name: "Recently closed",
		query: "status:closed sort:-updated updated:<14d",
	},
];

/** Only the canonical form is an ID: `V-03` is not `V-3`. */
const VIEW_REF = /^V-([1-9]\d*)$/i;
/** Names never look like IDs, canonical or not. */
const ID_SHAPED = /^V-\d+$/i;

/** Saved views: named ticket queries with columns, ordered by rank. */
export class ViewManager {
	constructor(
		private readonly db: Db,
		private readonly settings: SettingsManager,
	) {}

	list(): View[] {
		const rows = this.db
			.prepare("SELECT * FROM view ORDER BY rank, id")
			.all() as ViewRow[];
		return rows.map(toView);
	}

	/** By `V-<seq>` (prefix case-insensitive), else by exact name. */
	get(ref: string): View {
		return toView(this.row(ref));
	}

	create(input: CreateView): View {
		const name = requireName(input.name);
		const query = validQuery(input.query);
		const columns = validColumns(input.columns ?? []);
		const id = this.db.transaction(() => {
			this.assertNameFree(name, null);
			// A counter, not max(seq) + 1: a deleted view's ID is never reissued.
			const { seq } = this.db
				.prepare(
					"UPDATE view_seq SET next = next + 1 RETURNING next - 1 AS seq",
				)
				.get() as { seq: number };
			const { rank } = this.db
				.prepare("SELECT max(rank) AS rank FROM view")
				.get() as { rank: string | null };
			const at = now();
			return Number(
				this.db
					.prepare(
						`INSERT INTO view (seq, name, query, columns, rank, created_at, updated_at)
						 VALUES (?, ?, ?, ?, ?, ?, ?)`,
					)
					.run(
						seq,
						name,
						query,
						JSON.stringify(columns),
						generateKeyBetween(rank, null),
						at,
						at,
					).lastInsertRowid,
			);
		})();
		return toView(this.rowById(id));
	}

	update(ref: string, input: UpdateView): View {
		const current = this.row(ref);
		const name =
			input.name === undefined ? current.name : requireName(input.name);
		const query =
			input.query === undefined ? current.query : validQuery(input.query);
		const columns =
			input.columns === undefined
				? current.columns
				: JSON.stringify(validColumns(input.columns));
		this.db.transaction(() => {
			this.assertNameFree(name, current.id);
			this.db
				.prepare(
					"UPDATE view SET name = ?, query = ?, columns = ?, updated_at = ? WHERE id = ?",
				)
				.run(name, query, columns, now(), current.id);
		})();
		return toView(this.rowById(current.id));
	}

	delete(ref: string): void {
		this.db.prepare("DELETE FROM view WHERE id = ?").run(this.row(ref).id);
	}

	/** Places the view directly before or after another view. */
	rank(ref: string, target: RankTarget): View {
		const before = "before" in target;
		const item = this.row(ref);
		const anchor = this.row(before ? target.before : target.after);
		if (anchor.id === item.id) {
			throw new UrukError(
				"invalid_argument",
				"cannot rank a view next to itself",
			);
		}
		this.db.transaction(() => {
			const neighbour = this.db
				.prepare(
					`SELECT ${before ? "max" : "min"}(rank) AS rank FROM view
					 WHERE id != ? AND rank ${before ? "<" : ">"} ?`,
				)
				.get(item.id, anchor.rank) as { rank: string | null };
			const rank = before
				? generateKeyBetween(neighbour.rank, anchor.rank)
				: generateKeyBetween(anchor.rank, neighbour.rank);
			this.db
				.prepare("UPDATE view SET rank = ?, updated_at = ? WHERE id = ?")
				.run(rank, now(), item.id);
		})();
		return toView(this.rowById(item.id));
	}

	/**
	 * Runs once per DB (the `views_seeded` flag): creates `DEFAULT_VIEWS` when
	 * there are no views, so deleting every view later sticks. A DB that
	 * already has views just gets the flag. Returns what it created.
	 */
	seedDefaults(): View[] {
		return this.db.transaction(() => {
			if (this.settings.internal("views_seeded") !== null) return [];
			this.settings.setInternal("views_seeded", "1");
			const { n } = this.db.prepare("SELECT count(*) AS n FROM view").get() as {
				n: number;
			};
			return n === 0 ? DEFAULT_VIEWS.map((v) => this.create(v)) : [];
		})();
	}

	private row(ref: string): ViewRow {
		const match = VIEW_REF.exec(ref);
		const row = (
			match
				? this.db
						.prepare("SELECT * FROM view WHERE seq = ?")
						.get(Number(match[1]))
				: this.db.prepare("SELECT * FROM view WHERE name = ?").get(ref)
		) as ViewRow | undefined;
		if (!row) throw new UrukError("not_found", `view ${ref} not found`);
		return row;
	}

	private rowById(id: number): ViewRow {
		return this.db
			.prepare("SELECT * FROM view WHERE id = ?")
			.get(id) as ViewRow;
	}

	private assertNameFree(name: string, exceptId: number | null): void {
		const taken = this.db
			.prepare("SELECT 1 FROM view WHERE name = ? AND id IS NOT ?")
			.get(name, exceptId);
		if (taken) {
			throw new UrukError("conflict", `a view named ${name} already exists`);
		}
	}
}

function toView(row: ViewRow): View {
	return {
		id: `V-${row.seq}`,
		name: row.name,
		query: row.query,
		columns: JSON.parse(row.columns) as ViewColumn[],
		rank: row.rank,
		created_at: row.created_at,
		updated_at: row.updated_at,
	};
}

/** Trimmed; not empty and not shaped like a `V-<n>` ref (which would shadow lookup by name). */
function requireName(value: string): string {
	const name = value.trim();
	if (name === "") {
		throw new UrukError("invalid_argument", "view name must not be empty");
	}
	if (ID_SHAPED.test(name)) {
		throw new UrukError(
			"invalid_argument",
			`view name ${name} looks like a view ID`,
		);
	}
	return name;
}

/** The query text, trimmed, once it parses (`InvalidQueryError` with spans otherwise). */
function validQuery(value: string): string {
	parseTicketQuery(value);
	return value.trim();
}

function validColumns(columns: readonly string[]): ViewColumn[] {
	for (const column of columns) {
		if (!(VIEW_COLUMNS as readonly string[]).includes(column)) {
			throw new UrukError(
				"invalid_argument",
				`unknown column: ${column} (expected ${VIEW_COLUMNS.join(", ")})`,
			);
		}
	}
	if (new Set(columns).size !== columns.length) {
		throw new UrukError("invalid_argument", "columns must not repeat");
	}
	return columns as ViewColumn[];
}
