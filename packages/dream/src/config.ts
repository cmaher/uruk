/**
 * The dream config: the first ```` ```toml ```` block in `<brain>/DREAM.md`.
 *
 * Every project-specific fact dream uses lives here. The block is validated on load so a typo or
 * an unfillable template fails loudly instead of silently turning refs `unknown`.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { z } from "zod";
import { DreamError } from "./errors.js";
import { compare, isDate, normalize } from "./files.js";
import { Glob } from "./glob.js";
import {
	type CompiledRegex,
	compileRust,
	escapeRegex,
	rustRegex,
} from "./regex.js";

export const ROLES = [
	"durable",
	"scratch",
	"episodic",
	"procedure",
	"orientation",
] as const;
export type Role = (typeof ROLES)[number];

const BLOCK_RE = /^```toml[^\n]*\n(.*?)^```/ms;
/** Repo names: the key form frontmatter `- <key>: <value>` items parse. */
const REPO_NAME_RE = rustRegex(String.raw`^[\w-]+$`);
const PLACEHOLDER_RE = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

const int = z.number().int();
const uint = int.nonnegative();
const stringMap = z.record(z.string(), z.string());

const folderSchema = z.strictObject({
	path: z.string(),
	role: z.enum(ROLES),
	promote_to: z.string().nullable().default(null),
});

/** Untagged, as in ur: a plain regex string, or a table (extra keys ignored). */
const patternSchema = z.union([
	z.string(),
	z.object({ regex: z.string(), set: stringMap.default({}) }),
]);

const refKindSchema = z.strictObject({
	kind: z.string(),
	/** Canonical id template over pattern groups, e.g. `{repo}#{n}`. Unset: the matched text. */
	id: z.string().nullable().default(null),
	patterns: z.array(patternSchema).default([]),
	/** Read-only check command as argv, with `{group}` placeholders. Unset: uncheckable. */
	check: z.array(z.string()).nullable().default(null),
	/** Regex over the check's stdout; group 1 (or the whole match) is the state. */
	state: z.string().nullable().default(null),
	done: z.array(z.string()).default([]),
	not_done: z.array(z.string()).default([]),
});

const rawConfigSchema = z.strictObject({
	off_limits: z.array(z.string()).default([]),
	folders: z.array(folderSchema).default([]),
	ref_kinds: z.array(refKindSchema).default([]),
	unclassified: z
		.strictObject({
			pattern: z.string().nullable().default(null),
			ignore: z.array(z.string()).default([]),
		})
		.prefault({}),
	discovery: z
		.strictObject({
			allowed: z.boolean().default(false),
			max_calls: uint.max(0xffffffff).default(0),
		})
		.prefault({}),
	thresholds: z
		.strictObject({
			quiet_days: int.default(14),
			/** uruk only: days after the last run when `uruk dream due` says a dream is due. */
			dream_days: int.positive().optional(),
		})
		.prefault({}),
	review: z
		.strictObject({
			per_run: uint.default(1),
			initial_days: int.default(30),
			min_days: int.default(7),
			max_days: int.default(180),
		})
		.prefault({}),
	repos: z
		.array(
			z.strictObject({
				name: z.string(),
				/** Host path of a clone: absolute, `~/`-relative, or relative to the brain. */
				path: z.string(),
				/** Revision changes are listed up to. Never fetched. */
				branch: z.string().default("origin/master"),
			}),
		)
		.default([]),
	harvest: z
		.strictObject({
			transcripts: z.array(z.string()).default([]),
			memory: z.array(z.string()).default([]),
			since: z.string().nullable().default(null),
			max_sessions: uint.default(10),
			idle_minutes: int.default(60),
			max_message_chars: uint.default(2000),
		})
		.prefault({}),
});

/** The config block as written, with defaults filled: what `config` prints. */
export type RawConfig = z.infer<typeof rawConfigSchema>;
export type RawRefKind = z.infer<typeof refKindSchema>;
export type Repo = RawConfig["repos"][number];

export interface Pattern {
	regex: CompiledRegex;
	set: Record<string, string>;
}

export interface RefKind extends Omit<RawRefKind, "patterns"> {
	patterns: Pattern[];
}

/** A validated config with compiled patterns. */
export class Config {
	private constructor(
		readonly raw: RawConfig,
		readonly kinds: RefKind[],
		readonly unclassified: RegExp | null,
		private readonly offLimits: Glob[],
	) {}

	static load(brain: string): Config {
		const path = join(brain, "DREAM.md");
		let text: string;
		try {
			text = readFileSync(path, "utf8");
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code === "ENOENT") {
				throw new DreamError(`${path} not found: run brain:init`);
			}
			throw e;
		}
		try {
			return Config.parse(text);
		} catch (e) {
			throw new DreamError(`${path}: ${(e as Error).message}`);
		}
	}

	static parse(dreamMd: string): Config {
		const block = BLOCK_RE.exec(dreamMd);
		if (!block) throw new DreamError("no ```toml config block: run brain:init");
		let doc: unknown;
		try {
			doc = parseToml(block[1] as string);
		} catch (e) {
			throw new DreamError(
				`config block is not valid: ${(e as Error).message}`,
			);
		}
		const parsed = rawConfigSchema.safeParse(doc);
		if (!parsed.success) {
			const issue = parsed.error.issues[0];
			const where = issue?.path.length ? `${formatPath(issue.path)}: ` : "";
			throw new DreamError(
				`config block is not valid: ${where}${issue?.message}`,
			);
		}
		return Config.fromRaw(sortSets(parsed.data));
	}

	private static fromRaw(raw: RawConfig): Config {
		const r = raw.review;
		if (
			!(
				r.min_days <= r.initial_days &&
				r.initial_days <= r.max_days &&
				r.min_days > 0
			)
		) {
			throw new DreamError(
				"review: need 0 < min_days <= initial_days <= max_days",
			);
		}
		const names = new Set<string>();
		for (const repo of raw.repos) {
			if (!REPO_NAME_RE.test(repo.name)) {
				throw new DreamError(
					`repos: name ${JSON.stringify(repo.name)} must be letters, digits, '_' or '-' (the form \`sources\` frontmatter keys take)`,
				);
			}
			if (names.has(repo.name)) {
				throw new DreamError(
					`repos: name ${JSON.stringify(repo.name)} repeats`,
				);
			}
			names.add(repo.name);
			if (repo.path === "")
				throw new DreamError(`repos: ${repo.name} has an empty path`);
		}
		for (const f of raw.folders) {
			for (const path of [f.path, f.promote_to]) {
				if (path !== null && !insideBrain(path)) {
					throw new DreamError(
						`folders: path ${JSON.stringify(path)} is outside the brain`,
					);
				}
			}
		}
		const h = raw.harvest;
		for (const g of [...h.transcripts, ...h.memory]) {
			wrap(`harvest: bad glob ${JSON.stringify(g)}`, () => new Glob(g));
		}
		if (h.since !== null && !isDate(h.since)) {
			throw new DreamError(
				`harvest.since: ${JSON.stringify(h.since)} is not YYYY-MM-DD`,
			);
		}
		if (
			h.max_sessions === 0 ||
			h.max_message_chars === 0 ||
			h.idle_minutes < 0
		) {
			throw new DreamError(
				"harvest: need max_sessions > 0, max_message_chars > 0, idle_minutes >= 0",
			);
		}
		const kinds = raw.ref_kinds.map(compileKind);
		const pattern = raw.unclassified.pattern;
		const unclassified =
			pattern === null
				? null
				: wrap("unclassified.pattern", () => compileRust(pattern).regex);
		const offLimits = raw.off_limits.map((p) =>
			wrap(`off_limits: ${p}`, () => new Glob(p)),
		);
		return new Config(raw, kinds, unclassified, offLimits);
	}

	kind(name: string): RefKind | undefined {
		return this.kinds.find((k) => k.kind === name);
	}

	repo(name: string): Repo | undefined {
		return this.raw.repos.find((r) => r.name === name);
	}

	isOffLimits(rel: string): boolean {
		return this.offLimits.some((g) => g.matches(rel));
	}

	/** Folder paths with the given role, without surrounding slashes. */
	folders(role: Role): string[] {
		return this.raw.folders
			.filter((f) => f.role === role)
			.map((f) => trimSlashes(f.path));
	}

	ignoreUnclassified(text: string): boolean {
		return this.raw.unclassified.ignore.some((p) => text.startsWith(p));
	}
}

/**
 * A folder path names a directory in the brain once its slashes are trimmed (as ur uses it:
 * `/reference/` is `reference`, `.` the root); it must never climb out with `..`.
 */
function insideBrain(path: string): boolean {
	return normalize(trimSlashes(path)) !== null;
}

export function trimSlashes(path: string): string {
	return path.replace(/^\/+|\/+$/g, "");
}

/** Expand a config path: `~/` to the home directory, a relative path under `brain`. */
export function expand(brain: string, path: string): string {
	if (path.startsWith("~/")) return join(homedir(), path.slice(2));
	return isAbsolute(path) ? path : join(brain, path);
}

function compileKind(raw: RawRefKind): RefKind {
	const name = raw.kind;
	const patterns: Pattern[] = [];
	for (const p of raw.patterns) {
		const [source, set] = typeof p === "string" ? [p, {}] : [p.regex, p.set];
		const regex = wrap(`ref kind ${name}: bad pattern`, () =>
			compileRust(source),
		);
		const available = new Set([...regex.names, ...Object.keys(set)]);
		const templates = [
			...(raw.id === null ? [] : [raw.id]),
			...(raw.check ?? []),
		];
		for (const t of templates) {
			const n = placeholders(t).find((x) => !available.has(x));
			if (n !== undefined) {
				throw new DreamError(
					`ref kind ${name}: pattern ${JSON.stringify(source)} does not provide {${n}} used in ${JSON.stringify(t)}`,
				);
			}
		}
		patterns.push({ regex, set });
	}
	if (
		raw.check !== null &&
		raw.done.length === 0 &&
		raw.not_done.length === 0
	) {
		throw new DreamError(
			`ref kind ${name}: a check needs \`done\` or \`not_done\` states`,
		);
	}
	const state = raw.state;
	if (state !== null) {
		// Placeholders become escaped group values at check time; any sample value will do.
		const sample = Object.fromEntries(placeholders(state).map((n) => [n, "x"]));
		wrap(`ref kind ${name}: bad state regex`, () =>
			compileRust(fillEscaped(state, sample)),
		);
	}
	return { ...raw, patterns };
}

function placeholders(template: string): string[] {
	return [...template.matchAll(PLACEHOLDER_RE)].map((m) => m[1] as string);
}

/** Replace `{name}` with its group value. `null` if a placeholder has no value. */
export function fill(
	template: string,
	groups: Record<string, string>,
): string | null {
	let missing = false;
	const out = template.replace(PLACEHOLDER_RE, (_, n: string) => {
		const v = groups[n];
		if (v === undefined) missing = true;
		return v ?? "";
	});
	return missing ? null : out;
}

/**
 * Replace `{name}` placeholders that have a group value with the regex-escaped value; leave
 * everything else (including regex quantifiers like `\d{4}`) untouched.
 */
export function fillEscaped(
	template: string,
	groups: Record<string, string>,
): string {
	return template.replace(PLACEHOLDER_RE, (whole, n: string) => {
		const v = groups[n];
		return v === undefined ? whole : escapeRegex(v);
	});
}

function wrap<T>(context: string, f: () => T): T {
	try {
		return f();
	} catch (e) {
		throw new DreamError(`${context}: ${(e as Error).message}`);
	}
}

function formatPath(path: PropertyKey[]): string {
	return path
		.map((p, i) =>
			typeof p === "number" ? `[${p}]` : `${i === 0 ? "" : "."}${String(p)}`,
		)
		.join("");
}

/** Pattern `set` tables serialize with sorted keys, as ur's `BTreeMap` did. */
function sortSets(raw: RawConfig): RawConfig {
	for (const k of raw.ref_kinds) {
		k.patterns = k.patterns.map((p) =>
			typeof p === "string"
				? p
				: {
						regex: p.regex,
						set: Object.fromEntries(
							Object.entries(p.set).sort(([a], [b]) => compare(a, b)),
						),
					},
		);
	}
	return raw;
}
