import { fileURLToPath } from "node:url";
import type { ImportUrResponse, TicketDetail } from "@uruk/contract";
import { expect, test } from "vitest";
import { useE2e } from "./harness.js";

const e2e = useE2e();
const FIXTURE = fileURLToPath(
	new URL("../../../core/test/fixtures/ur-export.jsonl", import.meta.url),
);

test("import ur, then old ur IDs resolve with ticket show", async () => {
	const { json, run } = e2e();
	const counts = await json<ImportUrResponse>(["import", "ur", FIXTURE]);
	expect(counts.imported).toMatchObject({ projects: 2, tickets: 10 });

	const shown = await json<TicketDetail>(["ticket", "show", "ur-k3x9a"]);
	expect(shown).toMatchObject({ id: "ur-3", title: "Import pipeline" });
	expect((await json<TicketDetail>(["ticket", "show", "gs-01"])).id).toBe(
		"gs-2",
	);

	const again = await run(["import", "ur", FIXTURE]);
	expect(again.code).toBe(1);
	expect(again.stderr).toMatch(/^error\[conflict\]: /);
});

test("import ur prints a count table; a missing file is a usage error", async () => {
	const { run } = e2e();
	const text = await run(["import", "ur", FIXTURE]);
	expect(text.code).toBe(0);
	expect(text.stdout).toMatch(/^OUTCOME +KIND +COUNT$/m);
	expect(text.stdout).toMatch(/^imported +tickets +10$/m);
	expect(text.stdout).toMatch(/^skipped +ticket_comments +1$/m);

	const missing = await run(["import", "ur", "nope.jsonl"]);
	expect(missing.code).toBe(2);
	expect(missing.stderr).toMatch(/cannot read .*nope\.jsonl: ENOENT/);
});
