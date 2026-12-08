import type { Db } from "./db.js";
import { UrukError } from "./errors.js";
import { relativePath } from "./paths.js";
import type { ProjectManager } from "./projects.js";

export interface Repo {
	project: string;
	name: string;
	/** Relative to the project's root_dir. */
	path: string;
}

export interface RepoRow {
	id: number;
	project_id: number;
	name: string;
	path: string;
}

export interface CreateRepo {
	name: string;
	/** Defaults to the repo name. */
	path?: string | undefined;
}

export class RepoManager {
	constructor(
		private readonly db: Db,
		private readonly projects: ProjectManager,
	) {}

	add(projectKey: string, input: CreateRepo): Repo {
		const project = this.projects.row(projectKey);
		if (input.name.length === 0) {
			throw new UrukError("invalid_argument", "repo name must not be empty");
		}
		const path = relativePath(input.path ?? input.name, "repo path");
		if (this.find(project.id, input.name)) {
			throw new UrukError(
				"conflict",
				`repo ${input.name} already exists in project ${project.key}`,
			);
		}
		this.db
			.prepare("INSERT INTO repo (project_id, name, path) VALUES (?, ?, ?)")
			.run(project.id, input.name, path);
		return { project: project.key, name: input.name, path };
	}

	list(projectKey: string): Repo[] {
		const project = this.projects.row(projectKey);
		const rows = this.db
			.prepare("SELECT name, path FROM repo WHERE project_id = ? ORDER BY name")
			.all(project.id) as { name: string; path: string }[];
		return rows.map((row) => ({ project: project.key, ...row }));
	}

	/** Removes the repo and returns it; tickets that named it keep existing with no repo. */
	remove(projectKey: string, name: string): Repo {
		const project = this.projects.row(projectKey);
		const repo = this.find(project.id, name);
		if (!repo) {
			throw new UrukError(
				"not_found",
				`repo ${name} not found in project ${project.key}`,
			);
		}
		this.db.transaction(() => {
			this.db
				.prepare("UPDATE ticket SET repo_id = NULL WHERE repo_id = ?")
				.run(repo.id);
			this.db.prepare("DELETE FROM repo WHERE id = ?").run(repo.id);
		})();
		return { project: project.key, name: repo.name, path: repo.path };
	}

	/** Internal ids — never serialize. */
	find(projectId: number, name: string): RepoRow | undefined {
		return this.db
			.prepare("SELECT * FROM repo WHERE project_id = ? AND name = ?")
			.get(projectId, name) as RepoRow | undefined;
	}
}
