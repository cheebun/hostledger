.POSIX:
.PHONY: dashboard build test lint run clean

CARGO = cargo
PNPM = pnpm
SHELL_HTML = dashboard/dist/client/_shell.html

dashboard:
	$(PNPM) --dir dashboard install --frozen-lockfile
	$(PNPM) --dir dashboard build

build: dashboard
	$(CARGO) build --release --locked

# The crate embeds dashboard/dist at compile time, so tests need a built SPA.
test:
	[ -f $(SHELL_HTML) ] || $(MAKE) dashboard
	$(CARGO) test --workspace

lint:
	$(CARGO) fmt --all -- --check
	$(CARGO) clippy --workspace --all-targets -- -D warnings
	$(PNPM) --dir dashboard exec tsc --noEmit

run:
	[ -f $(SHELL_HTML) ] || $(MAKE) dashboard
	$(CARGO) run

clean:
	$(CARGO) clean
	rm -rf dashboard/dist
