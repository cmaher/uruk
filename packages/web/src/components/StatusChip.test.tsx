// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StatusChip } from "./StatusChip.js";

describe("StatusChip", () => {
	it("is amber for to_verify and unchanged otherwise", () => {
		render(
			<>
				<StatusChip status="to_verify" />
				<StatusChip status="open" />
			</>,
		);
		expect(screen.getByText("to_verify").className).toBe(
			"badge badge-xs badge-warning",
		);
		expect(screen.getByText("open").className).toBe("badge badge-xs");
	});
});
