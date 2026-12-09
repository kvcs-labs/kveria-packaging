# Security Policy

## Reporting a Vulnerability

Report security vulnerabilities privately via GitHub Security Advisories at <https://github.com/kvcs-labs/kveria-packaging/security/advisories/new>. Do not post signing key exposures, release pipeline bypasses, or unpatched packaging vulnerabilities in public issues.

## Scope

`kveria-packaging` manages multi-platform installers, manifests, and release verification across Deb/APT, RPM, AUR, Homebrew, Scoop/Winget, Flatpak, and Nix. Security-critical boundaries include:

- **Artifact Digest Integrity**: Every generated package recipe must verify exact SHA-256 digests (`@*_SHA256@`) against upstream release tarballs.
- **Reproducible Templates**: Template rendering must reject leftover placeholder tokens and avoid untrusted remote execution during package builds.
- **Signing & Distribution Secrets**: Code-signing, notarization, GPG, AUR SSH, Winget, and R2 credentials must stay exclusively inside protected CI environment secrets.

## Non-Negotiables

- No signing key, SSH private key, API token, or personal filesystem path in any commit, template, test, or log line (enforced by Gitleaks).
- Rotate compromised release or signing credentials immediately before revoking or cleaning history.
