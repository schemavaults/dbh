/* global Bun */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import { validateMigrationDirectory } from "@/utils/validateMigrationDirectory";
import {
  findTsconfigPathAliases,
  loadTsconfigPathAliases,
  resolvePathAlias,
} from "@/utils/tsconfigPathAliases";

const UP_DOWN_MODULE =
  "export async function up(){}\nexport async function down(){}\n";

describe("validateMigrationDirectory", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dbh-validate-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function writeMigration(name: string, contents = UP_DOWN_MODULE): void {
    fs.writeFileSync(path.join(tmpDir, name), contents);
  }

  test("passes for the bundled example migrations", async () => {
    const exampleDir = path.resolve(__dirname, "./example-migrations");
    const result = await validateMigrationDirectory(exampleDir);
    expect(result.ok).toBeTrue();
    expect(result.issues).toBeEmpty();
    expect(result.migrationFiles.length).toBeGreaterThan(0);
  });

  test("passes for a well-formed directory", async () => {
    writeMigration("00000-first.ts");
    writeMigration("00001-second.ts");
    const result = await validateMigrationDirectory(tmpDir);
    expect(result.ok).toBeTrue();
    expect(result.issues).toBeEmpty();
    expect(result.migrationFiles).toEqual([
      "00000-first.ts",
      "00001-second.ts",
    ]);
  });

  test("fails when the directory does not exist", async () => {
    const result = await validateMigrationDirectory(
      path.join(tmpDir, "nope"),
    );
    expect(result.ok).toBeFalse();
    expect(result.issues.some((i) => i.level === "error")).toBeTrue();
  });

  test("fails when the directory is empty", async () => {
    const result = await validateMigrationDirectory(tmpDir);
    expect(result.ok).toBeFalse();
    expect(result.issues[0]?.message).toContain("empty");
  });

  test("fails when a file is not prefixed with a 5-digit number", async () => {
    writeMigration("00000-ok.ts");
    writeMigration("bad-name.ts");
    const result = await validateMigrationDirectory(tmpDir);
    expect(result.ok).toBeFalse();
    expect(
      result.issues.some(
        (i) => i.file === "bad-name.ts" && i.level === "error",
      ),
    ).toBeTrue();
  });

  test("fails for a 6-digit prefix (must be exactly 5 digits)", async () => {
    writeMigration("000001-too-long.ts");
    const result = await validateMigrationDirectory(tmpDir);
    expect(result.ok).toBeFalse();
  });

  test("flags duplicate migration numbers as an error by default", async () => {
    writeMigration("00040-a.ts");
    writeMigration("00040-b.ts");
    const result = await validateMigrationDirectory(tmpDir);
    expect(result.ok).toBeFalse();
    const dupIssue = result.issues.find((i) =>
      i.message.includes("Duplicate migration number"),
    );
    expect(dupIssue).toBeDefined();
    expect(dupIssue?.level).toBe("error");
  });

  test("can downgrade duplicate migration numbers to warnings", async () => {
    writeMigration("00040-a.ts");
    writeMigration("00040-b.ts");
    const result = await validateMigrationDirectory(tmpDir, {
      duplicatesAsWarnings: true,
    });
    expect(result.ok).toBeTrue();
    const dupIssue = result.issues.find((i) =>
      i.message.includes("Duplicate migration number"),
    );
    expect(dupIssue?.level).toBe("warning");
  });

  test("fails when a module is missing up()", async () => {
    writeMigration("00000-x.ts", "export async function down(){}\n");
    const result = await validateMigrationDirectory(tmpDir);
    expect(result.ok).toBeFalse();
    expect(result.issues.some((i) => i.message.includes("up()"))).toBeTrue();
  });

  test("fails when a module is missing down()", async () => {
    writeMigration("00000-x.ts", "export async function up(){}\n");
    const result = await validateMigrationDirectory(tmpDir);
    expect(result.ok).toBeFalse();
    expect(result.issues.some((i) => i.message.includes("down()"))).toBeTrue();
  });

  test("ignores .d.ts declaration files and dotfiles", async () => {
    writeMigration("00000-first.ts");
    writeMigration("types.d.ts", "export type Foo = string;\n");
    writeMigration(".gitkeep", "");
    const result = await validateMigrationDirectory(tmpDir);
    expect(result.ok).toBeTrue();
    expect(result.migrationFiles).toEqual(["00000-first.ts"]);
  });
});

const fixtureProjectDir = path.resolve(__dirname, "./fixtures/alias-project");
const fixtureMigrationsDir = path.join(fixtureProjectDir, "migrations");
const fixtureTsconfigPath = path.join(fixtureProjectDir, "tsconfig.json");

describe("validateMigrationDirectory with tsconfig path aliases", () => {
  test("resolves aliased imports using the discovered tsconfig", async () => {
    const result = await validateMigrationDirectory(fixtureMigrationsDir);
    expect(result.issues).toBeEmpty();
    expect(result.ok).toBeTrue();
    expect(result.migrationFiles).toEqual([
      "00000-initial-schema.ts",
      "00001-uses-helpers.ts",
    ]);
    expect(result.tsconfigPath).toBe(fixtureTsconfigPath);
  });

  test("resolves aliases from a tsconfig without baseUrl (paths relative to the config file)", async () => {
    // This tsconfig shape is rejected by Bun's built-in paths support, so it
    // proves the validator's own alias resolution on every runtime,
    // including transitive alias imports reached through relative imports.
    const nobaseMigrationsDir = path.resolve(
      __dirname,
      "./fixtures/nobase-project/migrations",
    );
    const result = await validateMigrationDirectory(nobaseMigrationsDir);
    expect(result.issues).toBeEmpty();
    expect(result.ok).toBeTrue();
    expect(result.tsconfigPath).toBe(
      path.resolve(__dirname, "./fixtures/nobase-project/tsconfig.json"),
    );
  });

  test("accepts an explicit tsconfigPath option", async () => {
    const result = await validateMigrationDirectory(fixtureMigrationsDir, {
      tsconfigPath: fixtureTsconfigPath,
    });
    expect(result.ok).toBeTrue();
    expect(result.tsconfigPath).toBe(fixtureTsconfigPath);
  });

  test("reports an error for an explicit tsconfigPath that cannot be loaded", async () => {
    const result = await validateMigrationDirectory(fixtureMigrationsDir, {
      tsconfigPath: path.join(fixtureProjectDir, "does-not-exist.json"),
    });
    expect(result.ok).toBeFalse();
    expect(
      result.issues.some(
        (i) => i.level === "error" && i.message.includes("Failed to load tsconfig"),
      ),
    ).toBeTrue();
  });

  test("hints about tsconfig aliases when an unresolvable bare import fails and no tsconfig was found", async () => {
    const isolatedDir = fs.mkdtempSync(path.join(os.tmpdir(), "dbh-alias-"));
    try {
      fs.writeFileSync(
        path.join(isolatedDir, "00000-broken.ts"),
        'import { sql } from "$no-such-alias/sql";\nexport async function up(){ void sql; }\nexport async function down(){}\n',
      );
      const result = await validateMigrationDirectory(isolatedDir);
      expect(result.ok).toBeFalse();
      const importIssue = result.issues.find((i) =>
        i.message.includes("Failed to import migration module"),
      );
      expect(importIssue).toBeDefined();
      if (result.tsconfigPath === undefined) {
        expect(importIssue!.message).toContain("--tsconfig");
      }
    } finally {
      fs.rmSync(isolatedDir, { recursive: true, force: true });
    }
  });
});

describe("tsconfigPathAliases", () => {
  test("parses JSONC (comments + trailing commas) and resolves baseUrl", () => {
    const aliases = loadTsconfigPathAliases(fixtureTsconfigPath);
    expect(aliases).toBeDefined();
    expect(aliases!.tsconfigPath).toBe(fixtureTsconfigPath);
    expect(aliases!.absoluteBaseUrl).toBe(fixtureProjectDir);
    expect(Object.keys(aliases!.paths)).toEqual(["$fixture/sql", "$fixture/*"]);
  });

  test("returns undefined for a tsconfig without paths", () => {
    const noPathsDir = fs.mkdtempSync(path.join(os.tmpdir(), "dbh-nopaths-"));
    try {
      const tsconfig = path.join(noPathsDir, "tsconfig.json");
      fs.writeFileSync(tsconfig, '{ "compilerOptions": { "strict": true } }\n');
      expect(loadTsconfigPathAliases(tsconfig)).toBeUndefined();
    } finally {
      fs.rmSync(noPathsDir, { recursive: true, force: true });
    }
  });

  test("inherits paths and baseUrl through an extends chain", () => {
    const chainDir = path.resolve(__dirname, "./fixtures/extends-chain");
    const aliases = loadTsconfigPathAliases(
      path.join(chainDir, "tsconfig.json"),
    );
    expect(aliases).toBeDefined();
    expect(aliases!.paths).toEqual({ "#chain/*": ["./modules/*"] });
    expect(aliases!.absoluteBaseUrl).toBe(path.join(chainDir, "base-root"));
  });

  test("resolves an exact alias to an existing file", () => {
    const aliases = loadTsconfigPathAliases(fixtureTsconfigPath)!;
    expect(resolvePathAlias(aliases, "$fixture/sql")).toBe(
      path.join(fixtureProjectDir, "src/db/sql.ts"),
    );
  });

  test("resolves a wildcard alias with extension probing", () => {
    const aliases = loadTsconfigPathAliases(fixtureTsconfigPath)!;
    expect(resolvePathAlias(aliases, "$fixture/helpers/tableName")).toBe(
      path.join(fixtureProjectDir, "src/helpers/tableName.ts"),
    );
  });

  test("leaves relative, absolute, and unmatched specifiers alone", () => {
    const aliases = loadTsconfigPathAliases(fixtureTsconfigPath)!;
    expect(resolvePathAlias(aliases, "./local")).toBeUndefined();
    expect(resolvePathAlias(aliases, "kysely")).toBeUndefined();
    expect(resolvePathAlias(aliases, "node:path")).toBeUndefined();
    expect(
      resolvePathAlias(aliases, path.join(fixtureProjectDir, "src/db/sql.ts")),
    ).toBeUndefined();
  });

  test("discovers the nearest tsconfig declaring paths by walking up", () => {
    const aliases = findTsconfigPathAliases(fixtureMigrationsDir);
    expect(aliases).toBeDefined();
    expect(aliases!.tsconfigPath).toBe(fixtureTsconfigPath);
  });
});

/**
 * Node.js is the runtime the published CLI actually runs on (its bin has a
 * `#!/usr/bin/env node` shebang, which bunx/npx respect), so alias resolution
 * must be proven under Node — Bun resolves tsconfig paths natively, Node does
 * not. Requires a Node version with `module.registerHooks` and default type
 * stripping (>= 22.18, or >= 23.6).
 */
function detectSuitableNode(): boolean {
  try {
    const proc = Bun.spawnSync(["node", "--version"]);
    const versionMatch = /v(\d+)\.(\d+)\./.exec(proc.stdout.toString());
    if (!versionMatch) {
      return false;
    }
    const major = Number(versionMatch[1]);
    const minor = Number(versionMatch[2]);
    if (major === 22) {
      return minor >= 18;
    }
    if (major === 23) {
      return minor >= 6;
    }
    return major > 23;
  } catch {
    return false;
  }
}

const hasSuitableNode = detectSuitableNode();

describe("validate-migration-directory CLI on Node.js", () => {
  test.skipIf(!hasSuitableNode)(
    "resolves tsconfig path aliases when the bundled CLI runs under node",
    async () => {
      const repoRoot = path.resolve(__dirname, "../..");
      const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "dbh-node-cli-"));
      try {
        // Bundle the CLI the same way `build:cli` does (minification skipped
        // for speed) so `node` can run it without the repo's @/ aliases.
        const pkgDir = path.join(workDir, "pkg");
        const distCliDir = path.join(pkgDir, "dist-cli");
        const buildProc = Bun.spawnSync(
          [
            "bun",
            "build",
            path.join(repoRoot, "src/cli.ts"),
            "--outdir",
            distCliDir,
            "--format",
            "esm",
            "--target",
            "node",
          ],
          { cwd: repoRoot },
        );
        expect(buildProc.exitCode).toBe(0);
        // The CLI resolves its version from ../package.json at runtime.
        fs.copyFileSync(
          path.join(repoRoot, "package.json"),
          path.join(pkgDir, "package.json"),
        );

        // A consumer project shaped like the reported bug: migrations import
        // "@/sql", aliased in the project's tsconfig.json.
        const projectDir = path.join(workDir, "consumer");
        const migrationsDir = path.join(
          projectDir,
          "src/lib/server/db/migrations",
        );
        fs.mkdirSync(migrationsDir, { recursive: true });
        fs.writeFileSync(
          path.join(projectDir, "tsconfig.json"),
          JSON.stringify({
            compilerOptions: {
              paths: {
                "@/sql": ["src/lib/server/db/sql.ts"],
                "@/*": ["src/*"],
              },
            },
          }),
        );
        fs.writeFileSync(
          path.join(projectDir, "src/lib/server/db/sql.ts"),
          "export function sql(strings: TemplateStringsArray, ..._values: unknown[]): string {\n  return strings.join(\"?\");\n}\n",
        );
        fs.writeFileSync(
          path.join(migrationsDir, "00000-initial-schema.ts"),
          'import { sql } from "@/sql";\n\nexport async function up(): Promise<void> {\n  void sql`SELECT 1;`;\n}\n\nexport async function down(): Promise<void> {}\n',
        );

        const cliProc = Bun.spawnSync(
          [
            "node",
            path.join(distCliDir, "cli.js"),
            "validate-migration-directory",
            migrationsDir,
          ],
          { cwd: projectDir },
        );
        const stdout = cliProc.stdout.toString();
        const stderr = cliProc.stderr.toString();
        expect(`${stdout}\n${stderr}`).not.toContain("[ERROR]");
        expect(cliProc.exitCode).toBe(0);
        expect(stdout).toContain("Using tsconfig path aliases from:");
        expect(stdout).toContain("✓ Migration directory is valid");
      } finally {
        fs.rmSync(workDir, { recursive: true, force: true });
      }
    },
    60000,
  );
});
