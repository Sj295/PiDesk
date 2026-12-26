SHELL := /bin/bash
.SHELLFLAGS := -eu -o pipefail -c
APP_ENV ?= dev
SPLIT ?= dev
export APP_ENV
.PHONY: doctor deps build db up seed down test live-contract eval load backup verify-backup stack stack-down

doctor:
	@bash scripts/doctor.sh
deps: node_modules/.pidesk .venv/.pidesk
node_modules/.pidesk: package-lock.json package.json apps/web/package.json apps/runtime/package.json apps/simulator/package.json
	npm ci --no-audit --no-fund
	@touch $@
.venv/.pidesk: evals/requirements.lock
	@test -x .venv/bin/python || uv venv --python 3.12
	uv pip install -r evals/requirements.lock
	@touch $@
build: deps
	mvn -B -ntp -f apps/api/pom.xml package
	npm run build
db:
	@source scripts/config.sh; docker compose up -d --wait db redis
up: build
	@bash scripts/stack.sh up
seed: build
	@bash scripts/stack.sh up
down:
	@bash scripts/stack.sh down
live-contract: deps
	node --import tsx contracts/live.ts
test: build
	npm test
	$(MAKE) db APP_ENV=test
	@export APP_ENV=test MODEL_MODE=fixture; source scripts/config.sh; bash scripts/manage.sh restart simulator api worker web; .venv/bin/pytest -q evals; node_modules/.bin/playwright install chromium --only-shell; RECORD_DEMO=1 npm run e2e
eval: build
	$(MAKE) db APP_ENV=eval
	@bash scripts/evaluate.sh --split $(SPLIT) $(EVAL_ARGS)
load: build
	$(MAKE) db APP_ENV=eval
	@export APP_ENV=eval MODEL_MODE=fixture; source scripts/config.sh; source scripts/eval-lock.sh; bash scripts/manage.sh restart simulator api worker 9>&-; .venv/bin/python evals/load.py
backup:
	@bash scripts/backup.sh
verify-backup:
	@bash scripts/backup.sh verify
stack: build
	@APP_ENV=demo bash scripts/stack.sh up
stack-down:
	@APP_ENV=demo bash scripts/stack.sh down
