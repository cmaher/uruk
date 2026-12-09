import { expect, type Page, test } from "@playwright/test";
import { startUruk, type Uruk } from "./uruk.js";

const TABS = 8;

let uruk: Uruk | undefined;

test.beforeAll(async () => {
	uruk = await startUruk();
});

test.afterAll(async () => {
	await uruk?.stop();
});

test(`${TABS} tabs share one live stream, handed over when the leader closes, resynced after a server restart`, async ({
	context,
}) => {
	if (!uruk) throw new Error("uruk-server did not start");
	const { cli, origin } = uruk;
	await cli(["project", "add", "lt"]);
	const created = JSON.parse(
		await cli(["--output", "json", "ticket", "create", "Live", "-p", "lt"]),
	) as { data: { id: string } };
	const id = created.data.id;

	let streams = 0;
	context.on("request", (req) => {
		if (new URL(req.url()).pathname === "/api/events") streams++;
	});

	// Over HTTP/1.1 a stream per tab would stall the 7th tab (6 per host).
	const pages: Page[] = [];
	for (let i = 0; i < TABS; i++) {
		const page = await context.newPage();
		await page.goto(`${origin}/t/${id}`);
		await expect(page.locator("[data-status]")).toHaveAttribute(
			"data-status",
			"open",
		);
		pages.push(page);
	}
	expect(streams).toBe(1);

	const title = async (text: string, open: Page[]) => {
		await cli(["ticket", "update", id, "--title", text]);
		for (const page of open) {
			await expect(page.getByRole("button", { name: "edit title" })).toHaveText(
				text,
			);
		}
	};
	await title("Live renamed", pages);

	// The leader (the first tab) closes: another tab opens the one new stream.
	await pages[0]?.close();
	const rest = pages.slice(1);
	await expect.poll(() => streams).toBe(2);
	await title("Live handed over", rest);
	expect(streams).toBe(2);

	// The server restarts: the leader reconnects (after a 1s backoff), the
	// change made before it does arrives through its resync, in every tab.
	await uruk.restart();
	await title("Live after restart", rest);
	for (const page of rest) {
		await expect(page.locator("[data-status]")).toHaveAttribute(
			"data-status",
			"open",
		);
	}
	expect(streams).toBe(3);
});
