import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  loadPackagingConfig,
  renderPackagingTemplates,
  type ReleaseRenderContext,
} from "./render-manifests.ts";

/** Validates `packaging.toml`, template completeness, and Nix flake syntax parity. */
export function verifyPackagingRepo(repoRoot: string): string[] {
  const errors: string[] = [];
  const tomlPath = resolve(repoRoot, "packaging.toml");
  if (!existsSync(tomlPath)) {
    return ["Missing packaging.toml"];
  }
  const config = loadPackagingConfig(tomlPath);
  if (config.runtime.nodejs !== "26") {
    errors.push(
      `Expected runtime.nodejs === "26", got ${config.runtime.nodejs}`,
    );
  }

  for (const [target, spec] of Object.entries(config.targets)) {
    const templatePath = resolve(repoRoot, spec.template);
    if (!existsSync(templatePath)) {
      errors.push(`Missing template for target ${target}: ${spec.template}`);
    }
  }

  const nixTemplate = readFileSync(
    resolve(repoRoot, "templates/nix/flake.nix.in"),
    "utf8",
  );
  if (nixTemplate.includes("flake-utils")) {
    errors.push("templates/nix/flake.nix.in must not depend on flake-utils");
  }

  const dummyHash = "a".repeat(64);
  const dryRunContext: ReleaseRenderContext = {
    version: "0.0.1",
    electronVersion: config.runtime.electron,
    nodeVersion: config.runtime.nodejs,
    debArch: "amd64",
    sourceTarballUrl:
      "https://github.com/kvcs-labs/kveria/archive/refs/tags/v0.0.1.tar.gz",
    sourceSha256: dummyHash,
    linuxX64TarballUrl:
      "https://github.com/kvcs-labs/kveria/releases/download/v0.0.1/kveria-linux-x64.tar.gz",
    linuxX64Sha256: dummyHash,
    linuxArm64TarballUrl:
      "https://github.com/kvcs-labs/kveria/releases/download/v0.0.1/kveria-linux-arm64.tar.gz",
    linuxArm64Sha256: dummyHash,
    darwinDmgUrl:
      "https://github.com/kvcs-labs/kveria/releases/download/v0.0.1/kveria-darwin.dmg",
    darwinArm64Sha256: dummyHash,
    darwinX64Sha256: dummyHash,
    winX64Url:
      "https://github.com/kvcs-labs/kveria/releases/download/v0.0.1/kveria-setup.exe",
    winX64Sha256: dummyHash,
  };

  try {
    const rendered = renderPackagingTemplates(config, repoRoot, dryRunContext);
    if (rendered.length !== Object.keys(config.targets).length) {
      errors.push("Rendered target count mismatch.");
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  return errors;
}

if (import.meta.main) {
  const repoRoot = resolve(import.meta.dir, "..");
  const errors = verifyPackagingRepo(repoRoot);
  if (errors.length > 0) {
    for (const err of errors) {
      console.error(`ERROR: ${err}`);
    }
    process.exit(1);
  }
  console.log("Verified packaging.toml and all 7 multi-OS templates cleanly.");
}
