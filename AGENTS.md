# kveria-packaging Agent Guide

## Scope

This repository (`https://github.com/kvcs-labs/kveria-packaging`) maintains declarative multi-platform distribution recipes and release verification scripts for [Kveria](https://github.com/kvcs-labs/kveria).

## Invariants

1. **Zero Hardcoded Secrets or Host Paths**: Store signing keys, AUR SSH keys, Apple notarization tokens, Winget tokens, and Cloudflare R2 credentials must be referenced exclusively as environment variable names (`packaging.toml` `[secrets]` / `[r2]`) and injected at workflow runtime.
2. **Deterministic Template Rendering**: Every `@PLACEHOLDER@` token in `templates/*.in` must resolve completely under `scripts/render-manifests.ts` with `0` unresolved markers remaining.
3. **Pure Nix Flake Pattern**: `templates/nix/flake.nix.in` and root `flake.nix` must use `nixpkgs.lib.genAttrs` with zero `flake-utils` dependency and target `nodejs_26`.
4. **English & Google JS/TS Style Guide**: All code, comments, JSDoc, Markdown documentation, and commits must be in English.
5. **Single Gate**: `just check` and `just codeql` must exit zero on every change.
