import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  findUnresolvedTokens,
  loadPackagingConfig,
  renderPackagingTemplates,
  renderTemplateContent,
  type PackagingConfig,
  type ReleaseRenderContext,
} from "../scripts/render-manifests.ts";
import {
  validateDesktopEntry,
  validateLinuxMimeXml,
  validateMacosPlist,
  validateXmlWellFormedness,
  verifyPackagingRepo,
} from "../scripts/verify-packaging.ts";

function makeSampleContext(
  nodeVersion: string,
  electronVersion: string,
): ReleaseRenderContext {
  const sha = "b".repeat(64);
  return {
    version: "0.0.1",
    electronVersion,
    nodeVersion,
    debArch: "amd64",
    sourceTarballUrl:
      "https://github.com/kvcs-labs/kveria/archive/refs/tags/v0.0.1.tar.gz",
    sourceSha256: sha,
    linuxX64TarballUrl:
      "https://github.com/kvcs-labs/kveria/releases/download/v0.0.1/kveria-x64.tar.gz",
    linuxX64Sha256: sha,
    linuxArm64TarballUrl:
      "https://github.com/kvcs-labs/kveria/releases/download/v0.0.1/kveria-arm64.tar.gz",
    linuxArm64Sha256: sha,
    darwinDmgUrl:
      "https://github.com/kvcs-labs/kveria/releases/download/v0.0.1/kveria.dmg",
    darwinArm64Sha256: sha,
    darwinX64Sha256: sha,
    winX64Url:
      "https://github.com/kvcs-labs/kveria/releases/download/v0.0.1/kveria.exe",
    winX64Sha256: sha,
  };
}

describe("Multi-OS Packaging Templates & Renderers", () => {
  const repoRoot = resolve(import.meta.dir, "..");

  test("verifies packaging.toml and renders all 10 multi-OS templates with zero leftover tokens", () => {
    expect(verifyPackagingRepo(repoRoot)).toEqual([]);
    const cfg = loadPackagingConfig(resolve(repoRoot, "packaging.toml"));
    expect(cfg.runtime.nodejs).toBe("26");
    expect(Object.keys(cfg.targets)).toEqual([
      "nix",
      "aur",
      "deb",
      "rpm",
      "homebrew",
      "winget",
      "flatpak",
      "linux_desktop",
      "linux_mime",
      "macos_plist",
    ]);

    const rendered = renderPackagingTemplates(
      cfg,
      repoRoot,
      makeSampleContext(cfg.runtime.nodejs, cfg.runtime.electron),
    );
    expect(rendered).toHaveLength(10);

    for (const artifact of rendered) {
      expect(findUnresolvedTokens(artifact.content)).toEqual([]);
    }

    const byTarget = new Map(rendered.map((item) => [item.targetName, item]));

    const nixRendered = byTarget.get("nix");
    expect(nixRendered?.content).toContain("nodejs_26");
    expect(nixRendered?.content).not.toContain("@VERSION@");

    const wingetRendered = byTarget.get("winget");
    expect(wingetRendered?.content).toContain("https://kveria.com");
    expect(wingetRendered?.content).toContain("- kvpkg");

    const aurRendered = byTarget.get("aur");
    expect(aurRendered?.content).toContain("pkgname=kveria-bin");
    expect(aurRendered?.content).toContain("pkgver=0.0.1");

    const debRendered = byTarget.get("deb");
    expect(debRendered?.content).toContain("Architecture: amd64");
    expect(debRendered?.content).toContain(`Electron ${cfg.runtime.electron}`);

    const rpmRendered = byTarget.get("rpm");
    expect(rpmRendered?.content).toContain("GPL-3.0-or-later");

    const homebrewRendered = byTarget.get("homebrew");
    expect(homebrewRendered?.content).toContain('app "Kveria.app"');

    const flatpakRendered = byTarget.get("flatpak");
    expect(flatpakRendered?.content).toContain("app-id: org.kveria.Kveria");
  });

  test("renders and validates Linux .desktop and FreeDesktop MIME XML for .kvpkg bundles", () => {
    const cfg = loadPackagingConfig(resolve(repoRoot, "packaging.toml"));
    const rendered = renderPackagingTemplates(
      cfg,
      repoRoot,
      makeSampleContext(cfg.runtime.nodejs, cfg.runtime.electron),
    );
    const byTarget = new Map(rendered.map((item) => [item.targetName, item]));

    const desktop = byTarget.get("linux_desktop");
    expect(desktop?.outputFileName).toBe("kveria.desktop");
    expect(desktop?.content).toContain("[Desktop Entry]");
    expect(desktop?.content).toContain("Version=1.5");
    expect(desktop?.content).toContain("Type=Application");
    expect(desktop?.content).toContain("Name=Kveria");
    expect(desktop?.content).toContain("Exec=kveria %U");
    expect(desktop?.content).toContain(
      "MimeType=application/vnd.kveria.plugin+gzip;x-scheme-handler/kveria;",
    );
    expect(desktop?.content).toContain("(v0.0.1)");
    expect(validateDesktopEntry(desktop?.content ?? "")).toEqual([]);

    const mimeXml = byTarget.get("linux_mime");
    expect(mimeXml?.outputFileName).toBe("kveria-mime.xml");
    expect(mimeXml?.content).toContain(
      '<mime-type type="application/vnd.kveria.plugin+gzip">',
    );
    expect(mimeXml?.content).toContain('<glob pattern="*.kvpkg"/>');
    expect(mimeXml?.content).toContain('value="\\x1f\\x8b"');
    expect(validateLinuxMimeXml(mimeXml?.content ?? "")).toEqual([]);
  });

  test("renders and validates macOS Info.plist snippet for .kvpkg document types", () => {
    const cfg = loadPackagingConfig(resolve(repoRoot, "packaging.toml"));
    const rendered = renderPackagingTemplates(
      cfg,
      repoRoot,
      makeSampleContext(cfg.runtime.nodejs, cfg.runtime.electron),
    );
    const plist = rendered.find((item) => item.targetName === "macos_plist");

    expect(plist?.outputFileName).toBe("Info.plist.kvpkg");
    expect(plist?.content).toContain("<key>CFBundleDocumentTypes</key>");
    expect(plist?.content).toContain("<string>com.kveria.kvpkg</string>");
    expect(plist?.content).toContain(
      "<string>application/vnd.kveria.plugin+gzip</string>",
    );
    expect(plist?.content).toContain("<key>UTExportedTypeDeclarations</key>");
    expect(plist?.content).toContain(
      "<string>org.gnu.gnu-zip-archive</string>",
    );
    expect(validateMacosPlist(plist?.content ?? "")).toEqual([]);
  });

  test("rejects unresolved @TOKEN@ and {{TOKEN}} placeholders during rendering", () => {
    const ctx = makeSampleContext("26", "45.6.1");

    expect(() =>
      renderTemplateContent(
        "synthetic_at",
        "version=@VERSION@\nmissing=@UNRESOLVED_TOKEN@",
        "out.txt",
        ctx,
      ),
    ).toThrow("@UNRESOLVED_TOKEN@");

    expect(() =>
      renderTemplateContent(
        "synthetic_mustache",
        "version=@VERSION@\nmissing={{UNRESOLVED_VAR}}",
        "out.txt",
        ctx,
      ),
    ).toThrow("{{UNRESOLVED_VAR}}");

    const tempDir = mkdtempSync(join(tmpdir(), "kveria-test-"));
    try {
      writeFileSync(
        join(tempDir, "broken.in"),
        "Name=Kveria\nUrl={{MISSING_URL}}\n",
        "utf8",
      );
      const fakeConfig: PackagingConfig = {
        package: {
          name: "kveria",
          upstream_repo: "https://github.com/kvcs-labs/kveria",
          binary_license: "GPL-3.0-or-later",
          recipe_license: "Apache-2.0",
        },
        runtime: {
          electron: "45.6.1",
          nodejs: "26",
          bun: "1.4.6-canary",
        },
        targets: {
          broken: {
            template: "broken.in",
            output: "broken.out",
          },
        },
      };
      expect(() => renderPackagingTemplates(fakeConfig, tempDir, ctx)).toThrow(
        "{{MISSING_URL}}",
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("smoke validators report malformed XML, desktop entries, MIME rules, and plists", () => {
    expect(
      validateXmlWellFormedness("<root><child></root>", "bad_xml"),
    ).not.toEqual([]);
    expect(
      validateXmlWellFormedness('<?xml version="1.0"?><a/><b/>', "multi_root"),
    ).not.toEqual([]);

    expect(validateDesktopEntry("Type=Application\nName=Kveria\n")).not.toEqual(
      [],
    );

    expect(
      validateLinuxMimeXml(
        '<?xml version="1.0"?><mime-info xmlns="http://www.freedesktop.org/standards/shared-mime-info"><mime-type type="application/vnd.kveria.plugin+gzip"/></mime-info>',
      ),
    ).not.toEqual([]);

    expect(
      validateMacosPlist(
        '<?xml version="1.0"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>DanglingKey</key></dict></plist>',
      ),
    ).not.toEqual([]);
  });
});
