# kveria-packaging

> Incubation repository (`v0.1.0`) in [Kveria](https://github.com/kvcs-labs/kveria) (`kvcs-labs/kveria-packaging`).

Declarative cross-platform packaging recipes, template renderers, and dry-run release pipelines for distributing Kveria across NixOS, Arch Linux (AUR), Debian/Ubuntu (`.deb`), Fedora (`.rpm`), Flatpak, Homebrew Cask, Windows Winget, and Cloudflare R2 release mirrors.

## Architecture

- [`packaging.toml`](packaging.toml): Central matrix declaring `https://kveria.com` homepage metadata, runtime baselines (Electron `45.6.1`, Node.js `26`, Bun `1.5.0`), release channels (`stable` / `nightly`), R2 mirror variables, and environment-backed secret names.
- [`templates/`](templates/): Parameterized distro recipes rendered via `scripts/render-manifests.ts`, including `.kvpkg` (`application/vnd.kveria.plugin+gzip`) OS file association metadata for double-click plugin installation.
- **Deferred External Store Tokens**: During `v0.1.0` incubation, `NPM_TOKEN` is provisioned in the `release` environment while downstream external signing tokens (AUR, Apple notarization, GPG, Winget, R2) remain optional and skipped cleanly until needed for public distribution.
- **Dry-Run Release Matrix**: The [`release-matrix.yml`](.github/workflows/release-matrix.yml) workflow verifies all rendered recipes with `dry_run=true` (the default). Live publishing via `dry_run=false` is intentionally unimplemented and fails closed with an explicit error because live CD publishing remains deferred beyond `v0.1.0`. Verification derives expected artifact markers (version, Electron, Node.js) from `packaging.toml` and the dry-run release context instead of hardcoded values.

## Local Verification

```bash
bun install
just check
just codeql
```
