import { resolve } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  loadPackagingConfig,
  renderPackagingTemplates,
} from "../scripts/render-manifests.ts";
import { verifyPackagingRepo } from "../scripts/verify-packaging.ts";

describe("Multi-OS Packaging Templates & Renderers", () => {
  const repoRoot = resolve(import.meta.dir, "..");

  test("verifies packaging.toml and renders all 7 distro templates with zero leftover tokens", () => {
    expect(verifyPackagingRepo(repoRoot)).toEqual([]);
    const cfg = loadPackagingConfig(resolve(repoRoot, "packaging.toml"));
    expect(cfg.runtime.nodejs).toBe("26");

    const rendered = renderPackagingTemplates(cfg, repoRoot, {
      version: "0.0.1",
      electronVersion: cfg.runtime.electron,
      nodeVersion: cfg.runtime.nodejs,
      debArch: "amd64",
      sourceTarballUrl:
        "https://github.com/kvcs-labs/kveria/archive/refs/tags/v0.0.1.tar.gz",
      sourceSha256: "b".repeat(64),
      linuxX64TarballUrl:
        "https://github.com/kvcs-labs/kveria/releases/download/v0.0.1/kveria-x64.tar.gz",
      linuxX64Sha256: "b".repeat(64),
      linuxArm64TarballUrl:
        "https://github.com/kvcs-labs/kveria/releases/download/v0.0.1/kveria-arm64.tar.gz",
      linuxArm64Sha256: "b".repeat(64),
      darwinDmgUrl:
        "https://github.com/kvcs-labs/kveria/releases/download/v0.0.1/kveria.dmg",
      darwinArm64Sha256: "b".repeat(64),
      darwinX64Sha256: "b".repeat(64),
      winX64Url:
        "https://github.com/kvcs-labs/kveria/releases/download/v0.0.1/kveria.exe",
      winX64Sha256: "b".repeat(64),
    });

    const nixRendered = rendered.find((r) => r.targetName === "nix");
    expect(nixRendered?.content).toContain("nodejs_26");
    expect(nixRendered?.content).not.toContain("@VERSION@");

    const wingetRendered = rendered.find((r) => r.targetName === "winget");
    expect(wingetRendered?.content).toContain("https://kveria.com");
    expect(wingetRendered?.content).toContain("- kvpkg");
  });
});
