import { join } from "node:path";
import type { Db } from "./db.js";
import { UrukError } from "./errors.js";
import { canonicalPath, isWithin, now } from "./paths.js";
import type { Repo, RepoRow } from "./repos.js";
import { insertAlias } from "./tickets/queries.js";

/** Lowercase letters, digits and inner dashes (mirrors `@uruk/contract`'s projectKey). */
const PROJECT_KEY = /^[a-z](?:[a-z0-9-]*[a-z0-9])?$/;

export interface Project {
	key: string;
	name: string;
	root_dir: string | null;
	created_at: string | null;
	updated_at: string | null;
}

export interface ProjectRow extends Project {
	id: number;
	next_seq: number;
}

export interface CreateProject {
	key: string;
	/** Defaults to the key. */
	name?: string | undefined;
	root_dir?: string | undefined;
}

export interface UpdateProject {
	name?: string | undefined;
	/** `null` clears it. */
	root_dir?: string | null | undefined;
}

export interface ResolvedCwd {
	project: Project;
	repo: Repo | null;
}

export class ProjectManager {
	constructor(private readonly db: Db) {}

	add(input: CreateProject): Project {
		const key = validKey(input.key);
		const rootDir = input.root_dir
			? canonicalPath(input.root_dir, "root_dir")
			: null;
		if (this.find(key)) {
			throw new UrukError("conflict", `project ${key} already exists`);
		}
		this.assertKeyNotRetired(key, null);
		this.assertRootFree(rootDir, null);
		const at = now();
		this.db
			.prepare(
				"INSERT INTO project (key, name, root_dir, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
			)
			.run(key, input.name ?? key, rootDir, at, at);
		return this.get(key);
	}

	list(): Project[] {
		const rows = this.db
			.prepare("SELECT * FROM project ORDER BY key")
			.all() as ProjectRow[];
		return rows.map(toProject);
	}

	get(key: string): Project {
		return toProject(this.row(key));
	}

	/** The project's full row, for other managers. Throws not_found. Internal ids — never serialize. */
	row(key: string): ProjectRow {
		const row = this.find(key);
		if (!row) throw new UrukError("not_found", `project ${key} not found`);
		return row;
	}

	/** Like `row` but undefined when missing. Internal ids — never serialize. */
	find(key: string): ProjectRow | undefined {
		return this.db.prepare("SELECT * FROM project WHERE key = ?").get(key) as
			| ProjectRow
			| undefined;
	}

	/** Internal ids — never serialize. */
	byId(id: number): ProjectRow {
		const row = this.db.prepare("SELECT * FROM project WHERE id = ?").get(id) as
			| ProjectRow
			| undefined;
		if (!row) throw new UrukError("not_found", "project not found");
		return row;
	}

	update(key: string, input: UpdateProject): Project {
		const project = this.row(key);
		if (input.name !== undefined && input.name.length === 0) {
			throw new UrukError("invalid_argument", "project name must not be empty");
		}
		let rootDir = project.root_dir;
		if (input.root_dir !== undefined) {
			rootDir =
				input.root_dir === null
					? null
					: canonicalPath(input.root_dir, "root_dir");
			this.assertRootFree(rootDir, project.id);
		}
		this.db
			.prepare(
				"UPDATE project SET name = ?, root_dir = ?, updated_at = ? WHERE id = ?",
			)
			.run(input.name ?? project.name, rootDir, now(), project.id);
		return this.get(key);
	}

	/**
	 * Changes the key. Every ticket's old external ID (`<oldKey>-<seq>`) becomes
	 * an alias, so old references keep resolving.
	 */
	rename(oldKey: string, newKey: string): Project {
		const project = this.row(oldKey);
		const key = validKey(newKey);
		if (key === project.key) return toProject(project);
		if (this.find(key)) {
			throw new UrukError("conflict", `project ${key} already exists`);
		}
		this.assertKeyNotRetired(key, project.id);
		this.db.transaction(() => {
			const tickets = this.db
				.prepare("SELECT id, seq FROM ticket WHERE project_id = ?")
				.all(project.id) as { id: number; seq: number }[];
			for (const ticket of tickets) {
				insertAlias(this.db, `${project.key}-${ticket.seq}`, ticket.id);
			}
			this.db
				.prepare("UPDATE project SET key = ?, updated_at = ? WHERE id = ?")
				.run(key, now(), project.id);
		})();
		return this.get(key);
	}

	/**
	 * The project whose root_dir most deeply contains `cwd`, and within it the
	 * repo whose directory most deeply contains `cwd`; null when none matches.
	 */
	resolveCwd(cwd: string): ResolvedCwd | null {
		const path = canonicalPath(cwd, "cwd");
		const roots = this.db
			.prepare("SELECT * FROM project WHERE root_dir IS NOT NULL")
			.all() as ProjectRow[];
		const project = longest(
			roots.filter((p) => isWithin(path, p.root_dir as string)),
			(p) => p.root_dir as string,
		);
		if (!project) return null;
		const root = project.root_dir as string;
		const repos = this.db
			.prepare("SELECT * FROM repo WHERE project_id = ?")
			.all(project.id) as RepoRow[];
		const repo = longest(
			repos.filter((r) => isWithin(path, join(root, r.path))),
			(r) => join(root, r.path),
		);
		return {
			project: toProject(project),
			repo: repo
				? { project: project.key, name: repo.name, path: repo.path }
				: null,
		};
	}

	/**
	 * Refuses `key` unless every alias `<key>-<n>` is the former ID of a ticket
	 * in project `selfId` whose seq is still `n` (so adopting the key makes that
	 * ID live again for the same ticket). Otherwise a live ID would shadow an
	 * alias naming a different ticket, and an issued ID would change meaning.
	 */
	private assertKeyNotRetired(key: string, selfId: number | null): void {
		const prefix = `${key}-`;
		const rows = this.db
			.prepare(
				`SELECT a.alias, t.project_id, t.seq FROM ticket_alias a JOIN ticket t ON t.id = a.ticket_id
				 WHERE substr(a.alias, 1, ?) = ?`,
			)
			.all(prefix.length, prefix) as {
			alias: string;
			project_id: number;
			seq: number;
		}[];
		const taken = rows.filter((row) => {
			const n = row.alias.slice(prefix.length);
			return (
				// Only a canonical seq can become live (see TicketManager.resolve).
				/^[1-9]\d*$/.test(n) &&
				!(row.project_id === selfId && row.seq === Number(n))
			);
		});
		if (taken.length > 0) {
			throw new UrukError(
				"conflict",
				`project key ${key} is retired: ${taken.length} alias(es) such as ${taken[0]?.alias} still refer to other tickets`,
			);
		}
	}

	private assertRootFree(rootDir: string | null, selfId: number | null): void {
		if (rootDir === null) return;
		const owner = this.db
			.prepare("SELECT id, key FROM project WHERE root_dir = ?")
			.get(rootDir) as { id: number; key: string } | undefined;
		if (owner && owner.id !== selfId) {
			throw new UrukError(
				"conflict",
				`root_dir ${rootDir} already belongs to project ${owner.key}`,
			);
		}
	}
}

function validKey(key: string): string {
	if (!PROJECT_KEY.test(key)) {
		throw new UrukError(
			"invalid_argument",
			`invalid project key ${JSON.stringify(key)}: use lowercase letters, digits and inner dashes, starting with a letter`,
		);
	}
	return key;
}

function toProject(row: ProjectRow): Project {
	return {
		key: row.key,
		name: row.name,
		root_dir: row.root_dir,
		created_at: row.created_at,
		updated_at: row.updated_at,
	};
}

function longest<T>(items: T[], path: (item: T) => string): T | undefined {
	let best: T | undefined;
	for (const item of items) {
		if (!best || path(item).length > path(best).length) best = item;
	}
	return best;
}
