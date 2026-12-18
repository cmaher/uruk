#!/bin/sh
# Regenerate fixtures/goldens/*.json from `ur dream` on the flat fixture brain. Runs ur against a
# throwaway UR_CONFIG, never the real ~/.ur. Needs the `ur` binary on PATH.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
out="$here/fixtures/goldens"
cfg=$(mktemp -d)
trap 'rm -rf "$cfg"' EXIT
printf '[projects.fx]\nlocal = true\n' >"$cfg/ur.toml"
brain="$cfg/projects/fx/brain"
mkdir -p "$brain" "$out"
"$here/fixtures/setup.sh" "$here/fixtures/flat" "$brain"
# ur's JSON with the brain's path as <BRAIN>, tab-indented (the goldens are compared as data).
run() {
	name=$1
	shift
	UR_CONFIG="$cfg" ur dream "$@" -p fx --output json |
		BRAIN="$brain" node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>process.stdout.write(JSON.stringify(JSON.parse(s.split(process.env.BRAIN).join("<BRAIN>")).data,null,"\t")+"\n"))' \
			>"$out/$name.json"
}
# Order matters: later commands see what earlier ones wrote (check and harvest write state).
run config config
run lint lint
run refs refs
run check check
# Verbatim: the test compares the state file ur writes byte for byte.
cp "$brain/.dream/state.json" "$out/state.json"
run candidates candidates
run status status
run harvest harvest
run harvest-again harvest
# Verbatim too, with the brain's path as <BRAIN>.
BRAIN="$brain" node -e 'process.stdout.write(require("fs").readFileSync(process.argv[1],"utf8").split(process.env.BRAIN).join("<BRAIN>"))' \
	"$brain/.dream/state.json" >"$out/state-harvest.json"
run review review
run reviewed reviewed reference/deep/leaf.md ./reference/indexed.md unchanged --note checked
run review-after review
run reviewed-at reviewed reference/orphan.md changed --at example-repo=HEAD~1
run review-at review
run try-ticket try ticket EX-2
run try-pr try pr "PR #7"
run try-bad try pr nope
