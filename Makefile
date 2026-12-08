PREFIX ?= $(HOME)/.local
BIN := $(PREFIX)/bin/uruk
CLI := $(CURDIR)/packages/cli/dist/main.js

.PHONY: build check install uninstall

build:
	pnpm install --frozen-lockfile
	pnpm typecheck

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
