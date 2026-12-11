import { expect } from "@playwright/test";
import { test } from "./uruk.js";

test("streams: a claim shows up live as a graph; a node opens its ticket", async ({
	page,
	request,
	uruk,
}) => {
	const { cliJson, origin } = uruk;
	await cliJson(["project", "add", "st"]);
	const epic = (
		await cliJson<{ id: string }>([
			"ticket",
			"create",
			"Stream epic",
			"-p",
			"st",
		])
	).id;
	const child = (
		await cliJson<{ id: string }>([
			"ticket",
			"create",
			"Claimed <b>child</b>",
			"--parent",
			epic,
		])
	).id;

	await page.goto(`${origin}/streams`);
	await expect(page.getByText("No work in flight")).toBeVisible();
	await expect(page.locator("[data-status]")).toHaveAttribute(
		"data-status",
		"open",
	);

	// An agent session claims the child: the page updates without a reload.
	const registered = await request.post(`${origin}/api/agents/sessions`, {
		data: {
			harness: "claude",
			harness_session_id: "e2e",
			host: "e2e-host",
			pid: 4242,
			cwd: "/tmp",
		},
	});
	expect(registered.ok()).toBe(true);
	const session = (await registered.json()).data as { id: number };
	const claimed = await request.post(`${origin}/api/tickets/${child}/claim`, {
		data: { session_id: session.id },
	});
	expect(claimed.ok()).toBe(true);

	const card = page.getByRole("article", { name: `stream ${epic}` });
	await expect(card.getByText("Stream epic")).toBeVisible();
	const graph = card.getByRole("img", { name: `graph of ${epic}` });
	await expect(graph.locator("svg")).toBeVisible();
	// The title's markup is text in the label, never elements.
	await expect(graph.locator("svg b")).toHaveCount(0);

	await page.evaluate(() => {
		(window as { streamsMarker?: boolean }).streamsMarker = true;
	});
	await graph.locator("svg a").filter({ hasText: child }).click();
	await expect(page).toHaveURL(new RegExp(`/t/${child}$`));
	await expect(page.getByRole("button", { name: "edit title" })).toHaveText(
		"Claimed <b>child</b>",
	);
	// Navigated inside the SPA, not by a full page load.
	expect(
		await page.evaluate(
			() => (window as { streamsMarker?: boolean }).streamsMarker,
		),
	).toBe(true);

	// Enter on a keyboard-focused node opens it too (not the global "open row").
	await page.goBack();
	const node = graph.locator("svg a").filter({ hasText: child });
	await node.focus();
	await page.keyboard.press("Enter");
	await expect(page).toHaveURL(new RegExp(`/t/${child}$`));
});
