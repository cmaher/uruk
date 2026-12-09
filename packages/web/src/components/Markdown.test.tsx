// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Markdown } from "./Markdown.js";

afterEach(cleanup);

describe("Markdown", () => {
	it("renders markdown", () => {
		const { container } = render(
			<Markdown text={"# Hi\n\n**bold** [ok](https://example.com)"} />,
		);
		expect(container.querySelector("h1")?.textContent).toBe("Hi");
		expect(container.querySelector("strong")?.textContent).toBe("bold");
		expect(container.querySelector("a")?.getAttribute("href")).toBe(
			"https://example.com",
		);
	});

	it("drops raw HTML and neutralises javascript: links", () => {
		const { container } = render(
			<Markdown
				text={
					'<script>alert(1)</script>\n\n<img src="x" onerror="alert(2)">\n\n[click](javascript:alert(3)) <a href="javascript:alert(4)">raw</a>'
				}
			/>,
		);
		expect(container.querySelector("script")).toBeNull();
		expect(container.querySelector("img")).toBeNull();
		expect(container.innerHTML).not.toContain("onerror");
		const hrefs = [...container.querySelectorAll("a")].map((a) =>
			a.getAttribute("href"),
		);
		expect(hrefs.length).toBe(1);
		for (const href of hrefs) expect(href ?? "").not.toMatch(/javascript:/i);
	});
	it("links external images instead of loading them (the CSP blocks them)", () => {
		const { container } = render(
			<Markdown
				text={
					"![chart](https://evil.example/x.png) ![logo](/assets/logo.png) ![](//cdn.example/y.png)"
				}
			/>,
		);
		const imgs = [...container.querySelectorAll("img")].map((i) =>
			i.getAttribute("src"),
		);
		expect(imgs).toEqual(["/assets/logo.png"]);
		const links = [...container.querySelectorAll("a")].map((a) => [
			a.getAttribute("href"),
			a.textContent,
		]);
		expect(links).toEqual([
			["https://evil.example/x.png", "chart"],
			["//cdn.example/y.png", "//cdn.example/y.png"],
		]);
	});
});
