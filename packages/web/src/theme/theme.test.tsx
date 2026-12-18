// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { DAISYUI_THEMES } from "@uruk/contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyChange, changeBatcher } from "../live/useLiveUpdates.js";
import { errorResponse, fakeApi, renderAt } from "../test/harness.js";
import { ThemePicker } from "./ThemePicker.js";
import { THEME_KEY } from "./theme.js";

// happy-dom gives import.meta.url an http scheme; the directory is still a path.
const WEB = join(import.meta.dirname, "../..");
const INIT = readFileSync(join(WEB, "public/theme-init.js"), "utf8");
const INDEX = readFileSync(join(WEB, "index.html"), "utf8");

const shown = () => document.documentElement.getAttribute("data-theme");

function prefersDark(dark: boolean) {
	vi.stubGlobal(
		"matchMedia",
		vi.fn((q: string) => ({
			matches: dark && q === "(prefers-color-scheme: dark)",
		})),
	);
}

beforeEach(() => {
	localStorage.clear();
	document.documentElement.removeAttribute("data-theme");
	prefersDark(false);
});
afterEach(() => vi.unstubAllGlobals());

describe("theme-init.js (runs before the bundle)", () => {
	const run = () => new Function(INIT)();

	it("lists exactly the contract's daisyUI themes", () => {
		const listed = [...INIT.matchAll(/^\t\t"([a-z]+)",$/gm)].map((m) => m[1]);
		expect(listed).toEqual([...DAISYUI_THEMES]);
	});

	it("applies the stored theme", () => {
		localStorage.setItem(THEME_KEY, "dracula");
		prefersDark(true);
		run();
		expect(shown()).toBe("dracula");
	});

	it("follows prefers-color-scheme without a choice, or with junk stored", () => {
		run();
		expect(shown()).toBe("light");
		prefersDark(true);
		localStorage.setItem(THEME_KEY, "</script><script>alert(1)");
		run();
		expect(shown()).toBe("dark");
	});

	it("is loaded from index.html as an external classic script; no inline scripts", () => {
		const scripts = [...INDEX.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)];
		expect(scripts.map((m) => m[1]?.trim())).toEqual([
			'src="/theme-init.js"',
			'type="module" src="/src/main.tsx"',
		]);
		for (const m of scripts) expect(m[2]?.trim()).toBe("");
		expect(INDEX.indexOf("theme-init.js")).toBeLessThan(
			INDEX.indexOf("</head>"),
		);
	});
});

describe("ThemePicker", () => {
	function setup(initial: string | null, patch?: () => Response) {
		let theme = initial;
		const fake = fakeApi({
			"GET /api/settings": () => ({ theme }),
			"PATCH /api/settings": (req) => {
				if (patch) return patch();
				theme = (req.body as { theme: string }).theme;
				return { theme };
			},
		});
		const view = renderAt(
			[{ path: "/", element: <ThemePicker /> }],
			"/",
			fake.fetchImpl,
		);
		const setServer = (t: string | null) => {
			theme = t;
		};
		return { ...fake, ...view, setServer };
	}

	it("the server's choice wins on load and is mirrored to localStorage", async () => {
		localStorage.setItem(THEME_KEY, "dracula");
		setup("nord");
		await waitFor(() => expect(shown()).toBe("nord"));
		expect(localStorage.getItem(THEME_KEY)).toBe("nord");
	});

	it("no server choice follows the OS and clears the mirror", async () => {
		localStorage.setItem(THEME_KEY, "dracula");
		prefersDark(true);
		setup(null);
		await waitFor(() => expect(localStorage.getItem(THEME_KEY)).toBeNull());
		expect(shown()).toBe("dark");
	});

	it("lists every theme; choosing one applies, saves and mirrors it", async () => {
		const { mutations } = setup(null);
		await waitFor(() => expect(shown()).toBe("light"));
		const items = screen.getAllByRole("listitem").map((li) => li.textContent);
		expect(items).toEqual([...DAISYUI_THEMES]);
		fireEvent.click(screen.getByRole("button", { name: "cupcake" }));
		expect(shown()).toBe("cupcake");
		expect(localStorage.getItem(THEME_KEY)).toBe("cupcake");
		await waitFor(() =>
			expect(mutations()).toEqual([
				expect.objectContaining({
					method: "PATCH",
					path: "/api/settings",
					body: { theme: "cupcake" },
				}),
			]),
		);
	});

	it("a failed save goes back to the previous theme and is toasted", async () => {
		const { toasts } = setup("nord", () =>
			errorResponse(500, "internal", "disk full"),
		);
		await waitFor(() => expect(shown()).toBe("nord"));
		fireEvent.click(screen.getByRole("button", { name: "cupcake" }));
		await waitFor(() =>
			expect(toasts()).toEqual(["error[internal]: disk full"]),
		);
		expect(shown()).toBe("nord");
		expect(localStorage.getItem(THEME_KEY)).toBe("nord");
	});

	it("a live settings event switches the theme", async () => {
		const { queryClient, setServer } = setup("nord");
		await waitFor(() => expect(shown()).toBe("nord"));
		setServer("synthwave");
		applyChange(
			changeBatcher(queryClient, new AbortController().signal),
			JSON.stringify({ kind: "settings", ids: ["theme"] }),
		);
		await waitFor(() => expect(shown()).toBe("synthwave"));
		expect(localStorage.getItem(THEME_KEY)).toBe("synthwave");
	});
});
