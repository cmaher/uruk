PREFIX ?= $(HOME)/.local
BIN := $(PREFIX)/bin/uruk
UI_BIN := $(PREFIX)/bin/urukui
# The installed copy: a standalone deploy of the CLI (real node_modules, the
# web build) plus the node it was built with, so it depends on neither this
# working tree nor the node on PATH.
DEST := $(PREFIX)/share/uruk
NODE := $(DEST)/bin/node
CLI := $(DEST)/dist/main.js

# launchd: per-user agent (each persona is its own OS user with its own ~/.uruk).
LABEL := dev.uruk.server
PLIST := $(HOME)/Library/LaunchAgents/$(LABEL).plist
URUK_HOME ?= $(HOME)/.uruk
LOG := $(URUK_HOME)/server.log
DOMAIN := gui/$(shell id -u)

SYNC_LABEL := dev.uruk.brain-sync
SYNC_PLIST := $(HOME)/Library/LaunchAgents/$(SYNC_LABEL).plist
SYNC_LOG := $(URUK_HOME)/brain-sync.log

.PHONY: build check install uninstall service service-uninstall service-restart service-status brain-sync brain-sync-off tailnet tailnet-off

build:
	pnpm install --frozen-lockfile
	pnpm typecheck
	pnpm --filter @uruk/web build
	cargo build --release --locked --manifest-path tui/Cargo.toml

check:
	pnpm check

# Copies everything uruk runs into $(DEST) (staged, then swapped in), so a
# rebuild, branch switch or node upgrade never changes the installed uruk;
# rerun `make install` (or `make service`) to update it.
install: build
	rm -rf $(DEST).deploy $(DEST).new
	pnpm --filter @uruk/cli deploy --prod --legacy --offline $(DEST).deploy
	# deploy hardlinks files from this tree and the pnpm store; copy to break the links.
	cp -R $(DEST).deploy $(DEST).new
	rm -rf $(DEST).deploy
	mkdir -p $(DEST).new/bin
	cp "$$(node -p process.execPath)" $(DEST).new/bin/node
	cp tui/target/release/urukui $(DEST).new/bin/urukui
	$(DEST).new/bin/node $(DEST).new/dist/main.js --help > /dev/null
	rm -rf $(DEST)
	mv $(DEST).new $(DEST)
	mkdir -p $(dir $(BIN))
	printf '#!/bin/sh\nexec "%s" "%s" "$$@"\n' "$(NODE)" "$(CLI)" > $(BIN)
	chmod 755 $(BIN)
	ln -sfn $(DEST)/bin/urukui $(UI_BIN)
	@echo "installed $(BIN) and $(UI_BIN) -> $(DEST)"

uninstall:
	rm -rf $(BIN) $(UI_BIN) $(DEST)

# Install (or reinstall) the LaunchAgent and start it now; it also starts at login.
service: install
	mkdir -p $(dir $(PLIST)) $(URUK_HOME)
	chmod 700 $(URUK_HOME)
	touch $(LOG) && chmod 600 $(LOG)
	sed -e 's|@NODE@|$(NODE)|' -e 's|@CLI@|$(CLI)|' -e 's|@LOG@|$(LOG)|' \
		launchd/$(LABEL).plist.in > $(PLIST)
	plutil -lint $(PLIST)
	-launchctl bootout $(DOMAIN)/$(LABEL) 2>/dev/null
	# bootout returns before the agent is gone; bootstrapping then fails with error 5.
	i=0; while launchctl print $(DOMAIN)/$(LABEL) >/dev/null 2>&1; do \
		i=$$((i+1)); [ $$i -le 100 ] || { echo "$(LABEL) did not unload" >&2; exit 1; }; sleep 0.1; done
	launchctl bootstrap $(DOMAIN) $(PLIST)
	@echo "started $(LABEL); log: $(LOG)"

service-uninstall:
	-launchctl bootout $(DOMAIN)/$(LABEL) 2>/dev/null
	rm -f $(PLIST)

# Restart after `make install` so the server runs the new code.
service-restart:
	launchctl kickstart -k $(DOMAIN)/$(LABEL)

service-status:
	launchctl print $(DOMAIN)/$(LABEL) | grep -E 'state|pid|last exit' || true

# Commit, pull and push every brain in the background, every 15 minutes (runs the installed copy).
# The PATH is this shell's: git needs its credential helper there.
brain-sync:
	test -x $(NODE)
	mkdir -p $(dir $(SYNC_PLIST)) $(URUK_HOME)
	sed -e 's|@NODE@|$(NODE)|' -e 's|@CLI@|$(CLI)|' -e 's|@LOG@|$(SYNC_LOG)|' -e "s|@PATH@|$$PATH|" \
		launchd/$(SYNC_LABEL).plist.in > $(SYNC_PLIST)
	plutil -lint $(SYNC_PLIST)
	-launchctl bootout $(DOMAIN)/$(SYNC_LABEL) 2>/dev/null
	launchctl bootstrap $(DOMAIN) $(SYNC_PLIST)
	@echo "started $(SYNC_LABEL); log: $(SYNC_LOG)"

brain-sync-off:
	-launchctl bootout $(DOMAIN)/$(SYNC_LABEL) 2>/dev/null
	rm -f $(SYNC_PLIST)

# Serve uruk on the tailnet over HTTPS on http_port; refuses if anything else uses that port.
tailnet:
	scripts/tailnet.sh on

# Remove uruk's tailnet handler; refuses unless the handler on http_port is uruk's.
tailnet-off:
	scripts/tailnet.sh off
