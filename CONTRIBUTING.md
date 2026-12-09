# Contributing to Kveria Packaging

Thank you for contributing to `kvcs-labs/kveria-packaging`.

## Before You Start

1. Read [`AGENTS.md`](AGENTS.md) and [`packaging.toml`](packaging.toml).
2. Open an issue before adding new distribution targets or modifying release matrix workflows.
3. Keep template placeholders deterministic and verify rendered output leaves zero `@TOKEN@` leftovers.

## Language, Style, and Verification

- Write all templates, scripts, comments, commit messages, and documentation in English.
- Use the pure Bun toolchain (`bun fmt`, `bun check`, `bun lint`, `bun test`) plus `nix-instantiate --parse flake.nix`, and install hooks via `just hooks-install`.
- Run all quality and security gates before opening a PR:

```bash
bun install --frozen-lockfile
just check
just codeql
gitleaks git --verbose --redact --config .gitleaks.toml .
```

## Commit and Pull Request Process

- Follow the conventional commit format checked by `just commit-check`: `[KPK-N] type(scope): summary` (or `type(scope): summary`).
- Sign off commits (`git commit -s`) under the Developer Certificate of Origin.
- Reference the motivating issue with `Closes #<number>` and update `THIRD-PARTY.md` if runtime dependencies change.

## Security and Licensing

- Report pipeline or packaging security issues privately via [`SECURITY.md`](SECURITY.md).
- Packaging templates, scripts, and CI workflows are licensed under [`LICENSE`](LICENSE) (`Apache-2.0`). Distributed Kveria desktop binaries follow `GPL-3.0-or-later`.
