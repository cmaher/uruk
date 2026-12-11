import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type {
	Activity,
	MoveTicketResponse,
	TicketDetail,
	TicketListItem,
} from "@uruk/contract";
import { expect, test } from "vitest";
import { useE2e } from "./harness.js";

const e2e = useE2e();

async function setup() {
	const env = e2e();
	mkdirSync(join(env.dir, "gs", "app"), { recursive: true });
	await env.json(["project", "add", "gs", "--root", "gs"]);
	await env.json(["project", "add", "ot"]);
	await env.json(["repo", "add", "app", "-p", "gs"]);
	const create = async (args: string[], cwd = join(env.dir, "gs")) =>
		(await env.json<TicketDetail>(["ticket", "create", ...args], { cwd })).id;
	return { ...env, create };
}

test("epic with children: tree, block, ready, close with and without --force", async () => {
	const { json, run, create } = await setup();
	const epic = await create(["Epic", "--type", "epic", "--priority", "1"]);
	const a = await create(["A", "--parent", epic]);
	const b = await create(["B", "--parent", epic, "--priority", "0"]);
	const c = await create(["C", "--parent", epic]);

	const tree = await json<TicketListItem[]>(["ticket", "list", "--tree", epic]);
	expect(tree.map((t) => [t.id, t.depth])).toEqual([
		[epic, 0],
		[a, 1],
		[b, 1],
		[c, 1],
	]);
	expect(tree[0]?.type).toBe("task");
	const treeText = await run(["ticket", "list", "-t", epic]);
	expect(treeText.stdout).toMatch(new RegExp(`^${a} .* {2}A$`, "m"));
	expect(treeText.stdout).toContain("4 ticket(s)");

	await json(["ticket", "add-block", a, b]);
	const shown = await json<TicketDetail>(["ticket", "show", a]);
	expect(shown.blocked).toBe(true);
	expect(shown.edges).toEqual([
		{ kind: "blocks", direction: "incoming", other: b },
	]);
	expect((await run(["ticket", "show", a])).stdout).toContain(
		`Blocked by:\n  ${b}`,
	);

	const ready = await json<TicketListItem[]>(["ticket", "ready", epic]);
	expect(ready.map((t) => t.id)).toEqual([b, c]);

	const refused = await run(["ticket", "close", epic]);
	expect(refused.code).toBe(1);
	expect(refused.stderr).toMatch(/^error\[conflict\]: /);

	const closed = await json<TicketDetail>(["ticket", "close", epic, "--force"]);
	expect(closed.status).toBe("closed");
	expect((await json<TicketDetail>(["ticket", "open", epic])).status).toBe(
		"open",
	);

	await json(["ticket", "remove-block", a, b]);
	for (const id of [a, b, c]) await json(["ticket", "close", id]);
	expect((await run(["ticket", "close", epic])).stdout).toBe(
		`Updated ${epic}\n`,
	);
});

test("create defaults project and repo from the cwd", async () => {
	const { dir, json, run, create } = await setup();
	const id = await create(["In app"], join(dir, "gs", "app"));
	expect(id).toMatch(/^gs-\d+$/);
	expect(await json<TicketDetail>(["ticket", "show", id])).toMatchObject({
		project: "gs",
		repo: "app",
	});

	const text = await run(["ticket", "create", "Text"], {
		cwd: join(dir, "gs"),
	});
	expect(text.stdout).toMatch(/^Created gs-\d+\n$/);

	const lost = await run(["ticket", "create", "Nowhere"]);
	expect(lost.code).toBe(2);
	expect(lost.stderr).toContain(`no project for ${dir}`);
});

test("move to another project; the old ID still resolves", async () => {
	const { json, create } = await setup();
	const parent = await create(["Parent"]);
	const child = await create(["Child", "--parent", parent]);
	const res = await json<MoveTicketResponse>(["ticket", "move", parent, "ot"]);
	expect(res.moved.map((m) => m.from)).toEqual([parent, child]);
	expect(res.moved.every((m) => m.to.startsWith("ot-"))).toBe(true);

	const viaOld = await json<TicketDetail>(["ticket", "show", child]);
	expect(viaOld.id).toBe(res.moved[1]?.to);
	expect(viaOld.project).toBe("ot");

	const solo = await create(["Solo parent"]);
	const kid = await create(["Kid", "--parent", solo]);
	const only = await json<MoveTicketResponse>([
		"ticket",
		"move",
		solo,
		"ot",
		"--no-children",
	]);
	expect(only.moved).toHaveLength(1);
	expect((await json<TicketDetail>(["ticket", "show", kid])).project).toBe(
		"gs",
	);
});

test("update, list filters, rank, meta, activities and links", async () => {
	const { dir, json, run, create } = await setup();
	const cwd = join(dir, "gs");
	const x = await create(["X"]);
	const y = await create(["Y"]);

	const updated = await json<TicketDetail>([
		"ticket",
		"update",
		x,
		"--title",
		"X2",
		"--status",
		"in_progress",
		"--branch",
		"feat/x",
		"--type",
		"d",
	]);
	expect(updated).toMatchObject({
		title: "X2",
		status: "in_progress",
		branch: "feat/x",
		type: "design",
	});
	expect(
		(await json<TicketDetail>(["ticket", "update", x, "--no-branch"])).branch,
	).toBeNull();
	expect(
		(await json<TicketDetail>(["ticket", "update", x, "--status", "in_review"]))
			.status,
	).toBe("in_review");
	expect((await json<TicketDetail>(["ticket", "show", x])).status).toBe(
		"in_review",
	);
	await json(["ticket", "update", x, "--status", "in_progress"]);

	const open = await json<TicketListItem[]>(["ticket", "list"], { cwd });
	expect(open.map((t) => t.id)).toEqual([y]);
	const both = await json<TicketListItem[]>(
		["ticket", "list", "--status", "open,in_progress"],
		{ cwd },
	);
	expect(both.map((t) => t.id)).toEqual([x, y]);
	expect(
		(await json<TicketListItem[]>(["ticket", "list", "--all"])).map(
			(t) => t.id,
		),
	).toEqual([y]);
	const listMissing = await run(["ticket", "list"]);
	expect(listMissing.code).toBe(2);
	expect(listMissing.stderr).toContain("--all");

	await json(["ticket", "rank", y, "--before", x]);
	const ranked = await json<TicketListItem[]>([
		"ticket",
		"list",
		"-p",
		"gs",
		"--status",
		"open,in_progress",
	]);
	expect(ranked.map((t) => t.id)).toEqual([y, x]);
	expect((await run(["ticket", "rank", y])).code).toBe(2);

	await json(["ticket", "set-meta", x, "pr", "42"]);
	await json(["ticket", "add-activity", x, "hello", "--meta", "k=v"]);
	await json(["ticket", "add-activity", x, "auto", "--author", "bot"]);
	const acts = await json<Activity[]>([
		"ticket",
		"list-activities",
		x,
		"--author",
		"cli",
	]);
	expect(acts).toMatchObject([
		{ author: "cli", message: "hello", meta: { k: "v" } },
	]);
	await json(["ticket", "add-link", x, y]);
	const shown = await run(["ticket", "show", x]);
	expect(shown.stdout).toContain("Metadata:\n  pr: 42");
	expect(shown.stdout).toContain(`Related to:\n  ${y}`);
	expect(shown.stdout).toMatch(/Activity:\n {2}\[.*\] cli: hello/);

	await json(["ticket", "delete-meta", x, "pr"]);
	const unlinked = await json<TicketDetail>(["ticket", "remove-link", x, y]);
	expect(unlinked.meta).toEqual({});
	expect(unlinked.edges).toEqual([]);

	expect((await run(["ticket", "update", x, "--priority", "high"])).code).toBe(
		2,
	);
	expect((await run(["ticket", "show", "gs-999"])).stderr).toMatch(
		/^error\[not_found\]/,
	);
});
