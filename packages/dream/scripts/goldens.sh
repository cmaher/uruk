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
# ur's JSON, reindented with tabs as biome formats JSON (the goldens are compared as data).
run() {
	name=$1
	shift
	UR_CONFIG="$cfg" ur dream "$@" -p fx --output json |
		node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>process.stdout.write(JSON.stringify(JSON.parse(s).data,null,"\t")+"\n"))' \
			>"$out/$name.json"
}
run config config
run lint lint
run refs refs
run check check
# Verbatim: the test compares the state file ur writes byte for byte.
cp "$brain/.dream/state.json" "$out/state.json"
run try-ticket try ticket EX-2
run try-pr try pr "PR #7"
run try-bad try pr nope
