import type { Db } from "../db.js";
import { TICKET_STATUSES, type TicketStatus } from "../model.js";
import type { ProjectManager } from "../projects.js";
import { type RankTarget, rankNextTo } from "../rank.js";
import { FEATURE_SCOPE, planId, ROADMAP_SCOPE } from "./ids.js";
import type { RoadmapManager } from "./roadmaps.js";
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

/** A feature (= Linear project): groups tickets from any projects. */
export interface Feature extends PlanItem {
	/** Its roadmap's ID; the roadmap may be in another project. */
	roadmap: string | null;
	/** Tickets in this feature, across all projects, by status. */
	ticket_counts: Record<TicketStatus, number>;
}

export interface CreateFeature extends CreatePlanItem {
	roadmap?: string | undefined;
}

/** `null` clears the roadmap; `undefined` leaves a field unchanged. */
export interface UpdateFeature extends UpdatePlanItem {
	roadmap?: string | null | undefined;
}

export interface ListFeatures extends ListPlanItems {
	/** Only features directly in this roadmap. */
	roadmap?: string | undefined;
}

export class FeatureManager {
	constructor(
		private readonly db: Db,
		private readonly projects: ProjectManager,
		private readonly roadmaps: RoadmapManager,
	) {}

	/** Internal id of `mcraft-F1` / `F-93`, live or retired (case-insensitive). Throws not_found. Internal ids — never serialize. */
	resolve(ref: string): number {
		return planId(this.db, FEATURE_SCOPE, ref, "not_found");
	}

	create(input: CreateFeature): Feature {
		const roadmap =
			input.roadmap === undefined
				? null
				: planRow(this.db, ROADMAP_SCOPE, this.roadmapId(input.roadmap));
		return this.feature(
			insertPlanItem(this.db, this.projects, FEATURE_SCOPE, roadmap, input),
		);
	}

	get(ref: string): Feature {
		return this.feature(this.resolve(ref));
	}

	update(ref: string, input: UpdateFeature): Feature {
		const current = planRow(this.db, FEATURE_SCOPE, this.resolve(ref));
		let roadmap = current.parent;
		if (input.roadmap !== undefined) {
			roadmap = input.roadmap === null ? null : this.roadmapId(input.roadmap);
		}
		updatePlanItem(
			this.db,
			this.projects,
			FEATURE_SCOPE,
			current,
			roadmap,
			input,
		);
		return this.feature(current.id);
	}

	/** Features by rank matching every filter in `query`. */
	list(query: ListFeatures = {}): Feature[] {
		const roadmap =
			query.roadmap === undefined ? null : this.roadmaps.resolve(query.roadmap);
		return listPlanRows(
			this.db,
			this.projects,
			FEATURE_SCOPE,
			roadmap,
			query,
		).map((row) => this.toFeature(row));
	}

	/** Places the feature directly before or after a sibling (same roadmap). */
	rank(ref: string, target: RankTarget): Feature {
		const resolve = (r: string) => this.resolve(r);
		return this.feature(
			rankNextTo(this.db, FEATURE_SCOPE, resolve(ref), target, resolve),
		);
	}

	private feature(id: number): Feature {
		return this.toFeature(planRow(this.db, FEATURE_SCOPE, id));
	}

	private toFeature(row: PlanRow): Feature {
		const tickets = this.db
			.prepare(
				"SELECT status, count(*) AS n FROM ticket WHERE feature_id = ? GROUP BY status",
			)
			.all(row.id) as { status: string; n: number }[];
		return {
			...toPlanItem(row, FEATURE_SCOPE),
			roadmap:
				row.parent === null ? null : this.roadmaps.externalId(row.parent),
			ticket_counts: countByStatus(TICKET_STATUSES, tickets),
		};
	}

	/** A feature's roadmap must exist (`invalid_argument`). */
	private roadmapId(ref: string): number {
		return planId(this.db, ROADMAP_SCOPE, ref, "invalid_argument");
	}
}
