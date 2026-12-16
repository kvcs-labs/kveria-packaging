import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  findUnresolvedTokens,
  loadPackagingConfig,
  renderPackagingTemplates,
  type PackagingConfig,
  type RenderedTemplate,
  type ReleaseRenderContext,
} from "./render-manifests.ts";

/** Options controlling `verifyPackagingRepo` execution. */
export interface VerifyPackagingOptions {
  /** Whether to invoke optional host CLI tools (`desktop-file-validate`, `xmllint`, `plutil`, `nix-instantiate`) when available on `PATH`. */
  readonly runHostTools?: boolean;
  /** Release version rendered into the dry-run release context (defaults to `0.0.1`). */
  readonly version?: string;
}

const DEFAULT_RELEASE_VERSION = "0.0.1";
const MIN_SUPPORTED_NODE_MAJOR = 26;
const ELECTRON_SEMVER_PATTERN = /^\d+\.\d+\.\d+$/;
const NODE_MAJOR_PATTERN = /^\d+$/;

const REQUIRED_TARGETS = [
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
] as const;

const PLIST_VALUE_TAGS = new Set([
  "array",
  "data",
  "date",
  "dict",
  "false",
  "integer",
  "real",
  "string",
  "true",
]);

interface DistroSmokeSpec {
  readonly targetName: string;
  readonly requiredSubstrings: readonly string[];
  readonly forbiddenSubstrings?: readonly string[];
}

function buildDistroSmokeSpecs(
  ctx: ReleaseRenderContext,
): readonly DistroSmokeSpec[] {
  return [
    {
      targetName: "nix",
      requiredSubstrings: [
        "nixpkgs.lib.genAttrs",
        `nodejs_${ctx.nodeVersion}`,
        'pname = "kveria"',
        `version = "${ctx.version}"`,
      ],
      forbiddenSubstrings: ["flake-utils"],
    },
    {
      targetName: "aur",
      requiredSubstrings: [
        "pkgname=kveria-bin",
        `pkgver=${ctx.version}`,
        "GPL-3.0-or-later",
      ],
    },
    {
      targetName: "deb",
      requiredSubstrings: [
        "Package: kveria",
        `Version: ${ctx.version}`,
        `Architecture: ${ctx.debArch}`,
        `Electron ${ctx.electronVersion}`,
        `Node ${ctx.nodeVersion}`,
      ],
    },
    {
      targetName: "rpm",
      requiredSubstrings: [
        "Name:",
        "kveria",
        "Version:",
        ctx.version,
        "License:",
        "GPL-3.0-or-later",
      ],
    },
    {
      targetName: "homebrew",
      requiredSubstrings: [
        'cask "kveria"',
        `version "${ctx.version}"`,
        'app "Kveria.app"',
        "https://kveria.com",
      ],
    },
    {
      targetName: "winget",
      requiredSubstrings: [
        "PackageIdentifier: kvcs-labs.Kveria",
        `PackageVersion: ${ctx.version}`,
        "- kvpkg",
      ],
    },
    {
      targetName: "flatpak",
      requiredSubstrings: [
        "app-id: org.kveria.Kveria",
        "command: kveria",
        "sha256:",
      ],
    },
  ];
}

function validateRuntimeBaselines(
  runtime: PackagingConfig["runtime"],
): string[] {
  const errors: string[] = [];
  if (
    !NODE_MAJOR_PATTERN.test(runtime.nodejs) ||
    Number(runtime.nodejs) < MIN_SUPPORTED_NODE_MAJOR
  ) {
    errors.push(
      `Unsupported runtime.nodejs '${runtime.nodejs}': expected a Node.js major >= ${MIN_SUPPORTED_NODE_MAJOR}`,
    );
  }
  if (!ELECTRON_SEMVER_PATTERN.test(runtime.electron)) {
    errors.push(
      `Invalid runtime.electron '${runtime.electron}': expected semantic version x.y.z`,
    );
  }
  if (runtime.bun.trim().length === 0) {
    errors.push("Invalid runtime.bun: expected a non-empty version string");
  }
  return errors;
}

function buildDryRunReleaseContext(
  config: PackagingConfig,
  version: string,
): ReleaseRenderContext {
  const dummyHash = "a".repeat(64);
  const sourceTag = `v${version}`;
  const releaseDownloadBase = `${config.package.upstream_repo}/releases/download/${sourceTag}`;
  return {
    version,
    electronVersion: config.runtime.electron,
    nodeVersion: config.runtime.nodejs,
    debArch: "amd64",
    sourceTarballUrl: `${config.package.upstream_repo}/archive/refs/tags/${sourceTag}.tar.gz`,
    sourceSha256: dummyHash,
    linuxX64TarballUrl: `${releaseDownloadBase}/kveria-linux-x64.tar.gz`,
    linuxX64Sha256: dummyHash,
    linuxArm64TarballUrl: `${releaseDownloadBase}/kveria-linux-arm64.tar.gz`,
    linuxArm64Sha256: dummyHash,
    darwinDmgUrl: `${releaseDownloadBase}/kveria-darwin.dmg`,
    darwinArm64Sha256: dummyHash,
    darwinX64Sha256: dummyHash,
    winX64Url: `${releaseDownloadBase}/kveria-setup.exe`,
    winX64Sha256: dummyHash,
  };
}

function findClosingAngleOutsideQuotes(xml: string, start: number): number {
  let quote: string | null = null;
  for (let i = start; i < xml.length; i += 1) {
    const ch = xml[i];
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    } else if (ch === "<") {
      return -1;
    }
  }
  return -1;
}

function validateAttributeSegment(
  attrSegment: string,
  tagName: string,
  label: string,
): string | null {
  const trimmed = attrSegment.trim();
  if (trimmed.length === 0) {
    return null;
  }
  let idx = 0;
  while (idx < trimmed.length) {
    while (idx < trimmed.length && /\s/.test(trimmed[idx] ?? "")) {
      idx += 1;
    }
    if (idx >= trimmed.length) {
      break;
    }
    const nameStart = idx;
    while (idx < trimmed.length && /[A-Za-z0-9_.:-]/.test(trimmed[idx] ?? "")) {
      idx += 1;
    }
    if (idx === nameStart) {
      return `${label}: invalid attribute name in <${tagName}>`;
    }
    while (idx < trimmed.length && /\s/.test(trimmed[idx] ?? "")) {
      idx += 1;
    }
    if (trimmed[idx] !== "=") {
      return `${label}: expected '=' after attribute in <${tagName}>`;
    }
    idx += 1;
    while (idx < trimmed.length && /\s/.test(trimmed[idx] ?? "")) {
      idx += 1;
    }
    const quote = trimmed[idx];
    if (quote !== '"' && quote !== "'") {
      return `${label}: attribute value in <${tagName}> must be quoted`;
    }
    idx += 1;
    const closeIdx = trimmed.indexOf(quote, idx);
    if (closeIdx === -1) {
      return `${label}: unterminated attribute value in <${tagName}>`;
    }
    idx = closeIdx + 1;
  }
  return null;
}

/**
 * Validates XML well-formedness (XML declaration, balanced tags, quoted attributes,
 * comment syntax, and single root element) without external runtime dependencies.
 *
 * Time Complexity: O(N), where N is the XML string length.
 * Space Complexity: O(D + N), where D is element nesting depth.
 *
 * @param xml XML source text to validate.
 * @param label Diagnostic label prefix for error messages.
 * @returns List of validation errors (empty when well-formed).
 */
export function validateXmlWellFormedness(
  xml: string,
  label: string,
): string[] {
  const errors: string[] = [];
  const trimmedStart = xml.trimStart();
  if (!trimmedStart.startsWith("<?xml")) {
    errors.push(`${label}: missing <?xml ...?> declaration`);
  }

  const stack: string[] = [];
  let seenRoot = false;
  let i = 0;

  while (i < xml.length) {
    const nextLt = xml.indexOf("<", i);
    const textChunk = nextLt === -1 ? xml.slice(i) : xml.slice(i, nextLt);
    if (textChunk.trim().length > 0 && (!seenRoot || stack.length === 0)) {
      errors.push(`${label}: unexpected character data outside root element`);
    }
    if (nextLt === -1) {
      break;
    }

    if (xml.startsWith("<?", nextLt)) {
      const endPi = xml.indexOf("?>", nextLt + 2);
      if (endPi === -1) {
        errors.push(`${label}: unterminated processing instruction`);
        break;
      }
      i = endPi + 2;
      continue;
    }

    if (xml.startsWith("<!--", nextLt)) {
      const endComment = xml.indexOf("-->", nextLt + 4);
      if (endComment === -1) {
        errors.push(`${label}: unterminated XML comment`);
        break;
      }
      const commentBody = xml.slice(nextLt + 4, endComment);
      if (commentBody.includes("--")) {
        errors.push(`${label}: XML comment body must not contain '--'`);
      }
      i = endComment + 3;
      continue;
    }

    if (xml.startsWith("<!DOCTYPE", nextLt)) {
      const endDoctype = xml.indexOf(">", nextLt + 9);
      if (endDoctype === -1) {
        errors.push(`${label}: unterminated DOCTYPE declaration`);
        break;
      }
      i = endDoctype + 1;
      continue;
    }

    if (xml.startsWith("</", nextLt)) {
      const endClose = xml.indexOf(">", nextLt + 2);
      if (endClose === -1) {
        errors.push(`${label}: unterminated closing tag`);
        break;
      }
      const closeName = xml.slice(nextLt + 2, endClose).trim();
      if (stack.length === 0) {
        errors.push(`${label}: unexpected closing tag </${closeName}>`);
      } else {
        const expected = stack.pop();
        if (expected !== closeName) {
          errors.push(
            `${label}: mismatched closing tag </${closeName}> (expected </${expected}>)`,
          );
        }
      }
      i = endClose + 1;
      continue;
    }

    const endOpen = findClosingAngleOutsideQuotes(xml, nextLt + 1);
    if (endOpen === -1) {
      errors.push(`${label}: unterminated opening tag`);
      break;
    }

    let inner = xml.slice(nextLt + 1, endOpen).trim();
    const selfClosing = inner.endsWith("/");
    if (selfClosing) {
      inner = inner.slice(0, -1).trimEnd();
    }
    const nameMatch = inner.match(/^[A-Za-z_][A-Za-z0-9_.:-]*/);
    if (nameMatch === null) {
      errors.push(`${label}: invalid XML tag name`);
      i = endOpen + 1;
      continue;
    }
    const tagName = nameMatch[0];
    const attrError = validateAttributeSegment(
      inner.slice(tagName.length),
      tagName,
      label,
    );
    if (attrError !== null) {
      errors.push(attrError);
    }

    if (!seenRoot) {
      seenRoot = true;
    } else if (stack.length === 0) {
      errors.push(`${label}: multiple XML root elements`);
    }

    if (!selfClosing) {
      stack.push(tagName);
    }
    i = endOpen + 1;
  }

  if (!seenRoot) {
    errors.push(`${label}: missing XML root element`);
  }
  if (stack.length > 0) {
    errors.push(`${label}: unclosed XML tag(s): ${stack.join(", ")}`);
  }
  return errors;
}

/**
 * Validates a rendered Linux `.desktop` entry against Desktop Entry 1.5 rules
 * and Kveria `.kvpkg` / `kveria://` MIME associations.
 *
 * Time Complexity: O(L), where L is the number of lines in `content`.
 * Space Complexity: O(K), where K is the number of `[Desktop Entry]` keys.
 *
 * @param content Rendered `.desktop` file contents.
 * @returns List of validation errors (empty when valid).
 */
export function validateDesktopEntry(content: string): string[] {
  const errors: string[] = [];
  const unresolved = findUnresolvedTokens(content);
  if (unresolved.length > 0) {
    errors.push(
      `linux_desktop: unresolved placeholders: ${unresolved.join(", ")}`,
    );
  }

  const lines = content.split(/\r?\n/);
  let inDesktopEntry = false;
  let sawGroup = false;
  const entries = new Map<string, string>();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) {
      continue;
    }
    if (line.startsWith("[") && line.endsWith("]")) {
      if (!sawGroup && line !== "[Desktop Entry]") {
        errors.push(
          `linux_desktop: first group must be [Desktop Entry], got ${line}`,
        );
      }
      sawGroup = true;
      inDesktopEntry = line === "[Desktop Entry]";
      continue;
    }
    if (!sawGroup) {
      errors.push("linux_desktop: entries must appear under [Desktop Entry]");
      break;
    }
    if (!inDesktopEntry) {
      continue;
    }
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) {
      errors.push(`linux_desktop: invalid key=value line: ${line}`);
      continue;
    }
    const key = line.slice(0, eqIndex).trim();
    const value = line.slice(eqIndex + 1).trim();
    entries.set(key, value);
  }

  if (!sawGroup) {
    errors.push("linux_desktop: missing [Desktop Entry] header");
  }

  const requiredKeys = [
    "Type",
    "Name",
    "Exec",
    "Icon",
    "Terminal",
    "Categories",
    "MimeType",
  ] as const;
  for (const key of requiredKeys) {
    if (!entries.get(key)) {
      errors.push(`linux_desktop: missing required key '${key}'`);
    }
  }

  if (entries.get("Type") !== "Application") {
    errors.push(
      `linux_desktop: expected Type=Application, got ${entries.get("Type") ?? "<missing>"}`,
    );
  }
  if (entries.get("Name") !== "Kveria") {
    errors.push(
      `linux_desktop: expected Name=Kveria, got ${entries.get("Name") ?? "<missing>"}`,
    );
  }
  const execVal = entries.get("Exec") ?? "";
  if (!execVal.includes("kveria") || !execVal.includes("%U")) {
    errors.push(
      `linux_desktop: expected Exec containing 'kveria' and '%U', got '${execVal}'`,
    );
  }
  const terminalVal = entries.get("Terminal");
  if (terminalVal !== "false" && terminalVal !== "true") {
    errors.push(
      `linux_desktop: Terminal must be 'true' or 'false', got '${terminalVal ?? "<missing>"}'`,
    );
  }
  const categories = entries.get("Categories") ?? "";
  if (categories.length > 0 && !categories.endsWith(";")) {
    errors.push("linux_desktop: Categories list must end with ';'");
  }
  const mimeType = entries.get("MimeType") ?? "";
  if (mimeType.length > 0 && !mimeType.endsWith(";")) {
    errors.push("linux_desktop: MimeType list must end with ';'");
  }
  const mimeEntries = new Set(mimeType.split(";").filter(Boolean));
  if (!mimeEntries.has("application/vnd.kveria.plugin+gzip")) {
    errors.push(
      "linux_desktop: MimeType must declare application/vnd.kveria.plugin+gzip",
    );
  }
  if (!mimeEntries.has("x-scheme-handler/kveria")) {
    errors.push("linux_desktop: MimeType must declare x-scheme-handler/kveria");
  }
  const specVersion = entries.get("Version");
  if (specVersion !== undefined && !/^1\.[0-5]$/.test(specVersion)) {
    errors.push(
      `linux_desktop: Version must be a Desktop Entry 1.x spec version (e.g. 1.5), got '${specVersion}'`,
    );
  }

  return errors;
}

/**
 * Validates a rendered FreeDesktop `shared-mime-info` XML definition for `.kvpkg`.
 *
 * Time Complexity: O(N), where N is the XML length.
 * Space Complexity: O(D + N).
 *
 * @param content Rendered `kveria-mime.xml` contents.
 * @returns List of validation errors (empty when valid).
 */
export function validateLinuxMimeXml(content: string): string[] {
  const errors = validateXmlWellFormedness(content, "linux_mime");
  const unresolved = findUnresolvedTokens(content);
  if (unresolved.length > 0) {
    errors.push(
      `linux_mime: unresolved placeholders: ${unresolved.join(", ")}`,
    );
  }

  if (
    !content.includes(
      'xmlns="http://www.freedesktop.org/standards/shared-mime-info"',
    )
  ) {
    errors.push("linux_mime: missing shared-mime-info XML namespace");
  }
  if (
    !content.includes('<mime-type type="application/vnd.kveria.plugin+gzip">')
  ) {
    errors.push(
      'linux_mime: missing <mime-type type="application/vnd.kveria.plugin+gzip">',
    );
  }
  if (!/<glob\s+pattern="\*\.kvpkg"\s*\/>/.test(content)) {
    errors.push('linux_mime: missing <glob pattern="*.kvpkg"/>');
  }
  if (!content.includes("<magic") || !content.includes("\\x1f\\x8b")) {
    errors.push("linux_mime: missing gzip magic header (\\x1f\\x8b)");
  }
  if (!/<sub-class-of\s+type="application\/gzip"\s*\/>/.test(content)) {
    errors.push('linux_mime: missing <sub-class-of type="application/gzip"/>');
  }

  return errors;
}

function validatePlistDictStructure(xml: string): string[] {
  const errors: string[] = [];
  const tokenPattern =
    /<\/?(?:plist|dict|array|key|string|integer|real|true|false|data|date)\b[^>]*\/?>/g;
  const containers: Array<{
    readonly type: "dict" | "array";
    expectingValue: boolean;
  }> = [];

  for (const match of xml.matchAll(tokenPattern)) {
    const token = match[0];
    if (token.startsWith("<?") || token.startsWith("<!")) {
      continue;
    }
    const isClosing = token.startsWith("</");
    const isSelfClosing = token.endsWith("/>");
    const tagMatch = token.match(/^<\/?([a-z]+)/);
    const tag = tagMatch?.[1];
    if (tag === undefined || tag === "plist") {
      continue;
    }

    if (isClosing) {
      const top = containers[containers.length - 1];
      if (tag === "dict") {
        if (top?.type !== "dict") {
          errors.push("macos_plist: unexpected </dict>");
        } else {
          if (top.expectingValue) {
            errors.push(
              "macos_plist: <dict> ended after <key> without a value",
            );
          }
          containers.pop();
        }
      } else if (tag === "array") {
        if (top?.type !== "array") {
          errors.push("macos_plist: unexpected </array>");
        } else {
          containers.pop();
        }
      }
      continue;
    }

    const currentDict = containers[containers.length - 1];
    if (tag === "key") {
      if (currentDict?.type !== "dict") {
        errors.push("macos_plist: <key> must appear directly inside <dict>");
      } else if (currentDict.expectingValue) {
        errors.push("macos_plist: consecutive <key> without intervening value");
      } else {
        currentDict.expectingValue = true;
      }
      continue;
    }

    if (PLIST_VALUE_TAGS.has(tag)) {
      if (currentDict?.type === "dict") {
        if (!currentDict.expectingValue) {
          errors.push(
            `macos_plist: <${tag}> inside <dict> requires preceding <key>`,
          );
        } else {
          currentDict.expectingValue = false;
        }
      }
      if (!isSelfClosing && (tag === "dict" || tag === "array")) {
        containers.push({ type: tag, expectingValue: false });
      }
    }
  }

  return errors;
}

/**
 * Validates a rendered macOS `Info.plist` snippet for `.kvpkg` document-type
 * and exported UTI declarations.
 *
 * Time Complexity: O(N), where N is the plist XML length.
 * Space Complexity: O(D + N).
 *
 * @param content Rendered `Info.plist.kvpkg` contents.
 * @returns List of validation errors (empty when valid).
 */
export function validateMacosPlist(content: string): string[] {
  const errors = validateXmlWellFormedness(content, "macos_plist");
  const unresolved = findUnresolvedTokens(content);
  if (unresolved.length > 0) {
    errors.push(
      `macos_plist: unresolved placeholders: ${unresolved.join(", ")}`,
    );
  }

  if (
    !content.includes(
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    )
  ) {
    errors.push("macos_plist: missing Apple PropertyList 1.0 DOCTYPE");
  }
  if (!content.includes('<plist version="1.0">')) {
    errors.push('macos_plist: missing <plist version="1.0"> root');
  }

  errors.push(...validatePlistDictStructure(content));

  const requiredTokens: readonly string[] = [
    "<key>CFBundleDocumentTypes</key>",
    "<key>CFBundleTypeExtensions</key>",
    "<key>CFBundleTypeMIMETypes</key>",
    "<key>LSItemContentTypes</key>",
    "<key>UTExportedTypeDeclarations</key>",
    "<key>UTTypeIdentifier</key>",
    "<key>UTTypeConformsTo</key>",
    "<key>UTTypeTagSpecification</key>",
    "<key>public.filename-extension</key>",
    "<key>public.mime-type</key>",
    "<string>kvpkg</string>",
    "<string>application/vnd.kveria.plugin+gzip</string>",
    "<string>com.kveria.kvpkg</string>",
    "<string>org.gnu.gnu-zip-archive</string>",
  ];
  for (const token of requiredTokens) {
    if (!content.includes(token)) {
      errors.push(`macos_plist: missing expected declaration ${token}`);
    }
  }

  return errors;
}

function validateDistroDryRunTargets(
  renderedByTarget: ReadonlyMap<string, RenderedTemplate>,
  ctx: ReleaseRenderContext,
): string[] {
  const errors: string[] = [];
  for (const spec of buildDistroSmokeSpecs(ctx)) {
    const artifact = renderedByTarget.get(spec.targetName);
    if (artifact === undefined) {
      errors.push(`Missing rendered target '${spec.targetName}'`);
      continue;
    }
    for (const marker of spec.requiredSubstrings) {
      if (!artifact.content.includes(marker)) {
        errors.push(
          `${spec.targetName}: rendered ${artifact.outputFileName} missing expected marker '${marker}'`,
        );
      }
    }
    for (const forbidden of spec.forbiddenSubstrings ?? []) {
      if (artifact.content.includes(forbidden)) {
        errors.push(
          `${spec.targetName}: rendered ${artifact.outputFileName} must not contain '${forbidden}'`,
        );
      }
    }
  }
  return errors;
}

function runOptionalCommand(
  toolPath: string,
  args: readonly string[],
  label: string,
): string | null {
  const proc = Bun.spawnSync([toolPath, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode === 0) {
    return null;
  }
  const stderr = proc.stderr.toString().trim();
  const stdout = proc.stdout.toString().trim();
  const details = stderr || stdout || `exit code ${proc.exitCode}`;
  return `${label} (${toolPath}): ${details}`;
}

function runOptionalHostValidators(
  renderedByTarget: ReadonlyMap<string, RenderedTemplate>,
  repoRoot: string,
): string[] {
  const desktopValidate = Bun.which("desktop-file-validate");
  const xmllint = Bun.which("xmllint");
  const plutil = Bun.which("plutil");
  const nixInstantiate = Bun.which("nix-instantiate");

  if (
    desktopValidate === null &&
    xmllint === null &&
    plutil === null &&
    nixInstantiate === null
  ) {
    return [];
  }

  const errors: string[] = [];
  const tempDir = mkdtempSync(join(tmpdir(), "kveria-packaging-"));

  try {
    const linuxDesktop = renderedByTarget.get("linux_desktop");
    if (desktopValidate !== null && linuxDesktop !== undefined) {
      const desktopPath = join(tempDir, "kveria.desktop");
      writeFileSync(desktopPath, linuxDesktop.content, "utf8");
      const err = runOptionalCommand(
        desktopValidate,
        [desktopPath],
        "linux_desktop host validation failed",
      );
      if (err !== null) {
        errors.push(err);
      }
    }

    const linuxMime = renderedByTarget.get("linux_mime");
    if (xmllint !== null && linuxMime !== undefined) {
      const mimePath = join(tempDir, "kveria-mime.xml");
      writeFileSync(mimePath, linuxMime.content, "utf8");
      const err = runOptionalCommand(
        xmllint,
        ["--noout", mimePath],
        "linux_mime XML host validation failed",
      );
      if (err !== null) {
        errors.push(err);
      }
    }

    const macosPlist = renderedByTarget.get("macos_plist");
    if (macosPlist !== undefined && (xmllint !== null || plutil !== null)) {
      const plistPath = join(tempDir, "Info.plist.kvpkg");
      writeFileSync(plistPath, macosPlist.content, "utf8");
      if (xmllint !== null) {
        const err = runOptionalCommand(
          xmllint,
          ["--noout", plistPath],
          "macos_plist XML host validation failed",
        );
        if (err !== null) {
          errors.push(err);
        }
      }
      if (plutil !== null) {
        const err = runOptionalCommand(
          plutil,
          ["-lint", plistPath],
          "macos_plist plutil validation failed",
        );
        if (err !== null) {
          errors.push(err);
        }
      }
    }

    const nixRendered = renderedByTarget.get("nix");
    if (nixInstantiate !== null && nixRendered !== undefined) {
      const flakePath = join(tempDir, "flake.nix");
      writeFileSync(flakePath, nixRendered.content, "utf8");
      const renderedErr = runOptionalCommand(
        nixInstantiate,
        ["--parse", flakePath],
        "rendered nix flake syntax check failed",
      );
      if (renderedErr !== null) {
        errors.push(renderedErr);
      }

      const rootFlake = resolve(repoRoot, "flake.nix");
      if (existsSync(rootFlake)) {
        const rootErr = runOptionalCommand(
          nixInstantiate,
          ["--parse", rootFlake],
          "root flake.nix syntax check failed",
        );
        if (rootErr !== null) {
          errors.push(rootErr);
        }
      }
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }

  return errors;
}

/**
 * Validates `packaging.toml`, template completeness, multi-OS rendered artifacts
 * (`.desktop`, MIME XML, macOS `Info.plist`, Nix flake, Homebrew, AUR, Deb, RPM,
 * Winget, Flatpak), and optional host CLI validators when present.
 *
 * Time Complexity: O(T * M), where T is template count and M is average template size.
 * Space Complexity: O(T * M).
 *
 * @param repoRoot Repository root directory containing `packaging.toml`.
 * @param options Optional verification controls.
 * @returns List of validation errors (empty when all checks pass).
 */
export function verifyPackagingRepo(
  repoRoot: string,
  options: VerifyPackagingOptions = {},
): string[] {
  const errors: string[] = [];
  const tomlPath = resolve(repoRoot, "packaging.toml");
  if (!existsSync(tomlPath)) {
    return ["Missing packaging.toml"];
  }
  const config = loadPackagingConfig(tomlPath);
  errors.push(...validateRuntimeBaselines(config.runtime));

  for (const requiredTarget of REQUIRED_TARGETS) {
    if (config.targets[requiredTarget] === undefined) {
      errors.push(
        `Missing required target '${requiredTarget}' in packaging.toml`,
      );
    }
  }

  for (const [target, spec] of Object.entries(config.targets)) {
    const templatePath = resolve(repoRoot, spec.template);
    if (!existsSync(templatePath)) {
      errors.push(`Missing template for target ${target}: ${spec.template}`);
    }
  }

  const nixTemplatePath = resolve(repoRoot, "templates/nix/flake.nix.in");
  if (existsSync(nixTemplatePath)) {
    const nixTemplate = readFileSync(nixTemplatePath, "utf8");
    if (nixTemplate.includes("flake-utils")) {
      errors.push("templates/nix/flake.nix.in must not depend on flake-utils");
    }
  }

  const dryRunContext = buildDryRunReleaseContext(
    config,
    options.version ?? DEFAULT_RELEASE_VERSION,
  );

  let rendered: RenderedTemplate[];
  try {
    rendered = renderPackagingTemplates(config, repoRoot, dryRunContext);
    if (rendered.length !== Object.keys(config.targets).length) {
      errors.push("Rendered target count mismatch.");
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
    return errors;
  }

  const renderedByTarget = new Map<string, RenderedTemplate>(
    rendered.map((item) => [item.targetName, item]),
  );

  errors.push(...validateDistroDryRunTargets(renderedByTarget, dryRunContext));

  const linuxDesktop = renderedByTarget.get("linux_desktop");
  if (linuxDesktop !== undefined) {
    errors.push(...validateDesktopEntry(linuxDesktop.content));
  }

  const linuxMime = renderedByTarget.get("linux_mime");
  if (linuxMime !== undefined) {
    errors.push(...validateLinuxMimeXml(linuxMime.content));
  }

  const macosPlist = renderedByTarget.get("macos_plist");
  if (macosPlist !== undefined) {
    errors.push(...validateMacosPlist(macosPlist.content));
  }

  if (options.runHostTools !== false) {
    errors.push(...runOptionalHostValidators(renderedByTarget, repoRoot));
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
  const config = loadPackagingConfig(resolve(repoRoot, "packaging.toml"));
  const targetCount = Object.keys(config.targets).length;
  console.log(
    `Verified packaging.toml and all ${targetCount} multi-OS templates cleanly.`,
  );
}
