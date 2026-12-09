import { expect, test } from "@playwright/test";
import { startUruk, type Uruk } from "./uruk.js";

let uruk: Uruk | undefined;

test.beforeAll(async () => {
	uruk = await startUruk();
});

test.afterAll(async () => {
	await uruk?.stop();
});

test("the view menu opens over the page, not clipped by the tab strip", async ({
	page,
}) => {
	if (!uruk) throw new Error("uruk-server did not start");
	await page.goto(`${uruk.origin}/`);
	await expect(page).toHaveURL(/\/v\/V-\d+$/);
	const summary = page.getByLabel("view menu");
	// No disclosure triangle on the menu button.
	expect(await summary.evaluate((el) => getComputedStyle(el).display)).not.toBe(
		"list-item",
	);
	await summary.click();
	const rename = page.getByRole("button", { name: "Rename…" });
	await expect(rename).toBeVisible();
	// Hit test where it is drawn, before any scrolling: a clipped item is not
	// what the page shows there (Playwright's click would scroll it into view).
	const hit = await rename.evaluate((el) => {
		const b = el.getBoundingClientRect();
		const top = document.elementFromPoint(
			b.x + b.width / 2,
			b.y + b.height / 2,
		);
		return el === top || el.contains(top);
	});
	expect(hit).toBe(true);
	const tabs = page.getByRole("tablist");
	expect(
		await tabs.evaluate((el) => el.scrollHeight - el.clientHeight),
	).toBeLessThanOrEqual(0);
	await rename.click();
	await expect(page.getByRole("dialog", { name: /^Rename / })).toBeVisible();
});

test("a long meta value wraps instead of widening the ticket page", async ({
	page,
}) => {
	if (!uruk) throw new Error("uruk-server did not start");
	await uruk.cli(["project", "add", "lm"]);
	const out = await uruk.cli([
		"--output",
		"json",
		"ticket",
		"create",
		"Long meta",
		"-p",
		"lm",
	]);
	const { id } = (JSON.parse(out) as { data: { id: string } }).data;
	await uruk.cli([
		"ticket",
		"set-meta",
		id,
		"url",
		`https://x.test/${"a".repeat(400)}`,
	]);
	await page.setViewportSize({ width: 900, height: 700 });
	await page.goto(`${uruk.origin}/t/${id}`);
	await expect(
		page.getByRole("button", { name: "edit meta url" }),
	).toBeVisible();
	const overflow = await page.evaluate(
		() =>
			document.documentElement.scrollWidth -
			document.documentElement.clientWidth,
	);
	expect(overflow).toBe(0);
});
