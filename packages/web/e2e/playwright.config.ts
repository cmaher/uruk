import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

/**
 * The smoke test (`pnpm --filter @uruk/web e2e`, run by the root `pnpm check`)
 * drives the system Google Chrome headless (`channel: "chrome"`): no browser
 * download. Without Chrome it fails with Playwright's "distribution 'chrome'
 * is not found" error; it never skips.
 */
/**
 * A fresh results dir per run. Workers re-read this config, so the runner's
 * choice is passed down in the environment they inherit.
 */
function outputDir(): string {
	process.env.URUK_E2E_RESULTS ??= mkdtempSync(
		join(tmpdir(), "uruk-web-e2e-results-"),
	);
	return process.env.URUK_E2E_RESULTS;
}

export default defineConfig({
	testDir: ".",
	testMatch: "*.spec.ts",
	// One scenario against one server: run it alone, never retried into a pass.
	workers: 1,
	retries: 0,
	forbidOnly: true,
	timeout: 90_000,
	expect: { timeout: 10_000 },
	reporter: "list",
	outputDir: outputDir(),
	use: {
		channel: "chrome",
		headless: true,
		actionTimeout: 10_000,
		navigationTimeout: 15_000,
		trace: "retain-on-failure",
	},
});
