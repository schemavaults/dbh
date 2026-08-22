/* global Bun */
import fs from "fs";
import Module from "module";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import {
  probeModuleFile,
  resolvePathAlias,
  type TsconfigPathAliases,
} from "@/utils/tsconfigPathAliases";

/**
 * Scope for applying tsconfig path aliases while dynamically importing
 * migration modules: which aliases to apply, which directory's files (besides
 * the tsconfig's own directory) may use them, and the migration modules that
 * are about to be imported.
 */
export interface TsconfigAliasResolutionScope {
  aliases: TsconfigPathAliases;
  /** The migration directory being validated. */
  migrationDirectory: string;
  /** Absolute paths of the migration modules that will be imported. */
  entryFiles: string[];
}

interface NodeResolveContext {
  parentURL?: string;
  conditions?: string[];
}

interface NodeResolveResult {
  url: string;
  shortCircuit?: boolean;
  format?: string | null;
}

type NodeResolveHook = (
  specifier: string,
  context: NodeResolveContext,
  nextResolve: (
    specifier: string,
    context?: NodeResolveContext,
  ) => NodeResolveResult,
) => NodeResolveResult;

type RegisterHooksFn = (hooks: { resolve: NodeResolveHook }) => unknown;

/**
 * The Node hook stays registered for the process lifetime, so resolution is
 * driven by this mutable scope: null means the hook passes every specifier
 * through untouched.
 */
let activeScope: TsconfigAliasResolutionScope | null = null;
let nodeHooksInstalled = false;

function isInsideDirectory(candidate: string, directory: string): boolean {
  const relativePath = path.relative(directory, candidate);
  return (
    relativePath === "" ||
    (!relativePath.startsWith("..") && !path.isAbsolute(relativePath))
  );
}

/**
 * Aliases only apply to imports made by the consumer project's own files
 * (under the tsconfig's directory or the migration directory), so that a
 * temporarily-active scope can never rewrite imports made by this package or
 * by unrelated dependencies.
 */
function importerIsInScope(
  scope: TsconfigAliasResolutionScope,
  importerPath: string | undefined,
): boolean {
  if (importerPath === undefined) {
    return true;
  }
  return (
    isInsideDirectory(importerPath, path.dirname(scope.aliases.tsconfigPath)) ||
    isInsideDirectory(importerPath, scope.migrationDirectory)
  );
}

const resolveWithActiveScope: NodeResolveHook = (
  specifier,
  context,
  nextResolve,
) => {
  const scope = activeScope;
  if (!scope) {
    return nextResolve(specifier, context);
  }
  const parentURL = context?.parentURL;
  const importerPath =
    typeof parentURL === "string" && parentURL.startsWith("file:")
      ? fileURLToPath(parentURL)
      : undefined;
  if (!importerIsInScope(scope, importerPath)) {
    return nextResolve(specifier, context);
  }

  const aliasTarget = resolvePathAlias(scope.aliases, specifier);
  if (aliasTarget) {
    return { url: pathToFileURL(aliasTarget).href, shortCircuit: true };
  }

  try {
    return nextResolve(specifier, context);
  } catch (error) {
    // Recover bundler-style relative imports (extensionless, or `.js`
    // pointing at a `.ts` source) that tsc accepts but Node's ESM loader
    // rejects, e.g. a migration helper importing `./columns`.
    if (
      importerPath !== undefined &&
      (specifier.startsWith("./") || specifier.startsWith("../"))
    ) {
      const probed = probeModuleFile(
        path.resolve(path.dirname(importerPath), specifier),
      );
      if (probed) {
        return { url: pathToFileURL(probed).href, shortCircuit: true };
      }
    }
    throw error;
  }
};

function getNodeRegisterHooks(): RegisterHooksFn | undefined {
  const registerHooks = (Module as { registerHooks?: RegisterHooksFn })
    .registerHooks;
  return typeof registerHooks === "function" ? registerHooks : undefined;
}

/**
 * Bun has no runtime resolution hook (`module.registerHooks` is unimplemented
 * and runtime `Bun.plugin` onResolve callbacks never fire, as of Bun 1.4),
 * and Bun's built-in tsconfig `paths` support rejects configs that declare
 * `paths` without a `baseUrl` and non-"./" targets — a shape tsc accepts and
 * consumers commonly use. So under Bun the import graph of the migration
 * modules is pre-scanned with Bun.Transpiler, and every alias specifier found
 * is registered as a virtual module that re-exports its resolved target.
 */
const bunVirtualModuleTargets = new Map<string, string>();
const bunRegisteredSpecifiers = new Set<string>();

function bunTranspilerLoader(file: string): "ts" | "tsx" | "js" | "jsx" {
  const ext = path.extname(file);
  if (ext === ".tsx") {
    return "tsx";
  }
  if (ext === ".jsx") {
    return "jsx";
  }
  if (ext === ".ts" || ext === ".mts" || ext === ".cts") {
    return "ts";
  }
  return "js";
}

/**
 * Walks the static import graph from the migration modules, collecting every
 * specifier that resolves through the scope's aliases (including aliases used
 * by transitively imported project files). Dynamic imports with non-literal
 * specifiers cannot be discovered this way; project files reached through
 * relative imports are scanned too.
 */
function collectBunAliasMappings(
  scope: TsconfigAliasResolutionScope,
): Map<string, string> {
  const mappings = new Map<string, string>();
  const queue = [...scope.entryFiles];
  const scanned = new Set<string>();
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (scanned.has(file)) {
      continue;
    }
    scanned.add(file);
    let code: string;
    try {
      code = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    let imports: readonly { path: string }[];
    try {
      imports = new Bun.Transpiler({
        loader: bunTranspilerLoader(file),
      }).scanImports(code);
    } catch {
      continue;
    }
    for (const found of imports) {
      const specifier = found.path;
      const aliasTarget = resolvePathAlias(scope.aliases, specifier);
      if (aliasTarget) {
        if (!mappings.has(specifier)) {
          mappings.set(specifier, aliasTarget);
          queue.push(aliasTarget);
        }
        continue;
      }
      if (specifier.startsWith("./") || specifier.startsWith("../")) {
        const probed = probeModuleFile(
          path.resolve(path.dirname(file), specifier),
        );
        if (probed && importerIsInScope(scope, probed)) {
          queue.push(probed);
        }
      }
    }
  }
  return mappings;
}

function registerBunVirtualAliasModules(
  scope: TsconfigAliasResolutionScope,
): void {
  const mappings = collectBunAliasMappings(scope);
  const newSpecifiers: string[] = [];
  for (const [specifier, target] of mappings) {
    bunVirtualModuleTargets.set(specifier, target);
    if (!bunRegisteredSpecifiers.has(specifier)) {
      bunRegisteredSpecifiers.add(specifier);
      newSpecifiers.push(specifier);
    }
  }
  if (newSpecifiers.length === 0) {
    return;
  }
  Bun.plugin({
    name: "schemavaults-dbh-tsconfig-alias-modules",
    setup(build) {
      for (const specifier of newSpecifiers) {
        build.module(specifier, async () => {
          // Look the target up at import time so a later validation run can
          // repoint a specifier (note: Bun caches a virtual module's exports
          // after its first import, so repointing only affects specifiers
          // that have not been imported yet in this process).
          const target = bunVirtualModuleTargets.get(specifier)!;
          const exports = {
            ...(await import(pathToFileURL(target).href)),
          } as Record<string, unknown>;
          return { exports, loader: "object" };
        });
      }
    },
  });
}

/**
 * Returns true when this runtime can resolve tsconfig path aliases while
 * importing migration modules:
 *
 * - Bun: alias specifiers found in the migration import graph are registered
 *   as virtual modules (see above).
 * - Node.js >= 22.15: `module.registerHooks()` resolves aliases synchronously
 *   in-thread.
 * - Older Node.js has no synchronous resolution hook — aliased imports will
 *   fail there.
 */
export function isTsconfigAliasResolutionSupported(): boolean {
  if (typeof Bun !== "undefined") {
    return true;
  }
  return getNodeRegisterHooks() !== undefined;
}

/**
 * Runs `run()` with tsconfig path alias resolution active for dynamic imports
 * (restoring the previous state afterwards). When `scope` is undefined or the
 * runtime has no resolution hook support, `run()` executes unmodified.
 */
export async function withTsconfigAliasResolution<T>(
  scope: TsconfigAliasResolutionScope | undefined,
  run: () => Promise<T>,
): Promise<T> {
  if (!scope) {
    return run();
  }

  if (typeof Bun !== "undefined") {
    registerBunVirtualAliasModules(scope);
    return run();
  }

  const registerHooks = getNodeRegisterHooks();
  if (!registerHooks) {
    return run();
  }
  if (!nodeHooksInstalled) {
    registerHooks({ resolve: resolveWithActiveScope });
    nodeHooksInstalled = true;
  }
  const previousScope = activeScope;
  activeScope = scope;
  try {
    return await run();
  } finally {
    activeScope = previousScope;
  }
}
