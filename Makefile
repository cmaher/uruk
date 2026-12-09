PREFIX ?= $(HOME)/.local
BIN := $(PREFIX)/bin/uruk
CLI := $(CURDIR)/packages/cli/dist/main.js

# launchd: per-user agent (each persona is its own OS user with its own ~/.uruk).
LABEL := dev.uruk.server
PLIST := $(HOME)/Library/LaunchAgents/$(LABEL).plist
URUK_HOME ?= $(HOME)/.uruk
LOG := $(URUK_HOME)/server.log
DOMAIN := gui/$(shell id -u)
# Absolute node path, resolved at install time (launchd has no shell PATH).
# Re-run `make service` after upgrading node.
NODE := $(shell node -p process.execPath)

.PHONY: build check install uninstall service service-uninstall service-restart service-status tailnet tailnet-off

build:
	pnpm install --frozen-lockfile
	pnpm typecheck
	pnpm --filter @uruk/web build

check:
	pnpm check

# Installs a launcher script (not a copy), so rebuilding updates the installed uruk.
install: build
	mkdir -p $(dir $(BIN))
	printf '#!/bin/sh\nexec node "%s" "$$@"\n' "$(CLI)" > $(BIN)
	chmod 755 $(BIN)
	@echo "installed $(BIN)"

uninstall:
	rm -f $(BIN)

# Install (or reinstall) the LaunchAgent and start it now; it also starts at login.
service: install
	mkdir -p $(dir $(PLIST)) $(URUK_HOME)
	chmod 700 $(URUK_HOME)
	touch $(LOG) && chmod 600 $(LOG)
	sed -e 's|@NODE@|$(NODE)|' -e 's|@CLI@|$(CLI)|' -e 's|@LOG@|$(LOG)|' \
		launchd/$(LABEL).plist.in > $(PLIST)
	plutil -lint $(PLIST)
	-launchctl bootout $(DOMAIN)/$(LABEL) 2>/dev/null
	launchctl bootstrap $(DOMAIN) $(PLIST)
	@echo "started $(LABEL); log: $(LOG)"

service-uninstall:
	-launchctl bootout $(DOMAIN)/$(LABEL) 2>/dev/null
	rm -f $(PLIST)

# Restart after a rebuild so the server runs the new code.
service-restart:
	launchctl kickstart -k $(DOMAIN)/$(LABEL)

service-status:
	launchctl print $(DOMAIN)/$(LABEL) | grep -E 'state|pid|last exit' || true

# Serve uruk on the tailnet over HTTPS on http_port; refuses if anything else uses that port.
tailnet:
	scripts/tailnet.sh on

# Remove uruk's tailnet handler; refuses unless the handler on http_port is uruk's.
tailnet-off:
	scripts/tailnet.sh off
