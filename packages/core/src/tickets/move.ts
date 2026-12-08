import type { Db } from "../db.js";
import { UrukError } from "../errors.js";
import { now } from "../paths.js";
import type { ProjectRow } from "../projects.js";
import { allocateSeq } from "./queries.js";
import type { TicketRow } from "./types.js";

/** One re-keyed ticket: its retired external ID and its new one. */
export interface MovedTicket {
	from: string;
	to: string;
}

/**
 * Moves `root` (and, with `children`, every descendant still in the root's
 * project) to `target`, all in one transaction. Each moved ticket keeps its
 * internal id, so edges, meta, activities, parent links and older aliases stay
 * attached; its old external ID becomes an alias and it gets a fresh seq in
 * `target` with `repo_id` cleared (repos belong to the old project).
 * Descendants in other projects are left alone. Returns moves in tree order.
 */
export function moveTickets(
	db: Db,
	root: TicketRow,
	target: ProjectRow,
	children: boolean,
): MovedTicket[] {
	if (root.project_id === target.id) {
		throw new UrukError(
			"invalid_argument",
			`ticket is already in project ${target.key}`,
		);
	}
	const upsertAlias = db.prepare(
		`INSERT INTO ticket_alias (alias, ticket_id) VALUES (?, ?)
		 ON CONFLICT (alias) DO UPDATE SET ticket_id = excluded.ticket_id`,
	);
	const rekey = db.prepare(
		"UPDATE ticket SET project_id = ?, seq = ?, repo_id = NULL, updated_at = ? WHERE id = ?",
	);
	return db.transaction(() => {
		const source = db
			.prepare("SELECT key FROM project WHERE id = ?")
			.get(root.project_id) as { key: string };
		const at = now();
		return movedIds(db, root, children).map(({ id, seq }) => {
			const from = `${source.key}-${seq}`;
			// Same rule as project rename: an alias means the ticket that most
			// recently held that ID.
			upsertAlias.run(from, id);
			const next = allocateSeq(db, target.id);
			rekey.run(target.id, next, at, id);
			return { from, to: `${target.key}-${next}` };
		});
	})();
}

/** The root and, with `children`, its descendants in the root's project, depth-first by rank. */
function movedIds(
	db: Db,
	root: TicketRow,
	children: boolean,
): { id: number; seq: number }[] {
	if (!children) return [{ id: root.id, seq: root.seq }];
	return db
		.prepare(
			`WITH RECURSIVE tree(id, path) AS (
				SELECT id, rank FROM ticket WHERE id = ?
				UNION ALL
				SELECT c.id, tree.path || '/' || c.rank
				FROM ticket c JOIN tree ON c.parent_id = tree.id
			 )
			 SELECT t.id, t.seq FROM tree JOIN ticket t ON t.id = tree.id
			 WHERE t.project_id = ? ORDER BY tree.path, t.id`,
		)
		.all(root.id, root.project_id) as { id: number; seq: number }[];
}
