import { expect, type Locator, test } from "@playwright/test";
import { startUruk, type Uruk } from "./uruk.js";

let uruk: Uruk | undefined;

test.beforeAll(async () => {
	uruk = await startUruk();
});

test.afterAll(async () => {
	await uruk?.stop();
});

/** Rendered width in CSS pixels (layout only a real browser does). */
const width = (loc: Locator) =>
	loc.evaluate((el) => el.getBoundingClientRect().width);

test("chip pickers lay out: checkboxes keep their size, project names show", async ({
	page,
}) => {
	if (!uruk) throw new Error("uruk-server did not start");
	await uruk.cli(["project", "add", "pk", "--name", "Picker Name"]);
	await page.goto(`${uruk.origin}/`);
	await expect(page).toHaveURL(/\/v\/V-\d+$/);
	const query = page.getByLabel("query", { exact: true });
	await query.fill("project:pk");
	await query.press("Enter");

	await page.getByRole("button", { name: "edit project:pk" }).click();
	const projects = page.getByRole("dialog", { name: "edit project:pk" });
	const name = projects.getByText("Picker Name", { exact: true });
	await expect(name).toBeVisible();
	expect(await width(name)).toBeGreaterThan(20);
	const box = projects.getByRole("checkbox").first();
	expect(await width(box)).toBeGreaterThan(8);
	expect(await width(box)).toBeLessThan(24);
	await projects.getByRole("button", { name: "Cancel" }).click();

	// The status picker had the same squashed checkboxes.
	const status = page.locator("[data-term^='status:']");
	await status.getByRole("button", { name: /^edit / }).click();
	const statuses = page.getByRole("dialog", { name: /^edit status:/ });
	const open = statuses.getByRole("checkbox").first();
	expect(await width(open)).toBeGreaterThan(8);
	expect(await width(open)).toBeLessThan(24);
	expect(await width(statuses.getByText("in_progress"))).toBeGreaterThan(20);
});
