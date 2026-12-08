import type { Db } from "../db.js";
import { TICKET_STATUSES, type TicketStatus } from "../model.js";
import { type RankTarget, rankAnchor, rankNextTo } from "../rank.js";
import type { RoadmapManager } from "./roadmaps.js";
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

const SCOPE: PlanScope = {
	table: "feature",
	parentColumn: "roadmap_id",
	prefix: "F",
};

/** A feature (= Linear project): groups tickets from any projects. */
export interface Feature extends PlanItem {
	/** `R-<seq>` */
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

export interface ListFeatures {
	/** Only features directly in this roadmap. */
	roadmap?: string | undefined;
	/** Only these statuses; empty or absent means every status. */
	statuses?: Feature["status"][] | undefined;
}

export class FeatureManager {
	constructor(
		private readonly db: Db,
		private readonly roadmaps: RoadmapManager,
	) {}

	/** Internal id of `F-12` (case-insensitive). Throws not_found. Internal ids — never serialize. */
	resolve(ref: string): number {
		return planId(this.db, SCOPE, ref, "not_found");
	}

	create(input: CreateFeature): Feature {
		const roadmap =
			input.roadmap === undefined ? null : this.roadmapId(input.roadmap);
		return this.feature(insertPlanItem(this.db, SCOPE, roadmap, input));
	}

	get(ref: string): Feature {
		return this.feature(this.resolve(ref));
	}

	update(ref: string, input: UpdateFeature): Feature {
		const current = planRow(this.db, SCOPE, this.resolve(ref));
		let roadmap = current.parent;
		if (input.roadmap !== undefined) {
			roadmap = input.roadmap === null ? null : this.roadmapId(input.roadmap);
		}
		updatePlanItem(this.db, SCOPE, current, roadmap, input);
		return this.feature(current.id);
	}

	/** Features by rank, optionally only one roadmap's and only some statuses. */
	list(query: ListFeatures = {}): Feature[] {
		const roadmap =
			query.roadmap === undefined ? null : this.roadmaps.resolve(query.roadmap);
		return listPlanRows(this.db, SCOPE, roadmap, query.statuses).map((row) =>
			this.toFeature(row),
		);
	}

	/** Places the feature directly before or after a sibling (same roadmap). */
	rank(ref: string, target: RankTarget): Feature {
		const anchor = rankAnchor(target);
		const item = planRow(this.db, SCOPE, this.resolve(ref));
		const other = planRow(this.db, SCOPE, this.resolve(anchor.ref));
		rankNextTo(this.db, SCOPE, item, other, anchor.before);
		return this.feature(item.id);
	}

	private feature(id: number): Feature {
		return this.toFeature(planRow(this.db, SCOPE, id));
	}

	private toFeature(row: PlanRow): Feature {
		const tickets = this.db
			.prepare(
				"SELECT status, count(*) AS n FROM ticket WHERE feature_id = ? GROUP BY status",
			)
			.all(row.id) as { status: string; n: number }[];
		return {
			...toPlanItem(row, SCOPE),
			roadmap:
				row.parent === null ? null : this.roadmaps.externalId(row.parent),
			ticket_counts: countByStatus(TICKET_STATUSES, tickets),
		};
	}

	/** A feature's roadmap must exist (`invalid_argument`). */
	private roadmapId(ref: string): number {
		return planId(this.db, this.roadmaps.scope, ref, "invalid_argument");
	}
}
