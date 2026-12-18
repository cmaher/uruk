import { isAbsolute, posix } from "node:path";
import type { Db } from "./db.js";
import { UrukError } from "./errors.js";
import { canonicalPath, isWithin, now } from "./paths.js";

/** Lowercase letters, digits and inner dashes (mirrors `@uruk/contract`'s brainName). */
const BRAIN_NAME = /^[a-z](?:[a-z0-9-]*[a-z0-9])?$/;

export interface Brain {
	name: string;
	/** Absolute path of the brain's working tree. */
	path: string;
	remote: string | null;
	/** Absolute dir prefix: projects whose root is under it default to this brain. */
	default_for: string | null;
	created_at: string | null;
	updated_at: string | null;
	/** When the search index last scanned the brain; null if never. */
	indexed_at: string | null;
}

export interface BrainRow extends Brain {
	id: number;
}

export interface CreateBrain {
	name: string;
	path: string;
	remote?: string | undefined;
	default_for?: string | undefined;
}

export interface UpdateBrain {
	path?: string | undefined;
	/** `null` clears it. */
	remote?: string | null | undefined;
	/** `null` clears it. */
	default_for?: string | null | undefined;
}

export class BrainManager {
	constructor(private readonly db: Db) {}

	add(input: CreateBrain): Brain {
		if (!BRAIN_NAME.test(input.name)) {
			throw new UrukError(
				"invalid_argument",
				`invalid brain name ${JSON.stringify(input.name)}: use lowercase letters, digits and inner dashes, starting with a letter`,
			);
		}
		if (this.find(input.name)) {
			throw new UrukError("conflict", `brain ${input.name} already exists`);
		}
		const path = canonicalPath(input.path, "brain path");
		const defaultFor = optionalPath(input.default_for, "default_for");
		this.assertFree(path, defaultFor, null);
		const at = now();
		this.db
			.prepare(
				"INSERT INTO brain (name, path, remote, default_for, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
			)
			.run(input.name, path, remote(input.remote), defaultFor, at, at);
		return this.get(input.name);
	}

	list(): Brain[] {
		const rows = this.db
			.prepare("SELECT * FROM brain ORDER BY name")
			.all() as BrainRow[];
		return rows.map(toBrain);
	}

	get(name: string): Brain {
		return toBrain(this.row(name));
	}

	/** Internal ids — never serialize. Throws not_found. */
	row(name: string): BrainRow {
		const row = this.find(name);
		if (!row) throw new UrukError("not_found", `brain ${name} not found`);
		return row;
	}

	update(name: string, input: UpdateBrain): Brain {
		const brain = this.row(name);
		const path =
			input.path === undefined
				? brain.path
				: canonicalPath(input.path, "brain path");
		const defaultFor =
			input.default_for === undefined
				? brain.default_for
				: optionalPath(input.default_for ?? undefined, "default_for");
		this.assertFree(path, defaultFor, brain.id);
		const moved = path !== brain.path;
		this.db.transaction(() => {
			this.db
				.prepare(
					"UPDATE brain SET path = ?, remote = ?, default_for = ?, updated_at = ?, indexed_at = ? WHERE id = ?",
				)
				.run(
					path,
					input.remote === undefined ? brain.remote : remote(input.remote),
					defaultFor,
					now(),
					moved ? null : brain.indexed_at,
					brain.id,
				);
			// A new working tree: drop the old index so the next search rescans.
			if (moved) {
				this.db
					.prepare("DELETE FROM brain_doc WHERE brain_id = ?")
					.run(brain.id);
			}
		})();
		return this.get(name);
	}

	/** Unregisters the brain (never touches files); refuses while projects use it. */
	remove(name: string): Brain {
		const brain = this.row(name);
		const users = this.db
			.prepare("SELECT key FROM project WHERE brain_id = ? ORDER BY key")
			.all(brain.id) as { key: string }[];
		if (users.length > 0) {
			throw new UrukError(
				"conflict",
				`brain ${name} is used by project(s) ${users.map((u) => u.key).join(", ")}; clear their brain first`,
			);
		}
		this.db.prepare("DELETE FROM brain WHERE id = ?").run(brain.id);
		return toBrain(brain);
	}

	/**
	 * The brain for a project rooted at `root`: the one whose `default_for` is
	 * the longest whole-segment prefix of it, else the only brain with no
	 * `default_for`, else null.
	 */
	resolveForRoot(root: string): Brain | null {
		const path = canonicalPath(root, "root");
		const rows = this.db.prepare("SELECT * FROM brain").all() as BrainRow[];
		let best: { row: BrainRow; prefix: string } | undefined;
		for (const row of rows) {
			if (row.default_for === null) continue;
			// Canonicalise again: the dir may have appeared since it was stored.
			const prefix = canonicalPath(row.default_for, "default_for");
			if (!isWithin(path, prefix)) continue;
			if (!best || prefix.length > best.prefix.length) best = { row, prefix };
		}
		if (best) return toBrain(best.row);
		const fallbacks = rows.filter((row) => row.default_for === null);
		return fallbacks.length === 1 && fallbacks[0]
			? toBrain(fallbacks[0])
			: null;
	}

	private find(name: string): BrainRow | undefined {
		return this.db.prepare("SELECT * FROM brain WHERE name = ?").get(name) as
			| BrainRow
			| undefined;
	}

	/** path and default_for must each belong to no other brain. */
	private assertFree(
		path: string,
		defaultFor: string | null,
		selfId: number | null,
	): void {
		const owner = (column: "path" | "default_for", value: string) =>
			this.db
				.prepare(
					`SELECT id, name FROM brain WHERE ${column} = ? AND id IS NOT ?`,
				)
				.get(value, selfId) as { name: string } | undefined;
		const pathOwner = owner("path", path);
		if (pathOwner) {
			throw new UrukError(
				"conflict",
				`path ${path} already belongs to brain ${pathOwner.name}`,
			);
		}
		const prefixOwner = defaultFor && owner("default_for", defaultFor);
		if (prefixOwner) {
			throw new UrukError(
				"conflict",
				`default_for ${defaultFor} already belongs to brain ${prefixOwner.name}`,
			);
		}
	}
}

/**
 * A section path relative to the brain: normalised, never absolute, never
 * containing a `..` segment, never empty.
 */
export function brainSection(value: string): string {
	const segments = value.split(/[\\/]/);
	if (isAbsolute(value) || segments.includes("..")) {
		throw new UrukError(
			"invalid_argument",
			`brain section must be relative and inside the brain: ${value}`,
		);
	}
	const section = posix.normalize(segments.join("/")).replace(/\/+$/, "");
	if (section === "" || section === ".") {
		throw new UrukError("invalid_argument", "brain section must not be empty");
	}
	return section;
}

function optionalPath(value: string | undefined, what: string): string | null {
	return value === undefined ? null : canonicalPath(value, what);
}

function remote(value: string | null | undefined): string | null {
	if (value === "") {
		throw new UrukError("invalid_argument", "brain remote must not be empty");
	}
	return value ?? null;
}

function toBrain({ id: _id, ...brain }: BrainRow): Brain {
	return brain;
}
