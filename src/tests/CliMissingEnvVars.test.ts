import { afterAll, describe, expect, test } from "bun:test";
import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { REQUIRED_POSTGRES_CREDENTIAL_KEYS } from "@/errors/MissingDatabaseCredentialsError";
import { createTlsFixtures } from "./helpers/tlsFixtures";

const repoRoot = path.resolve(__dirname, "../..");
const migrationFolder = path.resolve(__dirname, "./example-migrations");

const POSTGRES_ENV_VARS = [
  "POSTGRES_USER",
  "POSTGRES_PASSWORD",
  "POSTGRES_URL",
  "POSTGRES_URL_NON_POOLING",
  "POSTGRES_HOST",
  "POSTGRES_PORT",
  "POSTGRES_DATABASE",
  "POSTGRES_TLS_MODE",
  "POSTGRES_CA_CERTIFICATES",
  "POSTGRES_CLIENT_CERTIFICATE",
  "POSTGRES_CLIENT_KEY",
];

/** Run the CLI with all POSTGRES_* variables scrubbed from the environment. */
function runCliWithoutPostgresEnv(
  args: string[],
  extraEnv: Record<string, string> = {},
): Promise<{ code: number; output: string }> {
  // The ProcessEnv augmentation in PostgresDatabaseCredentials.ts marks the
  // POSTGRES_* variables as required, so scrubbing them needs a widened type.
  const env: Record<string, string | undefined> = { ...process.env };
  for (const key of POSTGRES_ENV_VARS) {
    delete env[key];
  }
  Object.assign(env, extraEnv);

  return new Promise((resolve, reject) => {
    const child = spawn("bun", ["run", "src/cli.ts", ...args], {
      cwd: repoRoot,
      env: env as typeof process.env,
    });

    let output = "";
    child.stdout.on("data", (data) => {
      output += data.toString();
    });
    child.stderr.on("data", (data) => {
      output += data.toString();
    });

    child.on("close", (code) => {
      resolve({ code: code ?? 1, output });
    });
    child.on("error", (err) => {
      reject(err);
    });
  });
}

describe("CLI with missing environment variables", () => {
  for (const command of ["migrate", "reverse"]) {
    test(`'${command}' should fail gracefully, listing every missing variable`, async () => {
      const { code, output } = await runCliWithoutPostgresEnv([
        command,
        migrationFolder,
        "00000-template-migration",
        "-e",
        "test",
      ]);

      expect(code).toBe(1);

      // Every missing required variable is reported at once
      for (const key of REQUIRED_POSTGRES_CREDENTIAL_KEYS) {
        expect(output).toContain(key);
      }

      // Both ways of providing credentials are explained
      expect(output).toMatch(/POSTGRES_URL\s+\(missing\)/);
      expect(output).toMatch(/POSTGRES_HOST\s+\(missing\)/);

      // Actionable guidance instead of a raw stack trace
      expect(output).toContain("--env-file");
      expect(output).not.toContain("at parseDatabaseCredentials");
      expect(output).not.toContain("at new AbstractSchemaVaultsDbhAdapter");
    });
  }

  test("'migrate' should fail gracefully when the --env-file path does not exist", async () => {
    const { code, output } = await runCliWithoutPostgresEnv([
      "migrate",
      migrationFolder,
      "-e",
      "test",
      "--env-file",
      "/nonexistent/.env",
    ]);

    expect(code).toBe(1);
    expect(output).toContain("Env file not found");
    expect(output).not.toContain("at loadEnvFile");
  });

  test("'migrate' should point at the --env-file when it is missing variables", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dbh-cli-test-"));
    const envFilePath = path.join(tmpDir, ".env");
    fs.writeFileSync(envFilePath, "POSTGRES_HOST=localhost\n");

    try {
      const { code, output } = await runCliWithoutPostgresEnv([
        "migrate",
        migrationFolder,
        "-e",
        "test",
        "--env-file",
        envFilePath,
      ]);

      expect(code).toBe(1);
      expect(output).toContain(envFilePath);
      expect(output).toMatch(/POSTGRES_DATABASE\s+\(missing\)/);
      expect(output).toMatch(/POSTGRES_USER\s+\(missing\)/);
      expect(output).toMatch(/POSTGRES_PASSWORD\s+\(missing\)/);
      expect(output).toMatch(/POSTGRES_URL\s+\(missing\)/);
      // POSTGRES_HOST came from the env file, so it is reported as set
      expect(output).toMatch(/POSTGRES_HOST\s+\(set\)/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("CLI with invalid TLS settings", () => {
  const POSTGRES_URL = "postgresql://user:password@localhost:5432/database";
  const tlsFixtures = createTlsFixtures();
  afterAll(() => tlsFixtures.cleanup());

  for (const [name, extraEnv, expected] of [
    [
      "an invalid POSTGRES_TLS_MODE",
      { POSTGRES_URL, POSTGRES_TLS_MODE: "sometimes" },
      "Invalid POSTGRES_TLS_MODE 'sometimes'",
    ],
    [
      "an unreadable POSTGRES_CA_CERTIFICATES file",
      { POSTGRES_URL, POSTGRES_CA_CERTIFICATES: "/nonexistent/ca.pem" },
      "/nonexistent/ca.pem",
    ],
    [
      "a client certificate without its key",
      {
        POSTGRES_URL,
        POSTGRES_CLIENT_CERTIFICATE: tlsFixtures.path("client.crt"),
      },
      "must be provided together",
    ],
  ] as const) {
    test(`'migrate' should fail gracefully on ${name}`, async () => {
      const { code, output } = await runCliWithoutPostgresEnv(
        ["migrate", migrationFolder, "-e", "test", "--adapter", "postgres"],
        extraEnv,
      );

      expect(code).toBe(1);
      expect(output).toContain(expected);
      // The TLS variables are explained
      for (const key of [
        "POSTGRES_TLS_MODE",
        "POSTGRES_CA_CERTIFICATES",
        "POSTGRES_CLIENT_CERTIFICATE",
        "POSTGRES_CLIENT_KEY",
      ]) {
        expect(output).toContain(key);
      }
      expect(output).not.toContain("at resolveDatabaseTlsConfig");
    });
  }
});
