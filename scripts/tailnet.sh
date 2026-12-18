#!/bin/sh
# Expose uruk on the tailnet with `tailscale serve` on HTTPS port http_port
# (from $URUK_HOME/config.toml, default ~/.uruk). Never clobbers serve config:
#   on      add `/ -> http://127.0.0.1:<port>` on that port only if it is free
#   off     remove it only if it is exactly uruk's handler
#   status  print the tailnet URL if uruk's handler is installed
# Accepted risk: serve status is read, then changed, in separate tailscale
# calls (no compare-and-set), so another change in between is not detected.
# The logic lives in packages/cli/src/tailnet-cli.ts (needs `make build`).
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
cli="$root/packages/cli/dist/tailnet-cli.js"
if [ ! -f "$cli" ]; then
	echo "tailnet: $cli is missing; run \`make build\` first" >&2
	exit 2
fi
exec node "$cli" "$@"
