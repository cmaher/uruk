/**
 * Source commits for durable-doc reviews: `reviewed --at <repo>=<sha>` records them, and
 * `review` lists what changed in each repo since (`changes_since`). Git runs in each repo's
 * configured clone (`[[repos]]` in DREAM.md) and never fetches.
 */
import { statSync } from "node:fs";
import { type Config, expand, type Repo } from "./config.js";
import { DreamError } from "./errors.js";
import { compare, git, gitChecked, lines } from "./files.js";
import { latestAt, type ReviewRecord } from "./state.js";

/**
 * What changed in one repo since a doc's last recorded review commit. On failure `commits` and
 * `paths` are `null` and `error` says why; they are never empty in place of an error.
 */
export interface RepoChanges {
	/** The commit recorded with the review. */
	since: string;
	/** The date of the review that recorded it. */
	reviewed_on: string;
	branch: string | null;
	/** The doc's `sources` paths for this repo; empty means the whole repo. */
	sources: string[];
	commits: number | null;
	paths: string[] | null;
	error?: string;
}

/** Parse a `--at` value, `<repo>=<sha>`. */
export function parseAt(s: string): [repo: string, sha: string] {
	const i = s.indexOf("=");
	const [repo, sha] = i < 0 ? ["", ""] : [s.slice(0, i), s.slice(i + 1)];
	if (repo === "" || sha === "") {
		throw new DreamError(`expected <repo>=<sha>, got ${JSON.stringify(s)}`);
	}
	return [repo, sha];
}

/**
 * Resolve each `--at` pair to a full commit in its repo's clone. Unknown repos, repeated repos,
 * and shas that aren't commits there are errors.
 */
export function resolveAt(
	brain: string,
	cfg: Config,
	at: [string, string][],
): Record<string, string> {
	const out = new Map<string, string>();
	for (const [name, sha] of at) {
		const repo = cfg.repo(name);
		if (!repo) {
			const known = JSON.stringify(cfg.raw.repos.map((r) => r.name));
			throw new DreamError(
				`--at ${name}: not a repo in DREAM.md (repos: ${known})`,
			);
		}
		const dir = repoDir(brain, repo);
		let full: string;
		try {
			full = gitChecked(dir, [
				"rev-parse",
				"--verify",
				"--end-of-options",
				`${sha}^{commit}`,
			]).trim();
		} catch (e) {
			throw new DreamError(`--at ${name}=${sha}: ${(e as Error).message}`);
		}
		if (out.has(name))
			throw new DreamError(`--at ${name}: given more than once`);
		out.set(name, full);
	}
	return Object.fromEntries([...out].sort(([a], [b]) => compare(a, b)));
}

/** Changes since `rec`'s latest recorded commit per repo, narrowed by the doc's `sources`. */
export function changesSince(
	brain: string,
	cfg: Config,
	rec: ReviewRecord,
	sources: [string, string][],
): Record<string, RepoChanges> {
	const out: Record<string, RepoChanges> = {};
	const latest = [...latestAt(rec)].sort(([a], [b]) => compare(a, b));
	for (const [name, [sha, date]] of latest) {
		const paths = sources.filter(([r]) => r === name).map(([, p]) => p);
		const repo = cfg.repo(name);
		const changes: RepoChanges = {
			since: sha,
			reviewed_on: date,
			branch: repo?.branch ?? null,
			sources: paths,
			commits: null,
			paths: null,
		};
		try {
			if (!repo)
				throw new DreamError(`${name} is no longer a repo in DREAM.md`);
			const [n, changed] = diff(brain, repo, sha, paths);
			changes.commits = n;
			changes.paths = changed;
		} catch (e) {
			// Reported per repo: one bad repo must not hide the others' changes.
			if (!(e instanceof DreamError)) throw e;
			changes.error = e.message;
		}
		out[name] = changes;
	}
	return out;
}

function repoDir(brain: string, repo: Repo): string {
	const dir = expand(brain, repo.path);
	if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
		throw new DreamError(`repo ${repo.name}: ${dir} is not a directory`);
	}
	return dir;
}

/** Commit count and changed paths in `<sha>..<branch>`, limited to `sources` when given. */
function diff(
	brain: string,
	repo: Repo,
	sha: string,
	sources: string[],
): [number, string[]] {
	const dir = repoDir(brain, repo);
	const range = `${sha}..${repo.branch}`;
	const run = (head: string[]) =>
		gitChecked(dir, [...head, "--end-of-options", range, "--", ...sources]);
	const count = run(["rev-list", "--count"]);
	if (!/^\d+$/.test(count.trim())) {
		throw new DreamError(
			`git rev-list --count printed ${JSON.stringify(count)}`,
		);
	}
	const commits = Number(count.trim());
	const missing = missingSource(dir, sha, repo.branch, sources);
	if (missing !== undefined) {
		throw new DreamError(
			`repo ${repo.name}: source ${JSON.stringify(missing)} exists at neither ${sha} nor ${repo.branch}`,
		);
	}
	const log = run(["log", "--format=", "--name-only"]);
	const paths = new Set(lines(log).filter((l) => l !== ""));
	return [commits, [...paths].sort(compare)];
}

/**
 * The first of `sources` present at neither revision: a typo or a stale path would otherwise
 * report `commits: 0` as if nothing it describes had changed.
 */
function missingSource(
	dir: string,
	since: string,
	branch: string,
	sources: string[],
): string | undefined {
	return sources.find((src) => {
		const path = src.replace(/^(\.\/)+/, "").replace(/\/+$/, "");
		return (
			path !== "" &&
			[since, branch].every(
				(rev) => git(dir, ["cat-file", "-e", `${rev}:${path}`]) === null,
			)
		);
	});
}
