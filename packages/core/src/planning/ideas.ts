import { formatPlanRef } from "@uruk/contract";
import type { Db } from "../db.js";
import { UrukError } from "../errors.js";
import { type IdeaStatus, parseIdeaStatus, requireTitle } from "../model.js";
import { now } from "../paths.js";
import type { ProjectManager } from "../projects.js";
import { inList, whereClause } from "../sql.js";
import type { FeatureManager } from "./features.js";
import {
	allocatePlanSeq,
	FEATURE_SCOPE,
	IDEA_SCOPE,
	planExternalIdSql,
	planId,
	ROADMAP_SCOPE,
} from "./ids.js";
import type { RoadmapManager } from "./roadmaps.js";
import {
	type ListPlace,
	placeConditions,
	projectIdOf,
	rekeyPlanItem,
} from "./shared.js";

/** Something that might be worth doing: a title and notes, in a project or general. */
export interface Idea {
	/** `<project>-I<seq>`, or `I-<seq>` when general. */
	id: string;
	title: string;
	body: string;
	/** Project key, or null for a general idea. */
	project: string | null;
	status: IdeaStatus;
	/** Current ID of the feature or roadmap it became. */
	promoted_to: string | null;
	created_at: string;
	updated_at: string;
}

export interface CreateIdea {
	title: string;
	body?: string | undefined;
	/** `null` or absent: general. */
	project?: string | null | undefined;
}

export interface UpdateIdea {
	title?: string | undefined;
	body?: string | undefined;
	/** Moves the idea (`null` = general): a new ID there, the old one stays an alias. */
	project?: string | null | undefined;
}

export interface ListIdeas extends ListPlace {
	/** Only these statuses; empty or absent means open. */
	status?: IdeaStatus[] | undefined;
}

export type PromoteIdea =
	| { to: "feature"; roadmap?: string | undefined }
	| { to: "roadmap" };

/** Internal ids — never serialize. */
interface IdeaRow extends Omit<Idea, "id"> {
	id: number;
	seq: number;
	project_id: number | null;
}

const OPEN: IdeaStatus = "open";
const PROMOTED: IdeaStatus = "promoted";
const DROPPED: IdeaStatus = "dropped";

const SELECT_IDEA = `SELECT i.*, p.key AS project, coalesce(
	(SELECT ${planExternalIdSql(FEATURE_SCOPE, "f")} FROM feature f WHERE f.id = i.feature_id),
	(SELECT ${planExternalIdSql(ROADMAP_SCOPE, "r")} FROM roadmap r WHERE r.id = i.roadmap_id)
) AS promoted_to FROM idea i LEFT JOIN project p ON p.id = i.project_id`;

export class IdeaManager {
	constructor(
		private readonly db: Db,
		private readonly projects: ProjectManager,
		private readonly features: FeatureManager,
		private readonly roadmaps: RoadmapManager,
	) {}

	create(input: CreateIdea): Idea {
		const title = requireTitle(input.title);
		const project = input.project ?? null;
		const projectId = projectIdOf(this.projects, project);
		const id = this.db.transaction(() => {
			const at = now();
			return this.db
				.prepare(
					`INSERT INTO idea (project_id, seq, title, body, status, created_at, updated_at)
					 VALUES (?, ?, ?, ?, ?, ?, ?)`,
				)
				.run(
					projectId,
					allocatePlanSeq(this.db, IDEA_SCOPE, project),
					title,
					input.body ?? "",
					OPEN,
					at,
					at,
				).lastInsertRowid;
		})();
		return this.idea(Number(id));
	}

	/** By `mcraft-I1` / `I-1`, live or retired (case-insensitive). */
	get(ref: string): Idea {
		return toIdea(this.row(ref));
	}

	/** Newest first. */
	list(query: ListIdeas = {}): Idea[] {
		const statuses = (query.status?.length ? query.status : [OPEN]).map(
			parseIdeaStatus,
		);
		const clause = whereClause([
			...placeConditions(this.projects, query),
			inList("i.status", statuses),
		]);
		const rows = this.db
			.prepare(`${SELECT_IDEA} ${clause.sql} ORDER BY i.id DESC`)
			.all(...clause.params) as IdeaRow[];
		return rows.map(toIdea);
	}

	/** Edits or moves the idea; naming only the project it is already in changes nothing. */
	update(ref: string, input: UpdateIdea): Idea {
		const current = this.row(ref);
		const title =
			input.title === undefined ? current.title : requireTitle(input.title);
		this.db.transaction(() => {
			const place = rekeyPlanItem(
				this.db,
				this.projects,
				IDEA_SCOPE,
				current,
				input.project,
			);
			const edited = input.title !== undefined || input.body !== undefined;
			if (input.project !== undefined && !place.moved && !edited) return;
			this.db
				.prepare(
					"UPDATE idea SET project_id = ?, seq = ?, title = ?, body = ?, updated_at = ? WHERE id = ?",
				)
				.run(
					place.projectId,
					place.seq,
					title,
					input.body ?? current.body,
					now(),
					current.id,
				);
		})();
		return this.idea(current.id);
	}

	/** Open to dropped. */
	drop(ref: string): Idea {
		return this.setStatus(ref, OPEN, DROPPED);
	}

	/** Dropped back to open. */
	restore(ref: string): Idea {
		return this.setStatus(ref, DROPPED, OPEN);
	}

	/**
	 * Creates a feature or roadmap with the idea's title and body in the idea's
	 * project and marks the idea promoted to it, in one transaction.
	 */
	promote(ref: string, input: PromoteIdea): Idea {
		const idea = this.require(ref, OPEN);
		const { title, body, project } = idea;
		this.db.transaction(() => {
			const scope = input.to === "feature" ? FEATURE_SCOPE : ROADMAP_SCOPE;
			const target =
				input.to === "feature"
					? this.features.create({
							title,
							body,
							project,
							roadmap: input.roadmap,
						})
					: this.roadmaps.create({ title, body, project });
			this.db
				.prepare(
					`UPDATE idea SET status = ?, ${scope.table}_id = ?, updated_at = ? WHERE id = ?`,
				)
				.run(
					PROMOTED,
					planId(this.db, scope, target.id, "internal"),
					now(),
					idea.id,
				);
		})();
		return this.idea(idea.id);
	}

	private setStatus(ref: string, from: IdeaStatus, to: IdeaStatus): Idea {
		const { id } = this.require(ref, from);
		this.db
			.prepare("UPDATE idea SET status = ?, updated_at = ? WHERE id = ?")
			.run(to, now(), id);
		return this.idea(id);
	}

	/** The idea's row; a `conflict` unless its status is `status`. */
	private require(ref: string, status: IdeaStatus): IdeaRow {
		const row = this.row(ref);
		if (row.status !== status) {
			throw new UrukError(
				"conflict",
				`idea ${toIdea(row).id} is ${row.status}, not ${status}`,
			);
		}
		return row;
	}

	private row(ref: string): IdeaRow {
		return this.rowById(planId(this.db, IDEA_SCOPE, ref, "not_found"));
	}

	private rowById(id: number): IdeaRow {
		return this.db.prepare(`${SELECT_IDEA} WHERE i.id = ?`).get(id) as IdeaRow;
	}

	private idea(id: number): Idea {
		return toIdea(this.rowById(id));
	}
}

function toIdea(row: IdeaRow): Idea {
	return {
		id: formatPlanRef(IDEA_SCOPE.prefix, row),
		title: row.title,
		body: row.body,
		project: row.project,
		status: row.status,
		promoted_to: row.promoted_to,
		created_at: row.created_at,
		updated_at: row.updated_at,
	};
}
