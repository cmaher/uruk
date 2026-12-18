import { realpathSync } from "node:fs";
import { isAbsolute, normalize, resolve, sep } from "node:path";
import { UrukError } from "./errors.js";

/** An absolute path, normalised (no trailing separator, no `.`/`..` segments). */
export function absolutePath(value: string, what: string): string {
	if (!isAbsolute(value)) {
		throw new UrukError(
			"invalid_argument",
			`${what} must be absolute: ${value}`,
		);
	}
	return resolve(value);
}

/**
 * An absolute path with symlinks resolved when it exists (so `/tmp/x` and
 * `/private/tmp/x` compare equal), else normalised as given.
 */
export function canonicalPath(value: string, what: string): string {
	const path = absolutePath(value, what);
	try {
		return realpathSync(path);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return path;
		throw err;
	}
}

/** A normalised path relative to some root that does not escape it. */
export function relativePath(value: string, what: string): string {
	const path = normalize(value);
	if (isAbsolute(path) || path === ".." || path.startsWith(`..${sep}`)) {
		throw new UrukError(
			"invalid_argument",
			`${what} must be relative and inside the project root: ${value}`,
		);
	}
	return path.endsWith(sep) && path.length > 1 ? path.slice(0, -1) : path;
}

/** True when `path` is `root` or lies under it, compared by whole path segments. */
export function isWithin(path: string, root: string): boolean {
	if (path === root) return true;
	return path.startsWith(root.endsWith(sep) ? root : root + sep);
}

/** RFC 3339 UTC timestamp for now. */
export function now(): string {
	return new Date().toISOString();
}
