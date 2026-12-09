# Makefile for the vaults contract.
#
# Type `make` or `make help` to show the targets.
#
# Quick tests:  make test-sim   (in memory, no Docker, a few seconds)
# Full tests:   make test       (local network in Docker, real proofs, minutes)

CONTRACT    := vaults
SRC         := contracts/$(CONTRACT).compact
OUT         := contracts/managed/$(CONTRACT)
JS          := $(OUT)/contract/index.js
KEYS        := $(OUT)/keys/claim.prover

.DEFAULT_GOAL := help
.PHONY: help install compile compile-fast env-up env-down wait-dust fund-wallets \
        test-sim test test-local clean

help: ## Show this help
	@grep -E '^[a-zA-Z_-]+:.*## ' $(MAKEFILE_LIST) | \
	  awk 'BEGIN {FS = ":.*## "} {printf "  \033[36m%-14s\033[0m %s\n", $$1, $$2}'

install: node_modules ## Install the dependencies

node_modules: package.json yarn.lock
	yarn install
	@touch node_modules

# Compile output.
# The full compile makes the proving keys. The devnet tests need them.
# The fast compile (--skip-zk) makes only the JavaScript, and it deletes the keys.
# Make knows which output exists, so it compiles again only when necessary.

$(KEYS): $(SRC) | node_modules
	compact compile $(SRC) $(OUT)

$(JS): $(SRC) | node_modules
	compact compile --skip-zk $(SRC) $(OUT)

compile: ## Compile the contract with proving keys
	compact compile $(SRC) $(OUT)

compile-fast: ## Compile the contract without proving keys
	compact compile --skip-zk $(SRC) $(OUT)

# Local network in Docker.

env-up: ## Start the node, indexer and proof server in Docker
	yarn env:up

env-down: ## Stop the Docker network
	yarn env:down

wait-dust: ## Wait until the test wallet has DUST
	yarn wait:dust

fund-wallets: ## Fund the depositor, payee and outsider wallets (local network)
	yarn fund:wallets

# Tests.

test-sim: $(JS) ## Quick tests: in memory, no Docker
	yarn test:sim

test-local: $(KEYS) ## Devnet tests on a network that runs now (see env-up)
	yarn test:local

test: $(KEYS) ## Full tests: start the network, test, stop the network
	yarn env:up
	yarn wait:dust && yarn test:local; status=$$?; yarn env:down; exit $$status

clean: ## Delete the compile output
	rm -rf $(OUT)
