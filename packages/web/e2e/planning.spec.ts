import { expect } from "@playwright/test";
import { test } from "./uruk.js";

test("roadmaps filter by project, create in it, and follow a moved feature to its new ID", async ({
	page,
	uruk,
}) => {
	const { cliJson, origin } = uruk;
	await cliJson(["project", "add", "web"]);
	await cliJson(["project", "add", "app"]);
	const add = (kind: string, title: string, ...args: string[]) =>
		cliJson([kind, "create", title, ...args]);
	await add("roadmap", "Launch", "-p", "web");
	await add("roadmap", "Someday", "--general");
	await add("feature", "Search", "--roadmap", "web-R1");
	await add("feature", "Offline", "--roadmap", "R-1", "-p", "web");
	await add("feature", "Push", "-p", "app");

	await page.goto(`${origin}/roadmaps?project=web`);
	await expect(page.getByText("Launch")).toBeVisible();
	await expect(page.getByText("In R-1 Someday")).toBeVisible();
	await expect(page.getByText("Offline")).toBeVisible();
	await expect(page.getByText("Push")).toHaveCount(0);

	await page
		.getByRole("textbox", { name: "New roadmap", exact: true })
		.fill("Polish");
	await page.keyboard.press("Enter");
	await expect(page.getByText("web-R2", { exact: true })).toBeVisible();

	await page.getByRole("link", { name: "web-F1" }).click();
	await page
		.getByRole("article")
		.getByRole("combobox", { name: "project" })
		.selectOption("app");
	await expect(page).toHaveURL(`${origin}/features/app-F2`);
	await expect(page.getByText("app-F2", { exact: true })).toBeVisible();

	await page.goto(`${origin}/features/web-F1`);
	await expect(page).toHaveURL(`${origin}/features/app-F2`);
});
