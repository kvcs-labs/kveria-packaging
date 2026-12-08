# Kveria packaging quality gates. Always invoke via `just <recipe>`.
set shell := ["bash", "-euo", "pipefail", "-c"]

default:
    @just --list

install:
    bun install --frozen-lockfile

deps:
    @test -d node_modules || { echo "Dependencies are not installed; run 'just install'" >&2; exit 1; }

fmt:
    bun fmt --no-script .

fmt-files *files:
    bun fmt --no-script {{files}}

fmt-check:
    bun fmt --no-script --check .

fmt-check-files *files:
    bun fmt --no-script --check {{files}}

typecheck: deps
    bun check --no-script

lint: deps
    bun lint --no-script

test: deps
    bun test

verify: deps
    bun run scripts/verify-packaging.ts

lint-ci:
    actionlint -color=false

lint-nix:
    nix-instantiate --parse flake.nix >/dev/null

codeql:
    rm -rf .codeql-db sarif-results
    mkdir -p sarif-results
    codeql database create .codeql-db --language=javascript --build-mode=none --overwrite
    codeql database analyze .codeql-db codeql/javascript-queries --format=sarifv2.1.0 --output=sarif-results/js.sarif
    @jq -e '[.runs[].results[]? | select(.level == "error")] | length == 0' sarif-results/js.sarif >/dev/null
    rm -rf .codeql-db sarif-results

hooks-install: deps
    ./node_modules/.bin/lefthook install

commit-check message=".git/COMMIT_EDITMSG":
    @head -n1 "{{message}}" | grep -Eq '^(\[KPK-[0-9]+\] )?(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([a-z0-9._/-]+\))?!?: .+' || { echo "Invalid commit subject in {{message}}" >&2; exit 1; }

check: fmt-check typecheck lint test verify lint-ci lint-nix
