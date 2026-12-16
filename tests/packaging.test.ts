import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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

const BASE_RELEASE_VERSION = "0.0.1";

function makeSampleContext(
  version: string,
  nodeVersion: string,
  electronVersion: string,
): ReleaseRenderContext {
  const sha = "b".repeat(64);
  const tag = `v${version}`;
  const releaseBase = `https://github.com/kvcs-labs/kveria/releases/download/${tag}`;
  return {
    version,
    electronVersion,
    nodeVersion,
    debArch: "amd64",
    sourceTarballUrl: `https://github.com/kvcs-labs/kveria/archive/refs/tags/${tag}.tar.gz`,
    sourceSha256: sha,
    linuxX64TarballUrl: `${releaseBase}/kveria-linux-x64.tar.gz`,
    linuxX64Sha256: sha,
    linuxArm64TarballUrl: `${releaseBase}/kveria-linux-arm64.tar.gz`,
    linuxArm64Sha256: sha,
    darwinDmgUrl: `${releaseBase}/kveria-darwin.dmg`,
    darwinArm64Sha256: sha,
    darwinX64Sha256: sha,
    winX64Url: `${releaseBase}/kveria-setup.exe`,
    winX64Sha256: sha,
  };
}

function copyTemplatesTo(tempDir: string, repoRoot: string): void {
  cpSync(join(repoRoot, "templates"), join(tempDir, "templates"), {
    recursive: true,
  });
}

function writeAdjustedConfig(
  tempDir: string,
  repoRoot: string,
  runtime: { readonly electron: string; readonly nodejs: string },
): void {
  const baseToml = readFileSync(join(repoRoot, "packaging.toml"), "utf8");
  const adjustedToml = baseToml
    .replace(/^electron = ".*"$/m, `electron = "${runtime.electron}"`)
    .replace(/^nodejs = ".*"$/m, `nodejs = "${runtime.nodejs}"`);
  writeFileSync(join(tempDir, "packaging.toml"), adjustedToml, "utf8");
}

describe("Multi-OS Packaging Templates & Renderers", () => {
  const repoRoot = resolve(import.meta.dir, "..");

  test("verifies packaging.toml and renders all 10 multi-OS templates with zero leftover tokens", () => {
    expect(verifyPackagingRepo(repoRoot)).toEqual([]);
    const cfg = loadPackagingConfig(resolve(repoRoot, "packaging.toml"));
    const sampleCtx = makeSampleContext(
      BASE_RELEASE_VERSION,
      cfg.runtime.nodejs,
      cfg.runtime.electron,
    );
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

    const rendered = renderPackagingTemplates(cfg, repoRoot, sampleCtx);
    expect(rendered).toHaveLength(10);

    for (const artifact of rendered) {
      expect(findUnresolvedTokens(artifact.content)).toEqual([]);
    }

    const byTarget = new Map(rendered.map((item) => [item.targetName, item]));

    const nixRendered = byTarget.get("nix");
    expect(nixRendered?.content).toContain(`nodejs_${cfg.runtime.nodejs}`);
    expect(nixRendered?.content).toContain(`version = "${sampleCtx.version}"`);
    expect(nixRendered?.content).not.toContain("@VERSION@");

    const wingetRendered = byTarget.get("winget");
    expect(wingetRendered?.content).toContain("https://kveria.com");
    expect(wingetRendered?.content).toContain("- kvpkg");

    const aurRendered = byTarget.get("aur");
    expect(aurRendered?.content).toContain("pkgname=kveria-bin");
    expect(aurRendered?.content).toContain(`pkgver=${sampleCtx.version}`);

    const debRendered = byTarget.get("deb");
    expect(debRendered?.content).toContain(`Version: ${sampleCtx.version}`);
    expect(debRendered?.content).toContain("Architecture: amd64");
    expect(debRendered?.content).toContain(`Electron ${cfg.runtime.electron}`);
    expect(debRendered?.content).toContain(`Node ${cfg.runtime.nodejs}`);

    const rpmRendered = byTarget.get("rpm");
    expect(rpmRendered?.content).toContain("GPL-3.0-or-later");

    const homebrewRendered = byTarget.get("homebrew");
    expect(homebrewRendered?.content).toContain('app "Kveria.app"');

    const flatpakRendered = byTarget.get("flatpak");
    expect(flatpakRendered?.content).toContain("app-id: org.kveria.Kveria");
  });

  test("renders and validates Linux .desktop and FreeDesktop MIME XML for .kvpkg bundles", () => {
    const cfg = loadPackagingConfig(resolve(repoRoot, "packaging.toml"));
    const sampleCtx = makeSampleContext(
      BASE_RELEASE_VERSION,
      cfg.runtime.nodejs,
      cfg.runtime.electron,
    );
    const rendered = renderPackagingTemplates(cfg, repoRoot, sampleCtx);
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
    expect(desktop?.content).toContain(`(v${sampleCtx.version})`);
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
      makeSampleContext(
        BASE_RELEASE_VERSION,
        cfg.runtime.nodejs,
        cfg.runtime.electron,
      ),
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
    const ctx = makeSampleContext(BASE_RELEASE_VERSION, "26", "45.6.1");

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

  test("verification derives expected markers from non-default version, Electron, and Node config", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "kveria-packaging-alt-"));
    try {
      copyTemplatesTo(tempDir, repoRoot);
      const runtime = { electron: "46.7.8", nodejs: "28" };
      writeAdjustedConfig(tempDir, repoRoot, runtime);
      const version = "2.3.4";

      const errors = verifyPackagingRepo(tempDir, {
        runHostTools: false,
        version,
      });
      expect(errors).toEqual([]);

      const cfg = loadPackagingConfig(join(tempDir, "packaging.toml"));
      expect(cfg.runtime).toMatchObject(runtime);
      const sampleCtx = makeSampleContext(
        version,
        cfg.runtime.nodejs,
        cfg.runtime.electron,
      );
      const rendered = renderPackagingTemplates(cfg, tempDir, sampleCtx);
      const byTarget = new Map(rendered.map((item) => [item.targetName, item]));

      expect(byTarget.get("nix")?.content).toContain("nodejs_28");
      expect(byTarget.get("nix")?.content).toContain(`version = "${version}"`);
      expect(byTarget.get("aur")?.content).toContain(`pkgver=${version}`);
      expect(byTarget.get("deb")?.content).toContain(`Version: ${version}`);
      expect(byTarget.get("deb")?.content).toContain("Electron 46.7.8");
      expect(byTarget.get("deb")?.content).toContain("Node 28");
      expect(byTarget.get("homebrew")?.content).toContain(
        `version "${version}"`,
      );
      expect(byTarget.get("winget")?.content).toContain(
        `PackageVersion: ${version}`,
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("verification fails when rendered artifacts diverge from config-derived markers", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "kveria-packaging-bad-"));
    try {
      copyTemplatesTo(tempDir, repoRoot);
      writeAdjustedConfig(tempDir, repoRoot, {
        electron: "46.7.8",
        nodejs: "28",
      });

      const controlPath = join(tempDir, "templates/deb/control.in");
      writeFileSync(
        controlPath,
        readFileSync(controlPath, "utf8").replace(
          "@ELECTRON_VERSION@",
          "45.6.1",
        ),
        "utf8",
      );
      const pkbuildPath = join(tempDir, "templates/aur/PKGBUILD.in");
      writeFileSync(
        pkbuildPath,
        readFileSync(pkbuildPath, "utf8").replace(
          "pkgver=@VERSION@",
          "pkgver=9.9.9",
        ),
        "utf8",
      );
      const nixPath = join(tempDir, "templates/nix/flake.nix.in");
      writeFileSync(
        nixPath,
        readFileSync(nixPath, "utf8").replace(
          "pkgs.nodejs_@NODE_VERSION@",
          "pkgs.nodejs_26",
        ),
        "utf8",
      );

      const errors = verifyPackagingRepo(tempDir, {
        runHostTools: false,
        version: "2.3.4",
      });
      expect(
        errors.some((message) =>
          message.includes(
            "deb: rendered control missing expected marker 'Electron 46.7.8'",
          ),
        ),
      ).toBe(true);
      expect(
        errors.some((message) =>
          message.includes(
            "aur: rendered PKGBUILD missing expected marker 'pkgver=2.3.4'",
          ),
        ),
      ).toBe(true);
      expect(
        errors.some((message) =>
          message.includes(
            "nix: rendered flake.nix missing expected marker 'nodejs_28'",
          ),
        ),
      ).toBe(true);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("verification rejects unsupported or malformed runtime baselines", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "kveria-packaging-runtime-"));
    try {
      copyTemplatesTo(tempDir, repoRoot);
      writeAdjustedConfig(tempDir, repoRoot, {
        electron: "not-semver",
        nodejs: "20",
      });

      const errors = verifyPackagingRepo(tempDir, { runHostTools: false });
      expect(
        errors.some((message) =>
          message.includes("Unsupported runtime.nodejs '20'"),
        ),
      ).toBe(true);
      expect(
        errors.some((message) =>
          message.includes("Invalid runtime.electron 'not-semver'"),
        ),
      ).toBe(true);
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
