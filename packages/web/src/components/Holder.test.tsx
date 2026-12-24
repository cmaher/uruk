// @vitest-environment happy-dom

import { cleanup, render } from "@testing-library/react";
import type { TicketClaim } from "@uruk/contract";
import { afterEach, describe, expect, it } from "vitest";
import { Holder } from "./Holder.js";

afterEach(cleanup);

const NOW = Date.parse("2026-12-01T00:10:00.000Z");
const at = (min: number) => new Date(NOW - min * 60000).toISOString();

function claim(extra: Partial<TicketClaim> = {}): TicketClaim {
	return {
		session: 3,
		name: "claude@box#3",
		harness: "claude",
		host: "box",
		last_seen_at: at(1),
		stale: false,
		worker: null,
		...extra,
	};
}

describe("Holder", () => {
	it("shows the session without a worker", () => {
		const { container } = render(<Holder claim={claim()} now={NOW} />);
		expect(container.textContent).toBe("claude@box#3 (last seen 1m ago)");
		expect(container.querySelector(".text-warning")).toBeNull();
	});

	it("shows an active worker", () => {
		const worker = {
			name: "w3",
			agent_type: "Explore",
			last_seen_at: at(2),
			quiet: false,
		};
		const { container } = render(
			<Holder claim={claim({ worker })} now={NOW} />,
		);
		expect(container.textContent).toBe(
			"claude@box#3 (last seen 1m ago) · worker w3 (Explore, active 2m ago)",
		);
		expect(container.querySelector(".text-warning")).toBeNull();
	});

	it("marks a quiet worker and a stale session in the warning colour", () => {
		const worker = {
			name: "w3",
			agent_type: null,
			last_seen_at: at(20),
			quiet: true,
		};
		const { container } = render(
			<Holder claim={claim({ worker, stale: true })} now={NOW} />,
		);
		expect(container.querySelectorAll(".text-warning")).toHaveLength(2);
		expect(container.textContent).toContain("(last seen 1m ago, stale)");
		expect(container.textContent).toContain(
			"worker w3 (active 20m ago, quiet)",
		);
	});

	it("never shows a negative time", () => {
		const { container } = render(
			<Holder claim={claim({ last_seen_at: at(-5) })} now={NOW} />,
		);
		expect(container.textContent).toContain("last seen 0m ago");
	});
});
