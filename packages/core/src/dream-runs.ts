/**
 * `dream_run`: one row per `uruk dream start` (an agent running `/brain:dream` in a Rex block),
 * closed by `uruk dream finish`. Concurrent runs are recorded, never locked out.
 */
import type { BrainLinkManager } from "./brain-links.js";
import type { BrainManager } from "./brains.js";
import type { Db } from "./db.js";
import { UrukError } from "./errors.js";
import { DREAM_OUTCOMES, type DreamOutcome } from "./model.js";
import { now } from "./paths.js";

export interface DreamRun {
	id: number;
	brain: string;
	started_at: string;
	rex_block: string;
	finished_at: string | null;
	outcome: DreamOutcome | null;
}

export interface DreamRuns {
	/** Newest first, at most `RUN_HISTORY`. */
	runs: DreamRun[];
	/**
	 * Cross-section markdown links indexed since the newest finished run ended (all, if none
	 * finished): links a run added itself do not make the brain due again.
	 */
	new_links: number;
}

export const RUN_HISTORY = 20;

const COLUMNS =
	"r.id, b.name AS brain, r.started_at, r.rex_block, r.finished_at, r.outcome";

export class DreamRunManager {
	constructor(
		private readonly db: Db,
		private readonly brains: BrainManager,
		private readonly links: BrainLinkManager,
	) {}

	/** Records a run started in Rex block `rexBlock`. */
	start(name: string, rexBlock: string): DreamRun {
		const brain = this.brains.row(name);
		if (rexBlock.trim() === "") {
			throw new UrukError("invalid_argument", "rex_block must not be empty");
		}
		const { lastInsertRowid } = this.db
			.prepare(
				"INSERT INTO dream_run (brain_id, started_at, rex_block) VALUES (?, ?, ?)",
			)
			.run(brain.id, now(), rexBlock);
		return this.get(Number(lastInsertRowid));
	}

	/** Finishes the brain's newest unfinished run; not_found when every run is finished. */
	finish(name: string, outcome: DreamOutcome): DreamRun {
		if (!(DREAM_OUTCOMES as readonly string[]).includes(outcome)) {
			throw new UrukError(
				"invalid_argument",
				`unknown outcome: ${outcome} (expected one of ${DREAM_OUTCOMES.join(", ")})`,
			);
		}
		const brain = this.brains.row(name);
		const open = this.db
			.prepare(
				"SELECT id FROM dream_run WHERE brain_id = ? AND finished_at IS NULL ORDER BY started_at DESC, id DESC LIMIT 1",
			)
			.get(brain.id) as { id: number } | undefined;
		if (!open) {
			throw new UrukError(
				"not_found",
				`brain ${name} has no unfinished dream run`,
			);
		}
		this.db
			.prepare("UPDATE dream_run SET finished_at = ?, outcome = ? WHERE id = ?")
			.run(now(), outcome, open.id);
		return this.get(open.id);
	}

	/** The brain's recent runs and the links new since the newest finished one. */
	list(name: string): DreamRuns {
		const brain = this.brains.row(name);
		const runs = this.db
			.prepare(
				`SELECT ${COLUMNS} FROM dream_run r JOIN brain b ON b.id = r.brain_id
				 WHERE r.brain_id = ? ORDER BY r.started_at DESC, r.id DESC LIMIT ?`,
			)
			.all(brain.id, RUN_HISTORY) as DreamRun[];
		const finished = this.db
			.prepare(
				"SELECT max(finished_at) AS at FROM dream_run WHERE brain_id = ? AND finished_at IS NOT NULL",
			)
			.get(brain.id) as { at: string | null };
		return { runs, new_links: this.links.countSince(name, finished.at) };
	}

	private get(id: number): DreamRun {
		return this.db
			.prepare(
				`SELECT ${COLUMNS} FROM dream_run r JOIN brain b ON b.id = r.brain_id WHERE r.id = ?`,
			)
			.get(id) as DreamRun;
	}
}
