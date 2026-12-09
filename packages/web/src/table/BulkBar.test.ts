import { describe, expect, it } from "vitest";
import { BULK_CONCURRENCY, settleLimited } from "./BulkBar.js";

describe("settleLimited", () => {
	it("runs 1400 calls never more than the cap at once, all settling in order", async () => {
		const ids = Array.from({ length: 1400 }, (_, i) => `ur-${i}`);
		let inFlight = 0;
		let peak = 0;
		const results = await settleLimited(ids, async (id) => {
			inFlight++;
			peak = Math.max(peak, inFlight);
			await new Promise((r) => setTimeout(r, 0));
			inFlight--;
			if (id === "ur-7") throw new Error("nope");
			return id;
		});
		expect(peak).toBe(BULK_CONCURRENCY);
		expect(results).toHaveLength(1400);
		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1399);
		expect(results[7]).toEqual({
			status: "rejected",
			reason: new Error("nope"),
		});
		expect(results[1399]).toEqual({ status: "fulfilled", value: "ur-1399" });
	});
});
