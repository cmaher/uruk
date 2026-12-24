// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StatusChip } from "./StatusChip.js";

describe("StatusChip", () => {
	it("styles to_verify amber and others neutral", () => {
		render(
			<>
				<StatusChip status="to_verify" />
				<StatusChip status="open" />
			</>,
		);
		expect(screen.getByText("to_verify").className).toContain(
			"status-to-verify",
		);
		expect(screen.getByText("open").className).not.toContain(
			"status-to-verify",
		);
	});
});
