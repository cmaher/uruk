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
