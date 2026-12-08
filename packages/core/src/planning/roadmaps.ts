import type { Db } from "../db.js";
import { UrukError } from "../errors.js";
import {
	PLAN_STATUSES,
	type PlanStatus,
	parsePlanStatus,
	TICKET_STATUSES,
	type TicketStatus,
} from "../model.js";
import { now } from "../paths.js";
import {
	appendRank,
	type RankScope,
	type RankTarget,
	rankAnchor,
	rankNextTo,
} from "../rank.js";
import {
	countByStatus,
	findPlanId,
	nextPlanSeq,
	type PlanItem,
	type PlanRow,
	requirePlanTitle,
	toPlanItem,
} from "./shared.js";

const SCOPE: RankScope = { table: "roadmap", parentColumn: "parent_id" };

/** A roadmap (= Linear initiative): groups features and can nest. */
export interface Roadmap extends PlanItem {
	/** `R-<seq>` of the parent roadmap. */
	parent: string | null;
	/** Features in this roadmap and its descendants, by status. */
	feature_counts: Record<PlanStatus, number>;
	/** Tickets under those features, by status. */
	ticket_counts: Record<TicketStatus, number>;
}

/** Internal ids — never serialize. */
export interface RoadmapRow extends PlanRow {
	parent_id: number | null;
}

export interface CreateRoadmap {
	title: string;
	body?: string | undefined;
	status?: PlanStatus | undefined;
	parent?: string | undefined;
}

/** `null` clears the parent; `undefined` leaves a field unchanged. */
export interface UpdateRoadmap {
	title?: string | undefined;
	body?: string | undefined;
	status?: PlanStatus | undefined;
	parent?: string | null | undefined;
}

export interface ListRoadmaps {
	/** Direct children of this roadmap; absent lists every roadmap. */
	parent?: string | undefined;
	status?: PlanStatus | undefined;
}

/** `sub(id)`: the roadmap bound to `?` and all its descendants. */
const SUBTREE_CTE = `sub(id) AS (
	SELECT ? UNION SELECT r.id FROM roadmap r JOIN sub ON r.parent_id = sub.id
)`;

export class RoadmapManager {
	constructor(private readonly db: Db) {}

	/** Internal id of `R-3` (case-insensitive). Throws not_found. Internal ids — never serialize. */
	resolve(ref: string): number {
		const id = findPlanId(this.db, "roadmap", "R", ref);
		if (id === undefined) {
			throw new UrukError("not_found", `roadmap ${ref} not found`);
		}
		return id;
	}

	create(input: CreateRoadmap): Roadmap {
		const title = requirePlanTitle(input.title);
		const status = parsePlanStatus(input.status ?? "backlog");
		const parentId = input.parent ? this.parentId(input.parent) : null;
		const id = this.db.transaction(() => {
			const at = now();
			const result = this.db
				.prepare(
					`INSERT INTO roadmap (seq, parent_id, title, body, status, rank, created_at, updated_at)
					 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
				)
				.run(
					nextPlanSeq(this.db, "roadmap"),
					parentId,
					title,
					input.body ?? "",
					status,
					appendRank(this.db, SCOPE, parentId),
					at,
					at,
				);
			return Number(result.lastInsertRowid);
		})();
		return this.roadmap(this.row(id));
	}

	get(ref: string): Roadmap {
		return this.roadmap(this.row(this.resolve(ref)));
	}

	update(ref: string, input: UpdateRoadmap): Roadmap {
		const current = this.row(this.resolve(ref));
		const next: RoadmapRow = { ...current };
		if (input.title !== undefined) next.title = requirePlanTitle(input.title);
		if (input.body !== undefined) next.body = input.body;
		if (input.status !== undefined) next.status = parsePlanStatus(input.status);
		if (input.parent !== undefined) {
			next.parent_id =
				input.parent === null ? null : this.parentId(input.parent, current.id);
		}
		this.db.transaction(() => {
			if (next.parent_id !== current.parent_id) {
				next.rank = appendRank(this.db, SCOPE, next.parent_id, current.id);
			}
			this.db
				.prepare(
					`UPDATE roadmap SET title = ?, body = ?, status = ?, parent_id = ?, rank = ?,
					  updated_at = ? WHERE id = ?`,
				)
				.run(
					next.title,
					next.body,
					next.status,
					next.parent_id,
					next.rank,
					now(),
					current.id,
				);
		})();
		return this.roadmap(this.row(current.id));
	}

	/** Roadmaps by rank, optionally only one parent's children and one status. */
	list(query: ListRoadmaps = {}): Roadmap[] {
		const parentId =
			query.parent === undefined ? null : this.resolve(query.parent);
		const status =
			query.status === undefined ? null : parsePlanStatus(query.status);
		const rows = this.db
			.prepare(
				`SELECT * FROM roadmap WHERE (? IS NULL OR parent_id = ?) AND (? IS NULL OR status = ?)
				 ORDER BY rank, id`,
			)
			.all(parentId, parentId, status, status) as RoadmapRow[];
		return rows.map((row) => this.roadmap(row));
	}

	/** Places the roadmap directly before or after a sibling (same parent). */
	rank(ref: string, target: RankTarget): Roadmap {
		const item = this.row(this.resolve(ref));
		const anchor = rankAnchor(target);
		const other = this.row(this.resolve(anchor.ref));
		rankNextTo(this.db, SCOPE, ranked(item), ranked(other), anchor.before);
		return this.roadmap(this.row(item.id));
	}

	/** Internal ids — never serialize. */
	row(id: number): RoadmapRow {
		const row = this.db.prepare("SELECT * FROM roadmap WHERE id = ?").get(id) as
			| RoadmapRow
			| undefined;
		if (!row) throw new UrukError("not_found", "roadmap not found");
		return row;
	}

	/** `R-<seq>` of an internal id, for other managers' outputs. */
	externalId(id: number): string {
		return `R-${this.row(id).seq}`;
	}

	private roadmap(row: RoadmapRow): Roadmap {
		const features = this.db
			.prepare(
				`WITH RECURSIVE ${SUBTREE_CTE}
				 SELECT status, count(*) AS n FROM feature
				 WHERE roadmap_id IN (SELECT id FROM sub) GROUP BY status`,
			)
			.all(row.id) as { status: string; n: number }[];
		const tickets = this.db
			.prepare(
				`WITH RECURSIVE ${SUBTREE_CTE}
				 SELECT t.status, count(*) AS n FROM ticket t JOIN feature f ON f.id = t.feature_id
				 WHERE f.roadmap_id IN (SELECT id FROM sub) GROUP BY t.status`,
			)
			.all(row.id) as { status: string; n: number }[];
		return {
			...toPlanItem(row, "R"),
			parent: row.parent_id === null ? null : this.externalId(row.parent_id),
			feature_counts: countByStatus(PLAN_STATUSES, features),
			ticket_counts: countByStatus(TICKET_STATUSES, tickets),
		};
	}

	/** Resolves a parent ref; `cycle` if `childId` would become its own ancestor. */
	private parentId(ref: string, childId?: number): number {
		const id = findPlanId(this.db, "roadmap", "R", ref);
		if (id === undefined) {
			throw new UrukError("invalid_parent", `parent roadmap ${ref} not found`);
		}
		if (childId !== undefined && this.ancestorsOf(id).includes(childId)) {
			throw new UrukError(
				"cycle",
				`parent ${ref} would make the roadmap its own ancestor`,
			);
		}
		return id;
	}

	/** `id` and its ancestors. */
	private ancestorsOf(id: number): number[] {
		const rows = this.db
			.prepare(
				`WITH RECURSIVE up(id) AS (
					SELECT ? UNION SELECT r.parent_id FROM roadmap r JOIN up ON r.id = up.id
				 ) SELECT id FROM up WHERE id IS NOT NULL`,
			)
			.all(id) as { id: number }[];
		return rows.map((row) => row.id);
	}
}

function ranked(row: RoadmapRow) {
	return { id: row.id, parent: row.parent_id, rank: row.rank };
}
