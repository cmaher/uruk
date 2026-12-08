import type { Db } from "../db.js";
import { UrukError } from "../errors.js";
import {
	PLAN_STATUSES,
	type PlanStatus,
	TICKET_STATUSES,
	type TicketStatus,
} from "../model.js";
import { type RankTarget, rankAnchor, rankNextTo } from "../rank.js";
import {
	type CreatePlanItem,
	countByStatus,
	insertPlanItem,
	listPlanRows,
	type PlanItem,
	type PlanRow,
	type PlanScope,
	planId,
	planRow,
	toPlanItem,
	type UpdatePlanItem,
	updatePlanItem,
} from "./shared.js";

/** A roadmap (= Linear initiative): groups features and can nest. */
export interface Roadmap extends PlanItem {
	/** `R-<seq>` of the parent roadmap. */
	parent: string | null;
	/** Features in this roadmap and its descendants, by status. */
	feature_counts: Record<PlanStatus, number>;
	/** Tickets under those features, by status. */
	ticket_counts: Record<TicketStatus, number>;
}

export interface CreateRoadmap extends CreatePlanItem {
	parent?: string | undefined;
}

/** `null` clears the parent; `undefined` leaves a field unchanged. */
export interface UpdateRoadmap extends UpdatePlanItem {
	parent?: string | null | undefined;
}

export interface ListRoadmaps {
	/** Direct children of this roadmap; absent lists every roadmap. */
	parent?: string | undefined;
	/** Only these statuses; empty or absent means every status. */
	statuses?: PlanStatus[] | undefined;
}

/** `sub(id)`: the roadmap bound to `?` and all its descendants. */
const SUBTREE_CTE = `sub(id) AS (
	SELECT ? UNION SELECT r.id FROM roadmap r JOIN sub ON r.parent_id = sub.id
)`;

export class RoadmapManager {
	readonly scope: PlanScope = {
		table: "roadmap",
		parentColumn: "parent_id",
		prefix: "R",
	};

	constructor(private readonly db: Db) {}

	/** Internal id of `R-3` (case-insensitive). Throws not_found. Internal ids — never serialize. */
	resolve(ref: string): number {
		return planId(this.db, this.scope, ref, "not_found");
	}

	create(input: CreateRoadmap): Roadmap {
		const parent =
			input.parent === undefined ? null : this.parentId(input.parent);
		return this.roadmap(insertPlanItem(this.db, this.scope, parent, input));
	}

	get(ref: string): Roadmap {
		return this.roadmap(this.resolve(ref));
	}

	update(ref: string, input: UpdateRoadmap): Roadmap {
		const current = planRow(this.db, this.scope, this.resolve(ref));
		let parent = current.parent;
		if (input.parent !== undefined) {
			parent =
				input.parent === null ? null : this.parentId(input.parent, current.id);
		}
		updatePlanItem(this.db, this.scope, current, parent, input);
		return this.roadmap(current.id);
	}

	/** Roadmaps by rank, optionally only one parent's children and only some statuses. */
	list(query: ListRoadmaps = {}): Roadmap[] {
		const parent =
			query.parent === undefined ? null : this.resolve(query.parent);
		return listPlanRows(this.db, this.scope, parent, query.statuses).map(
			(row) => this.toRoadmap(row),
		);
	}

	/** Places the roadmap directly before or after a sibling (same parent). */
	rank(ref: string, target: RankTarget): Roadmap {
		const anchor = rankAnchor(target);
		const item = planRow(this.db, this.scope, this.resolve(ref));
		const other = planRow(this.db, this.scope, this.resolve(anchor.ref));
		rankNextTo(this.db, this.scope, item, other, anchor.before);
		return this.roadmap(item.id);
	}

	/** `R-<seq>` of an internal id, for other managers' outputs. */
	externalId(id: number): string {
		return toPlanItem(planRow(this.db, this.scope, id), this.scope).id;
	}

	private roadmap(id: number): Roadmap {
		return this.toRoadmap(planRow(this.db, this.scope, id));
	}

	private toRoadmap(row: PlanRow): Roadmap {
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
			...toPlanItem(row, this.scope),
			parent: row.parent === null ? null : this.externalId(row.parent),
			feature_counts: countByStatus(PLAN_STATUSES, features),
			ticket_counts: countByStatus(TICKET_STATUSES, tickets),
		};
	}

	/** Resolves a parent ref (`invalid_parent`); `cycle` if `childId` would become its own ancestor. */
	private parentId(ref: string, childId?: number): number {
		const id = planId(this.db, this.scope, ref, "invalid_parent");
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
