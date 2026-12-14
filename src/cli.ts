import { Command } from "commander";
import path from "path";
import { fileURLToPath } from "url";
import { createRequire } from "module";
import { execSync, spawn } from "child_process";
import createDbh from "@/create-dbh";
import { DatabaseTlsConfigurationError } from "@/errors/DatabaseTlsConfigurationError";
import {
  MissingDatabaseCredentialsError,
  POSTGRES_CREDENTIAL_COMPONENT_KEYS,
  REQUIRED_POSTGRES_CREDENTIAL_KEYS,
} from "@/errors/MissingDatabaseCredentialsError";
import { migrate, reverse } from "@/migrate";
import type { IDatabaseHandler } from "@/types/IDatabaseHandler";
import { POSTGRES_TLS_MODES } from "@/types/PostgresTlsConfig";
import type { SchemaVaultsAppEnvironment } from "@/types/SchemaVaultsAppEnvironment";
import {
  isValidDbhAdapterType,
  SCHEMAVAULTS_DBH_ADAPTER_TYPES,
  type SchemaVaultsDbhAdapterType,
} from "@/types/SchemaVaultsDbhAdapterType";
import getDbhAdapterTypeFromEnv from "@/utils/getDbhAdapterTypeFromEnv";
import { loadEnvFile } from "@/utils/loadEnvFile";
import { validateMigrationDirectory } from "@/utils/validateMigrationDirectory";

const require = createRequire(import.meta.url);
const { version } = require("../package.json") as { version: string };
if (typeof version !== "string") {
  throw new TypeError(
    "Failed to resolve 'version' from @schemavaults/dbh package.json file!",
  );
}

const dbhCli = new Command();

dbhCli
  .name("dbh")
  .description("@schemavaults/dbh CLI — database migration tools")
  .version(version);

const ADAPTER_OPTION_DESCRIPTION = `Database adapter to use (${SCHEMAVAULTS_DBH_ADAPTER_TYPES.join("|")}); falls back to the SCHEMAVAULTS_DBH_ADAPTER environment variable, then to 'postgres-neon-proxy'`;

/**
 * Resolve which adapter the CLI should use, in order of precedence:
 * explicit `--adapter` flag > `SCHEMAVAULTS_DBH_ADAPTER` env var >
 * `'postgres-neon-proxy'` (the historical CLI default).
 *
 * Must be called after `--env-file` has been loaded so the env var can come
 * from the env file. Exits the process on an invalid flag or env var value.
 */
function resolveCliAdapterType(
  adapterFlag: string | undefined,
): SchemaVaultsDbhAdapterType {
  if (typeof adapterFlag === "string") {
    if (!isValidDbhAdapterType(adapterFlag)) {
      console.error(
        `Invalid --adapter value '${adapterFlag}'! Expected one of: ${SCHEMAVAULTS_DBH_ADAPTER_TYPES.join(", ")}`,
      );
      process.exit(1);
    }
    return adapterFlag;
  }
  let adapterFromEnv: SchemaVaultsDbhAdapterType | undefined;
  try {
    adapterFromEnv = getDbhAdapterTypeFromEnv();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
  return adapterFromEnv ?? "postgres-neon-proxy";
}

/**
 * Load an env file for a CLI command, exiting with a clean error message
 * (instead of an unhandled stack trace) if it cannot be read.
 */
function loadCliEnvFileOrExit(envFilePath: string): void {
  try {
    loadEnvFile(envFilePath);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

/**
 * Construct the database adapter for a CLI command. On failure, print a
 * clean, actionable error message (no stack trace) and exit. When required
 * environment variables are missing, every missing variable is listed along
 * with how to provide it.
 */
async function createCliDbhOrExit(
  adapterType: SchemaVaultsDbhAdapterType,
  opts: {
    environment: SchemaVaultsAppEnvironment;
    wsProxyUrl?: string;
  },
  envFilePath: string | undefined,
): Promise<IDatabaseHandler<object>> {
  try {
    return await createDbh<object>(adapterType, opts);
  } catch (error) {
    if (error instanceof MissingDatabaseCredentialsError) {
      const status = (key: (typeof REQUIRED_POSTGRES_CREDENTIAL_KEYS)[number]) =>
        error.missing.includes(key) ? "(missing)" : "(set)";
      console.error(`Error: ${error.message}`);
      console.error("");
      console.error(
        "Database credentials can be provided in either of two ways:",
      );
      console.error("");
      console.error("  Option 1 — a full connection string:");
      console.error(
        `    POSTGRES_URL             ${status("POSTGRES_URL")}  e.g. postgresql://user:password@host:5432/database`,
      );
      console.error("");
      console.error("  Option 2 — individual variables:");
      for (const key of POSTGRES_CREDENTIAL_COMPONENT_KEYS) {
        console.error(`    ${key.padEnd(25)}${status(key)}`);
      }
      console.error("");
      console.error("  Optional:");
      console.error(
        "    POSTGRES_PORT            (defaults to the port in POSTGRES_URL, or 5432)",
      );
      console.error("    POSTGRES_URL_NON_POOLING");
      console.error(
        "    POSTGRES_TLS_MODE, POSTGRES_CA_CERTIFICATES, POSTGRES_CLIENT_CERTIFICATE, POSTGRES_CLIENT_KEY",
      );
      console.error("");
      if (envFilePath) {
        console.error(
          `Add the missing variable(s) to '${envFilePath}' or set them in your environment, then retry.`,
        );
      } else {
        console.error(
          "Set them in your environment, or load them from a file with '--env-file <path>', then retry.",
        );
      }
    } else if (error instanceof DatabaseTlsConfigurationError) {
      console.error(`Error: ${error.message}`);
      console.error("");
      console.error("TLS is configured with these optional variables:");
      console.error(
        `    POSTGRES_TLS_MODE            ${POSTGRES_TLS_MODES.join(" | ")} (default: verify-full when a certificate is set)`,
      );
      console.error(
        "    POSTGRES_CA_CERTIFICATES     trusted CA certificate(s)",
      );
      console.error(
        "    POSTGRES_CLIENT_CERTIFICATE  client certificate, for mutual TLS (with POSTGRES_CLIENT_KEY)",
      );
      console.error(
        "    POSTGRES_CLIENT_KEY          unencrypted client private key, for mutual TLS",
      );
      console.error(
        "Certificates and keys may be PEM text (newlines may be escaped as \\n), base64-encoded PEM, or a path to a PEM file.",
      );
      if (error.setting === "webSocketConstructor") {
        console.error("");
        console.error(
          "Hint: run the CLI under Bun (e.g. 'bunx --bun @schemavaults/dbh ...'), or use '--adapter postgres'.",
        );
      }
    } else {
      console.error(
        `Failed to initialize the '${adapterType}' database adapter:`,
      );
      console.error(error instanceof Error ? error.message : String(error));
    }
    process.exit(1);
  }
}

dbhCli
  .command("migrate")
  .description(
    "Run database migrations forward (to latest or a specific version)",
  )
  .argument("<folder>", "Path to the migration folder")
  .argument("[version]", "Target migration version (defaults to latest)")
  .requiredOption(
    "-e, --environment <environment>",
    "App environment (development|test|staging|production)",
  )
  .option("-a, --adapter <adapter>", ADAPTER_OPTION_DESCRIPTION)
  .option("--ws-proxy-url <url>", "Custom WebSocket proxy URL")
  .option("--env-file <path>", "Path to env file to load (e.g. .env)")
  .action(
    async (
      folder: string,
      version: string | undefined,
      opts: {
        environment: string;
        adapter?: string;
        wsProxyUrl?: string;
        envFile?: string;
      },
    ) => {
      if (opts.envFile) {
        loadCliEnvFileOrExit(opts.envFile);
      }

      const adapterType = resolveCliAdapterType(opts.adapter);
      if (adapterType !== "postgres-neon-proxy" && opts.wsProxyUrl) {
        console.warn(
          `Warning: --ws-proxy-url is only used by the 'postgres-neon-proxy' adapter and will be ignored by '${adapterType}'.`,
        );
      }

      const resolvedFolder = path.resolve(folder);
      const adapter = await createCliDbhOrExit(
        adapterType,
        {
          environment: opts.environment as SchemaVaultsAppEnvironment,
          wsProxyUrl: opts.wsProxyUrl,
        },
        opts.envFile,
      );

      try {
        const results = await migrate({
          db: adapter.db,
          migrationFolder: resolvedFolder,
          version,
        });

        for (const r of results) {
          console.log(`[${r.direction}] ${r.migrationName}: ${r.status}`);
        }

        if (results.length === 0) {
          console.log("No migrations to run.");
        }
      } catch (error) {
        console.error("Migration failed:", error);
        process.exit(1);
      } finally {
        await adapter.destroy();
      }
    },
  );

dbhCli
  .command("reverse")
  .description("Roll back database migrations to a specific version")
  .argument("<folder>", "Path to the migration folder")
  .argument("<version>", "Target version to roll back to")
  .requiredOption(
    "-e, --environment <environment>",
    "App environment (development|test|staging|production)",
  )
  .option("-a, --adapter <adapter>", ADAPTER_OPTION_DESCRIPTION)
  .option("--ws-proxy-url <url>", "Custom WebSocket proxy URL")
  .option("--env-file <path>", "Path to env file to load (e.g. .env)")
  .action(
    async (
      folder: string,
      version: string,
      opts: {
        environment: string;
        adapter?: string;
        wsProxyUrl?: string;
        envFile?: string;
      },
    ) => {
      if (opts.envFile) {
        loadCliEnvFileOrExit(opts.envFile);
      }

      const adapterType = resolveCliAdapterType(opts.adapter);
      if (adapterType !== "postgres-neon-proxy" && opts.wsProxyUrl) {
        console.warn(
          `Warning: --ws-proxy-url is only used by the 'postgres-neon-proxy' adapter and will be ignored by '${adapterType}'.`,
        );
      }

      const resolvedFolder = path.resolve(folder);
      const adapter = await createCliDbhOrExit(
        adapterType,
        {
          environment: opts.environment as SchemaVaultsAppEnvironment,
          wsProxyUrl: opts.wsProxyUrl,
        },
        opts.envFile,
      );

      try {
        const results = await reverse({
          db: adapter.db,
          migrationFolder: resolvedFolder,
          version,
        });

        for (const r of results) {
          console.log(`[${r.direction}] ${r.migrationName}: ${r.status}`);
        }

        if (results.length === 0) {
          console.log("No migrations to reverse.");
        }
      } catch (error) {
        console.error("Reverse migration failed:", error);
        process.exit(1);
      } finally {
        await adapter.destroy();
      }
    },
  );

dbhCli
  .command("build-db-migrations")
  .description(
    "Build TypeScript Kysely migration files into JavaScript using Bun's bundler",
  )
  .argument(
    "<migrations-src>",
    "Directory containing .ts migration source files",
  )
  .requiredOption(
    "--outdir <dir>",
    "Output directory for compiled migration .js files",
  )
  .requiredOption(
    "--sql-module <path>",
    "Path to sql.ts source module to build alongside",
  )
  .option(
    "--sql-outdir <dir>",
    "Output directory for the built sql.js module (defaults to parent of --outdir)",
  )
  .option(
    "--external <pkg...>",
    "Packages to keep external in the bundle (default: @schemavaults/dbh, kysely)",
  )
  .option("--debug", "Enable debug logging")
  .action(
    async (
      migrationsSrc: string,
      opts: {
        outdir: string;
        sqlModule: string;
        sqlOutdir?: string;
        external?: string[];
        debug?: boolean;
      },
    ) => {
      // Check that bun is available
      try {
        execSync("bun --version", { stdio: "ignore" });
      } catch {
        console.error(
          "Error: 'bun' is required for build-db-migrations but was not found in PATH.",
        );
        process.exit(1);
      }

      // Resolve path to build script relative to this CLI file
      const __dirname = path.dirname(fileURLToPath(import.meta.url));
      const buildScriptPath = path.resolve(__dirname, "build-db-migrations.js");

      // Build args to forward
      const args: string[] = ["run", buildScriptPath, migrationsSrc];
      args.push("--outdir", opts.outdir);
      args.push("--sql-module", opts.sqlModule);
      if (opts.sqlOutdir) {
        args.push("--sql-outdir", opts.sqlOutdir);
      }
      if (opts.external && opts.external.length > 0) {
        args.push("--external", ...opts.external);
      }
      if (opts.debug) {
        args.push("--debug");
      }

      const child = spawn("bun", args, {
        stdio: "inherit",
        cwd: process.cwd(),
      });

      child.on("close", (code) => {
        process.exit(code ?? 1);
      });
    },
  );

dbhCli
  .command("validate-migration-directory")
  .alias("validate")
  .description(
    "Validate the shape of a migrations directory (5-digit prefixes, up()/down() exports, no duplicate numbers)",
  )
  .argument("<folder>", "Path to the migrations directory")
  .option(
    "--duplicates-as-warnings",
    "Report duplicate migration numbers as warnings instead of errors",
  )
  .option(
    "--tsconfig <path>",
    "Path to the tsconfig.json declaring the compilerOptions.paths aliases used by migration imports (default: discovered by walking up from the migrations directory)",
  )
  .action(
    async (
      folder: string,
      opts: { duplicatesAsWarnings?: boolean; tsconfig?: string },
    ) => {
      const resolvedFolder = path.resolve(folder);

      let result;
      try {
        result = await validateMigrationDirectory(resolvedFolder, {
          duplicatesAsWarnings: opts.duplicatesAsWarnings,
          tsconfigPath: opts.tsconfig,
        });
      } catch (error) {
        console.error("Failed to validate migration directory:", error);
        process.exit(1);
      }

      if (result.tsconfigPath) {
        console.log(
          `Using tsconfig path aliases from: ${result.tsconfigPath}`,
        );
      }

      for (const issue of result.issues) {
        const prefix = issue.level === "error" ? "ERROR" : "WARN";
        console.error(`[${prefix}] ${issue.message}`);
      }

      if (result.ok) {
        const warningCount = result.issues.filter(
          (i) => i.level === "warning",
        ).length;
        console.log(
          `✓ Migration directory is valid (${result.migrationFiles.length} migration${
            result.migrationFiles.length === 1 ? "" : "s"
          } checked${warningCount > 0 ? `, ${warningCount} warning(s)` : ""}): ${result.directory}`,
        );
        process.exit(0);
      } else {
        const errorCount = result.issues.filter(
          (i) => i.level === "error",
        ).length;
        console.error(
          `✗ Migration directory is invalid (${errorCount} error(s)): ${result.directory}`,
        );
        process.exit(1);
      }
    },
  );

export default dbhCli;

dbhCli.parse();
