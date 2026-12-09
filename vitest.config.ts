import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Tests run against workspace sources, not built dist output.
const packagesDir = fileURLToPath(new URL("./packages/", import.meta.url));

export default defineConfig({
	resolve: {
		alias: [
			{
				find: /^@uruk\/([a-z]+)$/,
				replacement: `${packagesDir}$1/src/index.ts`,
			},
		],
	},
	test: {
		include: ["packages/*/src/**/*.test.{ts,tsx}"],
		passWithNoTests: true,
	},
});
