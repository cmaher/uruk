import { expect } from "@playwright/test";
import { test } from "./uruk.js";

test("archiving a project drops its tickets from the open view live", async ({
	page,
	uruk,
}) => {
	const { cliJson, origin } = uruk;
	await cliJson(["project", "add", "keep"]);
	await cliJson(["project", "add", "old"]);
	await cliJson(["ticket", "create", "Kept ticket", "-p", "keep"]);
	await cliJson(["ticket", "create", "Archived ticket", "-p", "old"]);

	await page.goto(`${origin}/`);
	await expect(page).toHaveURL(/\/v\/V-\d+$/);
	const table = page.getByRole("table");
	await expect(table.getByText("Archived ticket")).toBeVisible();
	await expect(page.locator("[data-status]")).toHaveAttribute(
		"data-status",
		"open",
	);

	// Archived from the CLI: the open tab learns it from the live stream.
	await cliJson(["project", "archive", "old"]);
	await expect(table.getByText("Archived ticket")).toHaveCount(0);
	await expect(table.getByText("Kept ticket")).toBeVisible();
});

test("expanding an epic of an archived project shows its child", async ({
	page,
	uruk,
}) => {
	const { cliJson, origin } = uruk;
	await cliJson(["project", "add", "old"]);
	await cliJson(["ticket", "create", "Old epic", "-p", "old"]);
	await cliJson(["ticket", "create", "Old child", "--parent", "old-1"]);
	await cliJson(["project", "archive", "old"]);
	const view = await cliJson<{ id: string }>([
		"view",
		"create",
		"--name",
		"Old",
		"--query",
		"project:old is:top",
	]);

	await page.goto(`${origin}/v/${view.id}`);
	const table = page.getByRole("table");
	await expect(table.getByText("Old epic")).toBeVisible();
	await expect(table.getByText("Old child")).toHaveCount(0);
	await table.getByRole("button", { name: "expand old-1" }).click();
	await expect(table.getByText("Old child")).toBeVisible();
});
