import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastStore } from "./toast.js";

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

describe("ToastStore", () => {
	it("shows the same text once within 5s, then again after", () => {
		const store = new ToastStore();
		store.error("error[unreachable]: down");
		store.error("error[unreachable]: down");
		store.error("error[not_found]: x");
		expect(store.snapshot().map((t) => t.text)).toEqual([
			"error[unreachable]: down",
			"error[not_found]: x",
		]);
		vi.advanceTimersByTime(5_000);
		store.error("error[unreachable]: down");
		expect(store.snapshot()).toHaveLength(3);
	});

	it("dismisses toasts after a while", () => {
		const store = new ToastStore();
		store.error("a");
		vi.advanceTimersByTime(8_000);
		expect(store.snapshot()).toEqual([]);
	});
});
