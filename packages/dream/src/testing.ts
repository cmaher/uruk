/** Test helpers: the sample DREAM.md from ur's tests and a throwaway brain directory. */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const SAMPLE = `# Dream config

Prose the scripts ignore.

\`\`\`toml
off_limits = ["reference/generated/**"]

[[folders]]
path = "reference"
role = "durable"

[[folders]]
path = "working"
role = "scratch"
promote_to = "reference"

[[ref_kinds]]
kind = "ticket"
id = "{key}"
patterns = ['\\b(?P<key>EXAMPLE-\\d+)\\b']
check = ["example-tracker", "show", "{key}"]
state = '^status: (\\w+)$'
done = ["closed"]
not_done = ["open", "in_progress"]

[[ref_kinds]]
kind = "pr"
id = "{repo}#{n}"
check = ["example-forge", "pr-state", "example-org/{repo}#{n}"]
done = ["MERGED"]
not_done = ["OPEN"]

[[ref_kinds.patterns]]
regex = '\\bexample-org/(?P<repo>[\\w-]+)#(?P<n>\\d+)'

[[ref_kinds.patterns]]
regex = '\\bPR #(?P<n>\\d+)'
set = { repo = "example-repo" }

[unclassified]
pattern = '\\b[A-Z][A-Z0-9]{1,9}-\\d+\\b'
ignore = ["ISO"]

[discovery]
allowed = true
max_calls = 20
\`\`\`
`;

/** A fresh temporary directory (not a git repository). */
export function tempDir(): string {
	return mkdtempSync(join(tmpdir(), "dream-test-"));
}

/** Write `text` to `root/rel`, creating parent directories. */
export function write(root: string, rel: string, text: string): void {
	const p = join(root, rel);
	mkdirSync(dirname(p), { recursive: true });
	writeFileSync(p, text);
}
