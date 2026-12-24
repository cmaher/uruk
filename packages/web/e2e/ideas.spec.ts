import { expect } from "@playwright/test";
import { test } from "./uruk.js";

test("ideas: jot one down, see another client's, promote, and follow the links both ways", async ({
	page,
	uruk,
}) => {
	const { cliJson, origin } = uruk;
	await cliJson(["project", "add", "web"]);
	for (let i = 0; i < 25; i++) {
		await cliJson(["roadmap", "create", `Roadmap ${i}`, "--general"]);
	}
	await page.goto(origin);
	await page.getByRole("link", { name: "Ideas" }).click();
	await expect(page.locator("[data-status]")).toHaveAttribute(
		"data-status",
		"open",
	);
	const main = page.getByRole("main");
	await main
		.getByRole("combobox", { name: "filter by project" })
		.selectOption("web");
	const field = main.getByRole("textbox", { name: "New idea in web" });
	await field.fill("Wind board");
	await field.press("Enter");
	await expect(main.getByRole("link", { name: "web-I1" })).toBeVisible();
	await expect(field).toHaveValue("");

	// Added from the CLI: the open page learns it from the live stream, on top.
	await cliJson(["idea", "add", "Glow paint", "-p", "web"]);
	const ideas = main.getByRole("list", { name: "open ideas" });
	await expect(ideas.getByRole("listitem").first()).toContainText("Glow paint");

	const promote = async (title: string, to: string) => {
		const card = ideas.getByRole("listitem").filter({ hasText: title });
		await card.getByRole("button", { name: "Promote…" }).click();
		const dialog = page.getByRole("dialog");
		await dialog.getByRole("combobox", { name: "promote to" }).selectOption(to);
		await dialog.getByRole("button", { name: "Promote", exact: true }).click();
		await expect(dialog).toHaveCount(0);
	};
	await promote("Wind board", "feature");
	await promote("Glow paint", "roadmap");
	await main.getByRole("button", { name: "promoted" }).click();

	await main.getByRole("link", { name: "web-R1" }).click();
	await expect(page).toHaveURL(`${origin}/roadmaps#web-R1`);
	await expect(main.getByRole("link", { name: "web-I2" })).toBeInViewport();
	await page.goBack();
	await main.getByRole("link", { name: "web-F1" }).click();
	await expect(page).toHaveURL(`${origin}/features/web-F1`);
	await main.getByRole("link", { name: "web-I1" }).click();
	await expect(page).toHaveURL(`${origin}/ideas/web-I1`);
});

test("ideas: only notes taller than the box are shortened, and long words wrap", async ({
	page,
	uruk,
}) => {
	const { cliJson, origin } = uruk;
	const word = "x".repeat(400);
	const add = (title: string, body: string) =>
		cliJson(["idea", "add", title, "--general", "--body", body]);
	// Many source lines, or many characters, but little height.
	await add("Soft breaks", "a\nb\nc\nd\ne\nf\ng");
	await add("Link", `[docs](https://example.com/${word})`);
	await add("Tall", Array.from({ length: 9 }, (_, i) => `- ${i}`).join("\n"));
	await add(`Word ${word}`, `${word}\n\n| a | b |\n|---|---|\n| ${word} | c |`);

	await page.setViewportSize({ width: 1000, height: 800 });
	await page.goto(`${origin}/ideas`);
	const card = (title: string) =>
		page
			.getByRole("list", { name: "open ideas" })
			.getByRole("listitem")
			.filter({
				has: page.getByRole("button", { name: `edit ${title} title` }),
			});
	const more = (id: string) =>
		card(id).getByRole("button", { name: "Show more" });
	await expect(more("I-3")).toBeVisible();
	await expect(more("I-1")).toHaveCount(0);
	await expect(more("I-2")).toHaveCount(0);

	await more("I-3").click();
	await expect(card("I-3").getByText("8", { exact: true })).toBeInViewport();
	await card("I-3").getByRole("button", { name: "Show less" }).click();
	await expect(more("I-3")).toBeVisible();

	for (const path of ["/ideas", "/ideas/I-4"]) {
		await page.goto(origin + path);
		const title = page.getByRole("button", { name: "edit I-4 title" });
		const titleBox = await title.boundingBox();
		const project = await page
			.getByRole("combobox", { name: "I-4 project" })
			.boundingBox();
		if (!titleBox || !project) throw new Error("not laid out");
		// The text itself, which could spill out of its box.
		expect(await title.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
		expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(project.x);
		const notes = page.getByRole("table");
		const table = await notes.boundingBox();
		expect((table?.x ?? 0) + (table?.width ?? 0)).toBeLessThan(1000);
		expect(
			await page.evaluate(
				() => document.documentElement.scrollWidth - window.innerWidth,
			),
		).toBeLessThanOrEqual(0);
	}
});
