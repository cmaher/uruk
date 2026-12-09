import { expect, type Page, test } from "@playwright/test";
import { startUruk, type Uruk } from "./uruk.js";

interface View {
	id: string;
	name: string;
	query: string;
}

let uruk: Uruk | undefined;

test.beforeAll(async () => {
	uruk = await startUruk();
});

test.afterAll(async () => {
	await uruk?.stop();
});

const server = (): Uruk => {
	if (!uruk) throw new Error("uruk-server did not start");
	return uruk;
};

async function cliJson<T>(args: string[]): Promise<T> {
	const out = await server().cli(["--output", "json", ...args]);
	return (JSON.parse(out) as { data: T }).data;
}

/** The live-updates stream is connected (the header dot). */
async function expectLive(page: Page): Promise<void> {
	await expect(page.locator("[data-status]")).toHaveAttribute(
		"data-status",
		"open",
	);
}

test("smoke: login, create, query, save view, edit, rank, live update", async ({
	page,
}) => {
	const { cli, origin } = server();
	await cliJson(["project", "add", "sm"]);
	const parent = (
		await cliJson<{ id: string }>([
			"ticket",
			"create",
			"Parent epic",
			"-p",
			"sm",
		])
	).id;
	const first = (
		await cliJson<{ id: string }>([
			"ticket",
			"create",
			"First child",
			"--parent",
			parent,
		])
	).id;
	const second = (
		await cliJson<{ id: string }>([
			"ticket",
			"create",
			"Second child",
			"--parent",
			parent,
		])
	).id;

	// Log in with the link `uruk web` prints; the app lands on the first view.
	const link = (await cliJson<{ local: string }>(["web"])).local;
	await page.goto(link);
	await expect(page).toHaveURL(/\/v\/V-\d+$/);
	await expect(page.getByRole("tab", { name: /Open/ })).toBeVisible();
	await expectLive(page);

	// Create a ticket in the dialog; it opens the new ticket's page.
	await page.getByRole("button", { name: "Create", exact: true }).click();
	const dialog = page.getByRole("dialog");
	await dialog.getByLabel("title").fill("Smoke widget");
	await dialog.getByLabel("project").selectOption("sm");
	await dialog.getByRole("button", { name: "Create", exact: true }).click();
	await expect(page).toHaveURL(/\/t\/sm-\d+$/);
	const created = page.url().split("/t/")[1] as string;
	await expect(page.getByRole("button", { name: "edit title" })).toHaveText(
		"Smoke widget",
	);

	// Filter the first view with the query bar.
	await page.goto(`${origin}/`);
	const rows = page.locator("tbody tr");
	await expect(page.getByLabel(`select ${parent}`)).toBeVisible();
	await page.getByLabel("query", { exact: true }).fill("widget");
	await page.getByLabel("query", { exact: true }).press("Enter");
	await expect(rows).toHaveCount(1);
	await expect(page.getByLabel(`select ${created}`)).toBeVisible();

	// Save as a new view: it becomes its own tab with the query.
	await page.getByRole("button", { name: "Save as…" }).click();
	await page.getByLabel("view name").fill("Widgets");
	await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
	await expect(page.getByRole("tab", { name: /Widgets/ })).toBeVisible();
	const widgets = async () =>
		(await cliJson<View[]>(["view", "list"])).find((v) => v.name === "Widgets");
	await expect
		.poll(async () => (await widgets())?.query)
		.toBe("status:open,in_progress widget");
	const saved = (await widgets()) as View;
	await expect(page).toHaveURL(new RegExp(`/v/${saved.id}$`));

	// Edit a field on the detail page (not the table's inline "priority of …").
	await rows.filter({ hasText: "Smoke widget" }).getByText(created).click();
	await expect(page).toHaveURL(new RegExp(`/t/${created}$`));
	await expect(page.getByRole("button", { name: "edit title" })).toBeVisible();
	await page.getByLabel("priority", { exact: true }).selectOption("0");
	await expect
		.poll(
			async () =>
				(await cliJson<{ priority: number }>(["ticket", "show", created]))
					.priority,
		)
		.toBe(0);

	// Drag the second child above the first on the parent's page.
	await page.goto(`${origin}/t/${parent}`);
	const children = page.getByRole("list", { name: "children" });
	const firstRow = children.locator(`li[data-id="${first}"]`);
	const secondRow = children.locator(`li[data-id="${second}"]`);
	await expect(firstRow).toBeVisible();
	await secondRow.dragTo(firstRow);
	await expect(children.locator("li")).toHaveText([
		new RegExp(second),
		new RegExp(first),
	]);
	await expect
		.poll(async () =>
			(
				await cliJson<{ id: string }[]>(["ticket", "list", "--parent", parent])
			).map((t) => t.id),
		)
		.toEqual([second, first]);

	// A CLI change shows up live, without reloading the page.
	await page.goto(`${origin}/t/${created}`);
	await expectLive(page);
	await page.evaluate(() => {
		(window as { smokeMarker?: boolean }).smokeMarker = true;
	});
	await cli(["ticket", "update", created, "--title", "Smoke widget renamed"]);
	await expect(page.getByRole("button", { name: "edit title" })).toHaveText(
		"Smoke widget renamed",
	);
	expect(
		await page.evaluate(
			() => (window as { smokeMarker?: boolean }).smokeMarker,
		),
	).toBe(true);
});
