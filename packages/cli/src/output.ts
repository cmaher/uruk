import type { Reply } from "./client.js";
import { UsageError } from "./errors.js";

export const OUTPUT_FORMATS = ["text", "json"] as const;
export type OutputFormat = (typeof OUTPUT_FORMATS)[number];

/** `--output` wins, then `OUTPUT_FORMAT` (empty means unset); default text. */
export function outputFormat(
	flag: string | undefined,
	env: NodeJS.ProcessEnv = process.env,
): OutputFormat {
	const value = flag ?? (env.OUTPUT_FORMAT || "text");
	if (!(OUTPUT_FORMATS as readonly string[]).includes(value)) {
		throw new UsageError(
			`invalid OUTPUT_FORMAT '${value}' (expected ${OUTPUT_FORMATS.join(" or ")})`,
		);
	}
	return value as OutputFormat;
}

/**
 * A reader that closed the pipe early (`uruk ticket list | head`) is not an
 * error: exit 0 quietly instead of crashing with EPIPE.
 */
export function exitQuietlyOnEpipe(): void {
	for (const stream of [process.stdout, process.stderr]) {
		stream.on("error", (err: NodeJS.ErrnoException) => {
			if (err.code === "EPIPE") process.exit(0);
			throw err;
		});
	}
}

/** Prints the server envelope unchanged (json) or `text(data)` (text). */
export function emit<T>(
	format: OutputFormat,
	reply: Reply<T>,
	text: (data: T) => string,
): void {
	process.stdout.write(`${format === "json" ? reply.raw : text(reply.data)}\n`);
}

/** Like `emit` for results computed in the CLI: json wraps them in a `{data}` envelope. */
export function emitLocal<T>(
	format: OutputFormat,
	data: T,
	text: (data: T) => string,
): void {
	process.stdout.write(
		`${format === "json" ? JSON.stringify({ data }) : text(data)}\n`,
	);
}

/** Left-aligned columns padded to the widest cell; the last column is not padded. */
export function table(
	header: readonly string[],
	rows: readonly (readonly string[])[],
): string {
	const widths = header.map((h, i) =>
		Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)),
	);
	const line = (cells: readonly string[]) =>
		cells
			.map((c, i) => (i === cells.length - 1 ? c : c.padEnd(widths[i] ?? 0)))
			.join("  ")
			.trimEnd();
	return [line(header), ...rows.map(line)].join("\n");
}

/** `Label:    value` lines, skipping null/empty values. */
export function fields(
	entries: readonly [string, string | number | null | undefined][],
): string {
	const width = Math.max(...entries.map(([k]) => k.length)) + 2;
	return entries
		.filter(([, v]) => v !== null && v !== undefined && v !== "")
		.map(([k, v]) => `${`${k}:`.padEnd(width)}${v}`)
		.join("\n");
}

/** `text` on one line: each run of line breaks and control characters becomes one space. */
export function oneLine(text: string): string {
	return text.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ");
}
