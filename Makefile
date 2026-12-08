.POSIX:
.PHONY: dashboard build test lint run clean

CARGO = cargo
PNPM = pnpm
DASHBOARD_DIR = dashboard/dist/client

dashboard:
	$(PNPM) --dir dashboard install --frozen-lockfile
	$(PNPM) --dir dashboard build

build: dashboard
	$(CARGO) build --release --locked

test:
	$(CARGO) test --workspace

lint:
	$(CARGO) fmt --all -- --check
	$(CARGO) clippy --workspace --all-targets -- -D warnings
	$(PNPM) --dir dashboard exec tsc --noEmit

run:
	[ -f $(DASHBOARD_DIR)/_shell.html ] || $(MAKE) dashboard
	HOSTLEDGER_DASHBOARD_DIR=$(DASHBOARD_DIR) $(CARGO) run

clean:
	$(CARGO) clean
	rm -rf dashboard/dist
