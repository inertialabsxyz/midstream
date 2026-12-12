# Makefile for the vaults contract, the private vault and the demo shielded token.
#
# Type `make` or `make help` to show the targets.
#
# Quick tests:  make test-sim   (in memory, no Docker, a few seconds)
# Full tests:   make test       (local network in Docker, real proofs, about 40 minutes)
#
# Private vault only:
#   make test-private-sim     in memory, no Docker
#   make test-private-local   devnet flows (network up, wallets funded)
#   make test-privacy-local   devnet privacy proof (network up, wallets funded)
#
# Browser UI (ui/):
#   make ui-dev     dev server on http://localhost:5173 (compiles the contracts first)
#   make ui-build   static site in ui/dist
#
# Customer app (app/), private vaults only:
#   make app-dev    dev server on http://localhost:5174
#   make app-build  static site in app/dist
#   make app-deploy       build here, deploy to a Vercel Preview deployment
#   make app-deploy-prod  build here, deploy to Vercel Production

CONTRACT    := vaults
SRC         := contracts/$(CONTRACT).compact
OUT         := contracts/managed/$(CONTRACT)
JS          := $(OUT)/contract/index.js
KEYS        := $(OUT)/keys/claim.prover

# The demo shielded token for the private vault tests.
TOKEN_SRC   := contracts/demo-token.compact
TOKEN_OUT   := contracts/managed/demo-token
TOKEN_JS    := $(TOKEN_OUT)/contract/index.js
TOKEN_KEYS  := $(TOKEN_OUT)/keys/mint.prover

# The private timed vault (shielded token).
PRIV_SRC    := contracts/private-vaults.compact
PRIV_OUT    := contracts/managed/private-vaults
PRIV_JS     := $(PRIV_OUT)/contract/index.js
PRIV_KEYS   := $(PRIV_OUT)/keys/claim.prover

.DEFAULT_GOAL := help
.PHONY: help install compile compile-fast env-up env-down wait-dust fund-wallets fund-lace \
        compile-token compile-token-fast test-token-local \
        compile-private compile-private-fast test-private-sim test-private-local test-privacy-local test-sim test test-local clean \
        proof-up proof-down ui-dev ui-build ui-typecheck app-dev app-build app-typecheck \
        app-deploy app-deploy-prod vercel-linked deploy-contract deploy-contract-preview deploy-contract-preprod deploy-contract-mainnet \
        deploy-token deploy-token-preview deploy-token-preprod

help: ## Show this help
	@grep -E '^[a-zA-Z_-]+:.*## ' $(MAKEFILE_LIST) | \
	  awk 'BEGIN {FS = ":.*## "} {printf "  \033[36m%-24s\033[0m %s\n", $$1, $$2}'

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

$(TOKEN_KEYS): $(TOKEN_SRC) | node_modules
	compact compile $(TOKEN_SRC) $(TOKEN_OUT)

$(TOKEN_JS): $(TOKEN_SRC) | node_modules
	compact compile --skip-zk $(TOKEN_SRC) $(TOKEN_OUT)

$(PRIV_KEYS): $(PRIV_SRC) | node_modules
	compact compile $(PRIV_SRC) $(PRIV_OUT)

$(PRIV_JS): $(PRIV_SRC) | node_modules
	compact compile --skip-zk $(PRIV_SRC) $(PRIV_OUT)

compile: ## Compile all contracts with proving keys
	compact compile $(SRC) $(OUT)
	compact compile $(TOKEN_SRC) $(TOKEN_OUT)
	compact compile $(PRIV_SRC) $(PRIV_OUT)

compile-fast: ## Compile all contracts without proving keys
	compact compile --skip-zk $(SRC) $(OUT)
	compact compile --skip-zk $(TOKEN_SRC) $(TOKEN_OUT)
	compact compile --skip-zk $(PRIV_SRC) $(PRIV_OUT)

compile-private: ## Compile the private vault with proving keys
	compact compile $(PRIV_SRC) $(PRIV_OUT)

compile-private-fast: ## Compile the private vault without proving keys
	compact compile --skip-zk $(PRIV_SRC) $(PRIV_OUT)

compile-token: ## Compile the demo token with proving keys
	compact compile $(TOKEN_SRC) $(TOKEN_OUT)

compile-token-fast: ## Compile the demo token without proving keys
	compact compile --skip-zk $(TOKEN_SRC) $(TOKEN_OUT)

# Local network in Docker.

env-up: ## Start the node, indexer and proof server in Docker
	yarn env:up

env-down: ## Stop the Docker network
	yarn env:down

wait-dust: ## Wait until the test wallet has DUST
	yarn wait:dust

fund-wallets: ## Fund the depositor, payee and outsider wallets (local network)
	yarn fund:wallets

fund-lace: ## Send NIGHT to a browser wallet: make fund-lace ADDR=mn_addr_undeployed1... (local network)
	@test -n "$(ADDR)" || (echo "Set ADDR=mn_addr_undeployed1..." && exit 1)
	FUND_ADDR=$(ADDR) yarn fund:address

proof-up: ## Start only the proof server in Docker (port 6300), for the UI
	yarn proof:up

proof-down: ## Stop the proof server
	yarn proof:down

# Contract deploy to a public network.
# NETWORK=preview (default), preprod, mainnet or local. Reads .env.$(NETWORK) (see
# .env.$(NETWORK).example) and needs the local proof server (make proof-up).
# Writes deployments/$(NETWORK).json. Uses the full compile, so the keys match
# what make app-deploy sends to Vercel.
NETWORK ?= preview

deploy-contract: $(PRIV_KEYS) ## Deploy the private vault: make deploy-contract NETWORK=preview|preprod|mainnet|local
	MIDNIGHT_NETWORK=$(NETWORK) DEPLOY_CONFIRM_MAINNET=$(DEPLOY_CONFIRM_MAINNET) yarn deploy:contract

# Preview matches make app-deploy, and Preprod matches make app-deploy-prod.
deploy-contract-preview: ## Deploy the private vault to Midnight Preview (for make app-deploy)
	$(MAKE) deploy-contract NETWORK=preview

deploy-contract-preprod: ## Deploy the private vault to Midnight Preprod (for make app-deploy-prod)
	$(MAKE) deploy-contract NETWORK=preprod

# Mainnet uses real NIGHT and DUST, and a deploy cannot be undone. The script
# refuses to run without CONFIRM=yes, or with changes that are not committed.
# Before Mainnet, docs/AUDIT.md section 6 says: fix LP-07 to LP-16, do a full
# devnet run, get a second review, and decide about the maintenance key.
deploy-contract-mainnet: ## Deploy the private vault to Midnight Mainnet: make deploy-contract-mainnet CONFIRM=yes
	$(MAKE) deploy-contract NETWORK=mainnet DEPLOY_CONFIRM_MAINNET=$(CONFIRM)

# The demo shielded token, for the "Get test tokens" button of the app. Any
# wallet can mint it, so it is for the test networks only (the script refuses
# Mainnet). Same setup as deploy-contract. It writes deployments/<network>-token.json.
deploy-token: $(TOKEN_KEYS) ## Deploy the demo token: make deploy-token NETWORK=preview|preprod|local
	MIDNIGHT_NETWORK=$(NETWORK) yarn deploy:token

deploy-token-preview: ## Deploy the demo token to Midnight Preview (for make app-deploy)
	$(MAKE) deploy-token NETWORK=preview

deploy-token-preprod: ## Deploy the demo token to Midnight Preprod (for make app-deploy-prod)
	$(MAKE) deploy-token NETWORK=preprod

# Browser UI (ui/). The UI serves the proving keys, so it needs the full compile.

ui-dev: $(KEYS) $(TOKEN_KEYS) $(PRIV_KEYS) ## Start the UI dev server (http://localhost:5173)
	yarn --cwd ui dev

ui-build: $(KEYS) $(TOKEN_KEYS) $(PRIV_KEYS) ## Build the UI as a static site in ui/dist
	yarn --cwd ui build

ui-typecheck: $(JS) $(TOKEN_JS) $(PRIV_JS) ## Typecheck the UI
	yarn --cwd ui typecheck

# Customer app (app/): private vaults. It serves the private vault keys, and
# the demo token keys for the "Get test tokens" button.

app-dev: $(PRIV_KEYS) $(TOKEN_KEYS) ## Start the customer app dev server (http://localhost:5174)
	yarn --cwd app dev --port 5174

app-build: $(PRIV_KEYS) $(TOKEN_KEYS) ## Build the customer app as a static site in app/dist
	yarn --cwd app build

app-typecheck: $(PRIV_JS) ## Typecheck the customer app
	yarn --cwd app typecheck

# Vercel deploy of the customer app.
# Vercel cannot compile Compact, so we build here and send the output
# (vercel deploy --prebuilt). The site serves the proving keys of the private
# vault and of the demo token: they must come from the same compile as the
# deployed contracts.
# The VITE_* values (VITE_NETWORK_ID, VITE_CONTRACT_ADDRESS, ...) come from the
# Vercel project environment (vercel pull). They are public in the bundle.
# Size: the site is about 360 MB (the demo token keys are 22 MB). The Vercel CLI limit is 100 MB on Hobby and
# 1 GB on Pro, so the project must be on Pro.
# First time: vercel link (from the repository root).

vercel-linked:
	@test -f .vercel/project.json || (echo "No Vercel project. Run: vercel link" && exit 1)

app-deploy: vercel-linked $(PRIV_KEYS) $(TOKEN_KEYS) ## Build here and deploy the app to a Vercel Preview deployment
	vercel pull --yes --environment=preview
	vercel build
	vercel deploy --prebuilt --archive=tgz

app-deploy-prod: vercel-linked $(PRIV_KEYS) $(TOKEN_KEYS) ## Build here and deploy the app to Vercel Production
	@git diff --quiet HEAD || (echo "Commit your changes first: the deployed site must match a commit." && exit 1)
	vercel pull --yes --environment=production
	vercel build --prod
	vercel deploy --prebuilt --prod --archive=tgz

# Tests.

test-sim: $(JS) $(TOKEN_JS) $(PRIV_JS) ## Quick tests: in memory, no Docker
	yarn test:sim

test-private-sim: $(PRIV_JS) ## Private vault tests in memory only (no Docker)
	yarn test:private:sim

test-local: $(KEYS) $(TOKEN_KEYS) $(PRIV_KEYS) ## Devnet tests on a network that runs now (see env-up)
	yarn test:local

test-token-local: $(TOKEN_KEYS) ## Demo token devnet tests only (network up, wallets funded)
	yarn test:token:local

test-private-local: $(TOKEN_KEYS) $(PRIV_KEYS) ## Private vault devnet tests only (network up, wallets funded)
	yarn test:private:local

test-privacy-local: $(TOKEN_KEYS) $(PRIV_KEYS) ## Private vault privacy proof only (network up, wallets funded)
	yarn test:privacy:local

test: $(KEYS) $(TOKEN_KEYS) $(PRIV_KEYS) ## Full tests: start the network, test, stop the network
	yarn env:up
	yarn wait:dust && yarn fund:wallets && yarn test:local; status=$$?; yarn env:down; exit $$status

clean: ## Delete the compile output
	rm -rf $(OUT) $(TOKEN_OUT) $(PRIV_OUT)
