import type { Db } from "./db.js";
import { UrukError } from "./errors.js";
import type { EdgeKind } from "./model.js";
import type { TicketManager } from "./tickets/manager.js";
import { BLOCKS } from "./tickets/rollups.js";

const RELATES_TO: EdgeKind = "relates_to";

/** `blocks` edges (blocker → blocked) and symmetric `relates_to` links between tickets. */
export class GraphManager {
	constructor(
		private readonly db: Db,
		private readonly tickets: TicketManager,
	) {}

	/** Records that `blockerRef` blocks `ref`. Adding an existing block is a no-op. */
	addBlock(ref: string, blockerRef: string): void {
		const blocked = this.tickets.resolve(ref);
		const blocker = this.tickets.resolve(blockerRef);
		if (blocked === blocker) {
			throw new UrukError("cycle", `ticket ${ref} cannot block itself`);
		}
		// blocker → blocked closes a cycle iff blocked already reaches blocker.
		if (this.reaches(blocked, blocker)) {
			throw new UrukError(
				"cycle",
				`${blockerRef} blocking ${ref} would create a blocker cycle`,
			);
		}
		this.insert(blocker, blocked, BLOCKS);
	}

	removeBlock(ref: string, blockerRef: string): void {
		const blocked = this.tickets.resolve(ref);
		const blocker = this.tickets.resolve(blockerRef);
		if (!this.remove(blocker, blocked, BLOCKS)) {
			throw new UrukError("not_found", `${blockerRef} does not block ${ref}`);
		}
	}

	/** Links two tickets; the link is stored once and seen from both sides. */
	addLink(ref: string, otherRef: string): void {
		const [source, target] = this.linkPair(ref, otherRef);
		this.insert(source, target, RELATES_TO);
	}

	removeLink(ref: string, otherRef: string): void {
		const [source, target] = this.linkPair(ref, otherRef);
		if (!this.remove(source, target, RELATES_TO)) {
			throw new UrukError("not_found", `${ref} is not linked to ${otherRef}`);
		}
	}

	private linkPair(ref: string, otherRef: string): [number, number] {
		const a = this.tickets.resolve(ref);
		const b = this.tickets.resolve(otherRef);
		if (a === b) {
			throw new UrukError(
				"invalid_argument",
				`ticket ${ref} cannot link to itself`,
			);
		}
		return a < b ? [a, b] : [b, a];
	}

	private insert(source: number, target: number, kind: EdgeKind): void {
		this.db
			.prepare(
				"INSERT OR IGNORE INTO edge (source_id, target_id, kind) VALUES (?, ?, ?)",
			)
			.run(source, target, kind);
	}

	private remove(source: number, target: number, kind: EdgeKind): boolean {
		const result = this.db
			.prepare(
				"DELETE FROM edge WHERE source_id = ? AND target_id = ? AND kind = ?",
			)
			.run(source, target, kind);
		return result.changes > 0;
	}

	/** Depth-first search along `blocks` edges from `from` looking for `to`. */
	private reaches(from: number, to: number): boolean {
		const next = this.db.prepare(
			"SELECT target_id AS id FROM edge WHERE source_id = ? AND kind = ?",
		);
		const seen = new Set<number>([from]);
		const stack = [from];
		for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
			for (const { id: target } of next.all(id, BLOCKS) as { id: number }[]) {
				if (target === to) return true;
				if (!seen.has(target)) {
					seen.add(target);
					stack.push(target);
				}
			}
		}
		return false;
	}
}
