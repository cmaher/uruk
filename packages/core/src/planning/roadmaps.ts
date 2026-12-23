import type { Db } from "../db.js";
import { UrukError } from "../errors.js";
import {
	PLAN_STATUSES,
	type PlanStatus,
	TICKET_STATUSES,
	type TicketStatus,
} from "../model.js";
import type { ProjectManager } from "../projects.js";
import { type RankTarget, rankNextTo } from "../rank.js";
import { ancestorIds } from "../sql.js";
import { planId, ROADMAP_SCOPE } from "./ids.js";
import {
	type CreatePlanItem,
	countByStatus,
	insertPlanItem,
	type ListPlanItems,
	listPlanRows,
	type PlanItem,
	type PlanRow,
	planRow,
	toPlanItem,
	type UpdatePlanItem,
	updatePlanItem,
} from "./shared.js";

/** A roadmap (= Linear initiative): groups features and can nest. */
export interface Roadmap extends PlanItem {
	/** The parent roadmap's ID; it may be in another project. */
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

export interface ListRoadmaps extends ListPlanItems {
	/** Direct children of this roadmap; absent lists every roadmap. */
	parent?: string | undefined;
}

/** `sub(id)`: the roadmap bound to `?` and all its descendants. */
const SUBTREE_CTE = `sub(id) AS (
	SELECT ? UNION SELECT r.id FROM roadmap r JOIN sub ON r.parent_id = sub.id
)`;

export class RoadmapManager {
	constructor(
		private readonly db: Db,
		private readonly projects: ProjectManager,
	) {}

	/** Internal id of `mcraft-R1` / `R-14`, live or retired (case-insensitive). Throws not_found. Internal ids — never serialize. */
	resolve(ref: string): number {
		return planId(this.db, ROADMAP_SCOPE, ref, "not_found");
	}

	create(input: CreateRoadmap): Roadmap {
		const parent =
			input.parent === undefined
				? null
				: planRow(this.db, ROADMAP_SCOPE, this.parentId(input.parent));
		return this.roadmap(
			insertPlanItem(this.db, this.projects, ROADMAP_SCOPE, parent, input),
		);
	}

	get(ref: string): Roadmap {
		return this.roadmap(this.resolve(ref));
	}

	update(ref: string, input: UpdateRoadmap): Roadmap {
		const current = planRow(this.db, ROADMAP_SCOPE, this.resolve(ref));
		let parent = current.parent;
		if (input.parent !== undefined) {
			parent =
				input.parent === null ? null : this.parentId(input.parent, current.id);
		}
		updatePlanItem(
			this.db,
			this.projects,
			ROADMAP_SCOPE,
			current,
			parent,
			input,
		);
		return this.roadmap(current.id);
	}

	/** Roadmaps by rank matching every filter in `query`. */
	list(query: ListRoadmaps = {}): Roadmap[] {
		const parent =
			query.parent === undefined ? null : this.resolve(query.parent);
		return listPlanRows(
			this.db,
			this.projects,
			ROADMAP_SCOPE,
			parent,
			query,
		).map((row) => this.toRoadmap(row));
	}

	/** Places the roadmap directly before or after a sibling (same parent). */
	rank(ref: string, target: RankTarget): Roadmap {
		const resolve = (r: string) => this.resolve(r);
		return this.roadmap(
			rankNextTo(this.db, ROADMAP_SCOPE, resolve(ref), target, resolve),
		);
	}

	/** The external ID of an internal id, for other managers' outputs. */
	externalId(id: number): string {
		return toPlanItem(planRow(this.db, ROADMAP_SCOPE, id), ROADMAP_SCOPE).id;
	}

	private roadmap(id: number): Roadmap {
		return this.toRoadmap(planRow(this.db, ROADMAP_SCOPE, id));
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
			...toPlanItem(row, ROADMAP_SCOPE),
			parent: row.parent === null ? null : this.externalId(row.parent),
			feature_counts: countByStatus(PLAN_STATUSES, features),
			ticket_counts: countByStatus(TICKET_STATUSES, tickets),
		};
	}

	/** Resolves a parent ref (`invalid_parent`); `cycle` if `childId` would become its own ancestor. */
	private parentId(ref: string, childId?: number): number {
		const id = planId(this.db, ROADMAP_SCOPE, ref, "invalid_parent");
		if (
			childId !== undefined &&
			ancestorIds(this.db, "roadmap", id).includes(childId)
		) {
			throw new UrukError(
				"cycle",
				`parent ${ref} would make the roadmap its own ancestor`,
			);
		}
		return id;
	}
}
