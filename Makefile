.POSIX:
.PHONY: web build test lint run clean

CARGO = cargo
PNPM = pnpm
SHELL_HTML = web/dist/client/_shell.html

web:
	$(PNPM) --dir web install --frozen-lockfile
	$(PNPM) --dir web build

build: web
	$(CARGO) build --release --locked

# The crate embeds web/dist at compile time, so tests need a built SPA.
test:
	[ -f $(SHELL_HTML) ] || $(MAKE) web
	$(CARGO) test --workspace

lint:
	$(CARGO) fmt --all -- --check
	$(CARGO) clippy --workspace --all-targets -- -D warnings
	$(PNPM) --dir web exec tsc --noEmit

run:
	[ -f $(SHELL_HTML) ] || $(MAKE) web
	$(CARGO) run

clean:
	$(CARGO) clean
	rm -rf web/dist
