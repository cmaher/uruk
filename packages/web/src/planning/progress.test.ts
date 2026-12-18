import { describe, expect, it } from "vitest";
import { progress } from "./progress.js";

describe("progress", () => {
	it("is closed over every status", () => {
		expect(progress({ open: 2, in_progress: 1, closed: 1 })).toEqual({
			closed: 1,
			total: 4,
			percent: 25,
		});
	});

	it("treats missing statuses as zero and never divides by zero", () => {
		expect(progress({})).toEqual({ closed: 0, total: 0, percent: 0 });
		expect(progress({ closed: 3 })).toEqual({
			closed: 3,
			total: 3,
			percent: 100,
		});
	});

	it("rounds down so 100% means everything is closed", () => {
		expect(progress({ open: 1, closed: 199 }).percent).toBe(99);
	});
});
