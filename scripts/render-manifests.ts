import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/** Subset of parsed `packaging.toml` needed by manifest renderers. */
export interface PackagingConfig {
  readonly package: {
    readonly name: string;
    readonly upstream_repo: string;
    readonly homepage?: string;
    readonly binary_license: string;
    readonly recipe_license: string;
  };
  readonly runtime: {
    readonly electron: string;
    readonly nodejs: string;
    readonly bun: string;
  };
  readonly targets: Readonly<
    Record<string, { readonly template: string; readonly output: string }>
  >;
}

/** Parameter substitution dictionary for rendering distro manifests. */
export interface ReleaseRenderContext {
  readonly version: string;
  readonly electronVersion: string;
  readonly nodeVersion: string;
  readonly debArch: string;
  readonly sourceTarballUrl: string;
  readonly sourceSha256: string;
  readonly linuxX64TarballUrl: string;
  readonly linuxX64Sha256: string;
  readonly linuxArm64TarballUrl: string;
  readonly linuxArm64Sha256: string;
  readonly darwinDmgUrl: string;
  readonly darwinArm64Sha256: string;
  readonly darwinX64Sha256: string;
  readonly winX64Url: string;
  readonly winX64Sha256: string;
}

/** Rendered recipe artifact returned by `renderPackagingTemplates`. */
export interface RenderedTemplate {
  readonly targetName: string;
  readonly outputFileName: string;
  readonly content: string;
}

const UNRESOLVED_TOKEN_PATTERN = /@[A-Z0-9_]+@|\{\{[A-Za-z0-9_. -]+\}\}/g;

/**
 * Parses `packaging.toml` using Bun's native TOML parser.
 *
 * @param tomlPath Absolute path to `packaging.toml`.
 * @returns Typed `PackagingConfig`.
 */
export function loadPackagingConfig(tomlPath: string): PackagingConfig {
  return Bun.TOML.parse(readFileSync(tomlPath, "utf8")) as PackagingConfig;
}

/**
 * Scans rendered content for unresolved `@TOKEN@` or `{{TOKEN}}` placeholders.
 *
 * Time Complexity: O(M), where M is the content length.
 * Space Complexity: O(K), where K is the number of matched tokens.
 *
 * @param content Rendered template string to inspect.
 * @returns Array of unresolved placeholder tokens found in `content`.
 */
export function findUnresolvedTokens(content: string): string[] {
  return content.match(UNRESOLVED_TOKEN_PATTERN) ?? [];
}

function buildReplacements(
  ctx: ReleaseRenderContext,
): Readonly<Record<string, string>> {
  return {
    "@VERSION@": ctx.version,
    "@ELECTRON_VERSION@": ctx.electronVersion,
    "@NODE_VERSION@": ctx.nodeVersion,
    "@DEB_ARCH@": ctx.debArch,
    "@SOURCE_TARBALL_URL@": ctx.sourceTarballUrl,
    "@SOURCE_SHA256@": ctx.sourceSha256,
    "@LINUX_X64_TARBALL_URL@": ctx.linuxX64TarballUrl,
    "@LINUX_X64_SHA256@": ctx.linuxX64Sha256,
    "@LINUX_ARM64_TARBALL_URL@": ctx.linuxArm64TarballUrl,
    "@LINUX_ARM64_SHA256@": ctx.linuxArm64Sha256,
    "@DARWIN_DMG_URL@": ctx.darwinDmgUrl,
    "@DARWIN_ARM64_SHA256@": ctx.darwinArm64Sha256,
    "@DARWIN_X64_SHA256@": ctx.darwinX64Sha256,
    "@WIN_X64_URL@": ctx.winX64Url,
    "@WIN_X64_SHA256@": ctx.winX64Sha256,
  };
}

/**
 * Renders a single packaging template string and rejects unresolved tokens.
 *
 * Time Complexity: O(M), where M is the template string length.
 * Space Complexity: O(M).
 *
 * @param targetName Logical target identifier from `packaging.toml`.
 * @param rawTemplate Raw template contents containing `@PLACEHOLDER@` tokens.
 * @param outputFileName Output artifact filename declared for the target.
 * @param ctx Version and checksum substitutions.
 * @returns Rendered artifact descriptor.
 * @throws {Error} When an unresolved `@TOKEN@` or `{{TOKEN}}` remains after rendering.
 */
export function renderTemplateContent(
  targetName: string,
  rawTemplate: string,
  outputFileName: string,
  ctx: ReleaseRenderContext,
): RenderedTemplate {
  let content = rawTemplate;
  for (const [token, value] of Object.entries(buildReplacements(ctx))) {
    content = content.replaceAll(token, value);
  }
  const leftover = findUnresolvedTokens(content);
  if (leftover.length > 0) {
    throw new Error(
      `Target ${targetName} contains unresolved tokens: ${leftover.join(", ")}`,
    );
  }
  return {
    targetName,
    outputFileName,
    content,
  };
}

/**
 * Renders every packaging recipe template listed in `config.targets` and rejects
 * any template that still contains unresolved `@PLACEHOLDER@` or `{{...}}` tokens.
 *
 * Time Complexity: O(T * M), where T is template count and M is average template size.
 * Space Complexity: O(T * M).
 *
 * @param config Parsed `packaging.toml`.
 * @param repoRoot Repository root directory containing `templates/`.
 * @param ctx Version and checksum substitutions.
 * @returns All rendered target files.
 * @throws {Error} When an unresolved placeholder remains after rendering.
 */
export function renderPackagingTemplates(
  config: PackagingConfig,
  repoRoot: string,
  ctx: ReleaseRenderContext,
): RenderedTemplate[] {
  const rendered: RenderedTemplate[] = [];
  for (const [targetName, spec] of Object.entries(config.targets)) {
    const raw = readFileSync(resolve(repoRoot, spec.template), "utf8");
    rendered.push(renderTemplateContent(targetName, raw, spec.output, ctx));
  }
  return rendered;
}
