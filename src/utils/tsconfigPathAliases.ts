import fs from "fs";
import path from "path";
import { createRequire } from "module";

/**
 * The subset of a resolved tsconfig.json needed to resolve
 * `compilerOptions.paths` import aliases (e.g. `@/sql` -> `src/sql.ts`).
 */
export interface TsconfigPathAliases {
  /** Absolute path of the tsconfig.json the aliases were loaded from. */
  tsconfigPath: string;
  /**
   * Absolute directory that alias targets are resolved against: the resolved
   * `baseUrl`, or (per TypeScript 4.1+ behavior when `baseUrl` is omitted)
   * the directory of the config file that declared `paths`.
   */
  absoluteBaseUrl: string;
  /** The `compilerOptions.paths` mapping (pattern -> substitution targets). */
  paths: Record<string, string[]>;
}

/**
 * Extensions probed when an alias target does not point at an existing file
 * verbatim. Ordered to prefer TypeScript sources, matching how tsc and
 * bundlers resolve extensionless specifiers.
 */
const RESOLVABLE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
  ".json",
] as const;

/**
 * TypeScript's ESM style allows importing a `.ts` source via its emitted
 * `.js` name (e.g. `@/sql.js` -> `sql.ts`), so probe those swaps too.
 */
const JS_TO_TS_EXTENSIONS: Record<string, readonly string[]> = {
  ".js": [".ts", ".tsx"],
  ".mjs": [".mts"],
  ".cjs": [".cts"],
};

/** Replaces `//` and enclosed `/* *\/` comments with whitespace, preserving string contents. */
function stripJsonComments(text: string): string {
  let out = "";
  let i = 0;
  let inString = false;
  while (i < text.length) {
    const ch = text[i]!;
    if (inString) {
      out += ch;
      if (ch === "\\" && i + 1 < text.length) {
        out += text[i + 1];
        i += 2;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      i++;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") {
        i++;
      }
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) {
        i++;
      }
      i += 2;
      out += " ";
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** Removes commas that directly precede a closing `}` or `]`, preserving string contents. */
function removeTrailingCommas(text: string): string {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      out += ch;
      if (ch === "\\" && i + 1 < text.length) {
        out += text[i + 1];
        i++;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j]!)) {
        j++;
      }
      if (text[j] === "}" || text[j] === "]") {
        continue;
      }
    }
    out += ch;
  }
  return out;
}

/**
 * Parses a JSONC file (tsconfig.json allows comments and trailing commas).
 * Throws on unreadable or unparsable input.
 */
export function parseJsoncFile(filePath: string): unknown {
  const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
  return JSON.parse(removeTrailingCommas(stripJsonComments(raw)));
}

function fileExists(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function directoryExists(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

/** Resolves an `extends` specifier to an absolute config file path, or undefined. */
function resolveExtendsTarget(
  specifier: string,
  fromDir: string,
): string | undefined {
  if (specifier.startsWith(".") || path.isAbsolute(specifier)) {
    const base = path.resolve(fromDir, specifier);
    for (const candidate of [
      base,
      `${base}.json`,
      path.join(base, "tsconfig.json"),
    ]) {
      if (fileExists(candidate)) {
        return candidate;
      }
    }
    return undefined;
  }
  // Bare specifier (e.g. "@tsconfig/node22/tsconfig.json") — resolve like Node.
  const requireFrom = createRequire(
    path.join(fromDir, "__dbh_tsconfig_resolve__.cjs"),
  );
  for (const candidate of [
    specifier,
    `${specifier}.json`,
    `${specifier}/tsconfig.json`,
  ]) {
    try {
      return requireFrom.resolve(candidate);
    } catch {
      // try the next candidate form
    }
  }
  return undefined;
}

interface ResolvedPathsCompilerOptions {
  /** Absolute resolved `baseUrl`, if any config in the chain declared one. */
  baseUrl?: string;
  paths?: Record<string, unknown>;
  /** Directory of the config file that declared `paths`. */
  pathsBase?: string;
}

/**
 * Loads `baseUrl`/`paths` from a tsconfig file, following `extends` chains
 * (string or array). Child values override parent values; `baseUrl` is
 * resolved relative to the config file that declares it.
 */
function loadPathsCompilerOptions(
  configPath: string,
  seen: Set<string>,
): ResolvedPathsCompilerOptions {
  const resolved = path.resolve(configPath);
  if (seen.has(resolved)) {
    return {};
  }
  seen.add(resolved);

  const config = parseJsoncFile(resolved) as {
    extends?: unknown;
    compilerOptions?: {
      baseUrl?: unknown;
      paths?: unknown;
    };
  };
  const configDir = path.dirname(resolved);
  const merged: ResolvedPathsCompilerOptions = {};

  const extendsList =
    typeof config.extends === "string"
      ? [config.extends]
      : Array.isArray(config.extends)
        ? config.extends
        : [];
  for (const parentSpecifier of extendsList) {
    if (typeof parentSpecifier !== "string") {
      continue;
    }
    const parentPath = resolveExtendsTarget(parentSpecifier, configDir);
    if (!parentPath) {
      continue;
    }
    try {
      const parent = loadPathsCompilerOptions(parentPath, seen);
      if (parent.baseUrl) {
        merged.baseUrl = parent.baseUrl;
      }
      if (parent.paths) {
        merged.paths = parent.paths;
        merged.pathsBase = parent.pathsBase;
      }
    } catch {
      // Best-effort: an unreadable extended config just contributes nothing.
    }
  }

  const compilerOptions = config.compilerOptions;
  if (compilerOptions && typeof compilerOptions === "object") {
    if (typeof compilerOptions.baseUrl === "string") {
      merged.baseUrl = path.resolve(configDir, compilerOptions.baseUrl);
    }
    if (
      compilerOptions.paths &&
      typeof compilerOptions.paths === "object" &&
      !Array.isArray(compilerOptions.paths)
    ) {
      merged.paths = compilerOptions.paths as Record<string, unknown>;
      merged.pathsBase = configDir;
    }
  }
  return merged;
}

/**
 * Loads the `compilerOptions.paths` aliases declared by (or inherited into) a
 * tsconfig.json file. Returns undefined when the config declares no usable
 * aliases. Throws when the file cannot be read or parsed.
 */
export function loadTsconfigPathAliases(
  tsconfigPath: string,
): TsconfigPathAliases | undefined {
  const resolved = path.resolve(tsconfigPath);
  const options = loadPathsCompilerOptions(resolved, new Set());
  if (!options.paths) {
    return undefined;
  }
  const paths: Record<string, string[]> = {};
  for (const [pattern, targets] of Object.entries(options.paths)) {
    if (!Array.isArray(targets)) {
      continue;
    }
    const stringTargets = targets.filter(
      (target): target is string => typeof target === "string",
    );
    if (stringTargets.length > 0) {
      paths[pattern] = stringTargets;
    }
  }
  if (Object.keys(paths).length === 0) {
    return undefined;
  }
  return {
    tsconfigPath: resolved,
    absoluteBaseUrl:
      options.baseUrl ?? options.pathsBase ?? path.dirname(resolved),
    paths,
  };
}

/**
 * Walks up from `startDir` looking for a tsconfig.json that declares
 * `compilerOptions.paths` aliases (directly or via `extends`). A tsconfig
 * without aliases (or one that fails to parse) is skipped and the walk
 * continues upward. Returns undefined when none is found.
 */
export function findTsconfigPathAliases(
  startDir: string,
): TsconfigPathAliases | undefined {
  let dir = path.resolve(startDir);
  for (;;) {
    const candidate = path.join(dir, "tsconfig.json");
    if (fileExists(candidate)) {
      try {
        const aliases = loadTsconfigPathAliases(candidate);
        if (aliases) {
          return aliases;
        }
      } catch {
        // Unparsable tsconfig — keep walking up.
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return undefined;
    }
    dir = parent;
  }
}

/**
 * Probes an alias-substituted target path for an existing module file,
 * mirroring how tsc/bundlers complete extensionless targets: the exact path,
 * `.js`->`.ts` swaps, appended extensions, then directory `index.*` files.
 */
export function probeModuleFile(candidate: string): string | undefined {
  if (fileExists(candidate)) {
    return candidate;
  }
  const ext = path.extname(candidate);
  for (const tsExt of JS_TO_TS_EXTENSIONS[ext] ?? []) {
    const swapped = candidate.slice(0, -ext.length) + tsExt;
    if (fileExists(swapped)) {
      return swapped;
    }
  }
  for (const probeExt of RESOLVABLE_EXTENSIONS) {
    if (fileExists(candidate + probeExt)) {
      return candidate + probeExt;
    }
  }
  if (directoryExists(candidate)) {
    for (const probeExt of RESOLVABLE_EXTENSIONS) {
      const indexFile = path.join(candidate, `index${probeExt}`);
      if (fileExists(indexFile)) {
        return indexFile;
      }
    }
  }
  return undefined;
}

/**
 * Resolves an import specifier through `compilerOptions.paths`, returning the
 * absolute path of an existing file, or undefined when no pattern matches (or
 * no substitution points at an existing file). Pattern selection follows
 * TypeScript: an exact pattern wins, otherwise the wildcard pattern with the
 * longest matching prefix.
 */
export function resolvePathAlias(
  aliases: TsconfigPathAliases,
  specifier: string,
): string | undefined {
  if (
    specifier.length === 0 ||
    specifier.startsWith(".") ||
    specifier.startsWith("node:") ||
    specifier.includes("://") ||
    path.isAbsolute(specifier)
  ) {
    return undefined;
  }

  let bestPattern: string | undefined;
  let bestWildcard: string | undefined;
  let bestPrefixLength = -1;
  for (const pattern of Object.keys(aliases.paths)) {
    const starIndex = pattern.indexOf("*");
    if (starIndex === -1) {
      if (pattern === specifier) {
        bestPattern = pattern;
        bestWildcard = undefined;
        bestPrefixLength = Number.MAX_SAFE_INTEGER;
      }
      continue;
    }
    const prefix = pattern.slice(0, starIndex);
    const suffix = pattern.slice(starIndex + 1);
    if (
      specifier.length >= prefix.length + suffix.length &&
      specifier.startsWith(prefix) &&
      specifier.endsWith(suffix) &&
      prefix.length > bestPrefixLength
    ) {
      bestPattern = pattern;
      bestWildcard = specifier.slice(
        prefix.length,
        specifier.length - suffix.length,
      );
      bestPrefixLength = prefix.length;
    }
  }
  if (bestPattern === undefined) {
    return undefined;
  }

  for (const target of aliases.paths[bestPattern]!) {
    const substituted =
      bestWildcard === undefined ? target : target.replace("*", bestWildcard);
    const probed = probeModuleFile(
      path.resolve(aliases.absoluteBaseUrl, substituted),
    );
    if (probed) {
      return probed;
    }
  }
  return undefined;
}
