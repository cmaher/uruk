import type { Reply } from "./client.js";

export const OUTPUT_FORMATS = ["text", "json"] as const;
export type OutputFormat = (typeof OUTPUT_FORMATS)[number];

/** `--output` wins, then `OUTPUT_FORMAT`; anything but `json` is text. */
export function outputFormat(
	flag: string | undefined,
	env: NodeJS.ProcessEnv = process.env,
): OutputFormat {
	return (flag ?? env.OUTPUT_FORMAT) === "json" ? "json" : "text";
}

/** Prints the server envelope unchanged (json) or `text(data)` (text). */
export function emit<T>(
	format: OutputFormat,
	reply: Reply<T>,
	text: (data: T) => string,
): void {
	process.stdout.write(`${format === "json" ? reply.raw : text(reply.data)}\n`);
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
