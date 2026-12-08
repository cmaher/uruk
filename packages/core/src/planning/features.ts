import type { Db } from "../db.js";
import { UrukError } from "../errors.js";
import {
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
import type { RoadmapManager } from "./roadmaps.js";
import {
	countByStatus,
	findPlanId,
	nextPlanSeq,
	type PlanItem,
	type PlanRow,
	requirePlanTitle,
	toPlanItem,
} from "./shared.js";

const SCOPE: RankScope = { table: "feature", parentColumn: "roadmap_id" };

/** A feature (= Linear project): groups tickets from any projects. */
export interface Feature extends PlanItem {
	/** `R-<seq>` */
	roadmap: string | null;
	/** Tickets in this feature, across all projects, by status. */
	ticket_counts: Record<TicketStatus, number>;
}

/** Internal ids — never serialize. */
export interface FeatureRow extends PlanRow {
	roadmap_id: number | null;
}

export interface CreateFeature {
	title: string;
	body?: string | undefined;
	status?: PlanStatus | undefined;
	roadmap?: string | undefined;
}

/** `null` clears the roadmap; `undefined` leaves a field unchanged. */
export interface UpdateFeature {
	title?: string | undefined;
	body?: string | undefined;
	status?: PlanStatus | undefined;
	roadmap?: string | null | undefined;
}

export interface ListFeatures {
	/** Only features directly in this roadmap. */
	roadmap?: string | undefined;
	status?: PlanStatus | undefined;
}

export class FeatureManager {
	constructor(
		private readonly db: Db,
		private readonly roadmaps: RoadmapManager,
	) {}

	/** Internal id of `F-12` (case-insensitive). Throws not_found. Internal ids — never serialize. */
	resolve(ref: string): number {
		const id = findPlanId(this.db, "feature", "F", ref);
		if (id === undefined) {
			throw new UrukError("not_found", `feature ${ref} not found`);
		}
		return id;
	}

	create(input: CreateFeature): Feature {
		const title = requirePlanTitle(input.title);
		const status = parsePlanStatus(input.status ?? "backlog");
		const roadmapId = input.roadmap ? this.roadmapId(input.roadmap) : null;
		const id = this.db.transaction(() => {
			const at = now();
			const result = this.db
				.prepare(
					`INSERT INTO feature (seq, roadmap_id, title, body, status, rank, created_at, updated_at)
					 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
				)
				.run(
					nextPlanSeq(this.db, "feature"),
					roadmapId,
					title,
					input.body ?? "",
					status,
					appendRank(this.db, SCOPE, roadmapId),
					at,
					at,
				);
			return Number(result.lastInsertRowid);
		})();
		return this.feature(this.row(id));
	}

	get(ref: string): Feature {
		return this.feature(this.row(this.resolve(ref)));
	}

	update(ref: string, input: UpdateFeature): Feature {
		const current = this.row(this.resolve(ref));
		const next: FeatureRow = { ...current };
		if (input.title !== undefined) next.title = requirePlanTitle(input.title);
		if (input.body !== undefined) next.body = input.body;
		if (input.status !== undefined) next.status = parsePlanStatus(input.status);
		if (input.roadmap !== undefined) {
			next.roadmap_id =
				input.roadmap === null ? null : this.roadmapId(input.roadmap);
		}
		this.db.transaction(() => {
			if (next.roadmap_id !== current.roadmap_id) {
				next.rank = appendRank(this.db, SCOPE, next.roadmap_id, current.id);
			}
			this.db
				.prepare(
					`UPDATE feature SET title = ?, body = ?, status = ?, roadmap_id = ?, rank = ?,
					  updated_at = ? WHERE id = ?`,
				)
				.run(
					next.title,
					next.body,
					next.status,
					next.roadmap_id,
					next.rank,
					now(),
					current.id,
				);
		})();
		return this.feature(this.row(current.id));
	}

	/** Features by rank, optionally only one roadmap's and one status. */
	list(query: ListFeatures = {}): Feature[] {
		const roadmapId =
			query.roadmap === undefined ? null : this.roadmaps.resolve(query.roadmap);
		const status =
			query.status === undefined ? null : parsePlanStatus(query.status);
		const rows = this.db
			.prepare(
				`SELECT * FROM feature WHERE (? IS NULL OR roadmap_id = ?) AND (? IS NULL OR status = ?)
				 ORDER BY rank, id`,
			)
			.all(roadmapId, roadmapId, status, status) as FeatureRow[];
		return rows.map((row) => this.feature(row));
	}

	/** Places the feature directly before or after a sibling (same roadmap). */
	rank(ref: string, target: RankTarget): Feature {
		const item = this.row(this.resolve(ref));
		const anchor = rankAnchor(target);
		const other = this.row(this.resolve(anchor.ref));
		rankNextTo(this.db, SCOPE, ranked(item), ranked(other), anchor.before);
		return this.feature(this.row(item.id));
	}

	/** Internal ids — never serialize. */
	row(id: number): FeatureRow {
		const row = this.db.prepare("SELECT * FROM feature WHERE id = ?").get(id) as
			| FeatureRow
			| undefined;
		if (!row) throw new UrukError("not_found", "feature not found");
		return row;
	}

	private feature(row: FeatureRow): Feature {
		const tickets = this.db
			.prepare(
				"SELECT status, count(*) AS n FROM ticket WHERE feature_id = ? GROUP BY status",
			)
			.all(row.id) as { status: string; n: number }[];
		return {
			...toPlanItem(row, "F"),
			roadmap:
				row.roadmap_id === null
					? null
					: this.roadmaps.externalId(row.roadmap_id),
			ticket_counts: countByStatus(TICKET_STATUSES, tickets),
		};
	}

	/** A feature's roadmap must exist (`invalid_argument`). */
	private roadmapId(ref: string): number {
		const id = findPlanId(this.db, "roadmap", "R", ref);
		if (id === undefined) {
			throw new UrukError("invalid_argument", `roadmap ${ref} not found`);
		}
		return id;
	}
}

function ranked(row: FeatureRow) {
	return { id: row.id, parent: row.roadmap_id, rank: row.rank };
}
