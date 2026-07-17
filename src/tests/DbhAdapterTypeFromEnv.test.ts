import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import SchemaVaultsPostgresAdapter from "@/adapters/schemavaults-postgres-adapter";
import SchemaVaultsPostgresNeonProxyAdapter from "@/adapters/schemavaults-postgres-neon-proxy-adapter";
import createDbh from "@/create-dbh";
import type { SchemaVaultsDbhAdapterType } from "@/types/SchemaVaultsDbhAdapterType";
import getDbhAdapterTypeFromEnv from "@/utils/getDbhAdapterTypeFromEnv";

const TEST_CREDENTIALS = {
  POSTGRES_DATABASE: "test_db",
  POSTGRES_HOST: "localhost",
  POSTGRES_PASSWORD: "test_password",
  POSTGRES_PORT: 5432,
  POSTGRES_URL: "postgresql://test_user:test_password@localhost:5432/test_db",
  POSTGRES_USER: "test_user",
} as const;

// ProcessEnv declares SCHEMAVAULTS_DBH_ADAPTER as the valid-adapter union, so
// setting raw/invalid strings (as a real shell would) needs a cast
function setAdapterEnvVar(value: string): void {
  process.env["SCHEMAVAULTS_DBH_ADAPTER"] = value as
    | SchemaVaultsDbhAdapterType
    | undefined;
}

describe("SCHEMAVAULTS_DBH_ADAPTER environment variable", () => {
  let originalAdapterEnvVar: string | undefined;

  beforeEach(() => {
    originalAdapterEnvVar = process.env["SCHEMAVAULTS_DBH_ADAPTER"];
    delete process.env["SCHEMAVAULTS_DBH_ADAPTER"];
  });

  afterEach(() => {
    if (typeof originalAdapterEnvVar === "string") {
      setAdapterEnvVar(originalAdapterEnvVar);
    } else {
      delete process.env["SCHEMAVAULTS_DBH_ADAPTER"];
    }
  });

  describe("getDbhAdapterTypeFromEnv", () => {
    test("should return undefined when the env var is not set", () => {
      expect(getDbhAdapterTypeFromEnv()).toBeUndefined();
    });

    test("should return the adapter type when set to a valid value", () => {
      setAdapterEnvVar("postgres");
      expect(getDbhAdapterTypeFromEnv()).toBe("postgres");

      setAdapterEnvVar("postgres-neon-proxy");
      expect(getDbhAdapterTypeFromEnv()).toBe("postgres-neon-proxy");
    });

    test("should strip surrounding quotes from the env var value", () => {
      setAdapterEnvVar('"postgres"');
      expect(getDbhAdapterTypeFromEnv()).toBe("postgres");
    });

    test("should throw on an invalid adapter type value", () => {
      setAdapterEnvVar("not-a-real-adapter");
      expect(() => getDbhAdapterTypeFromEnv()).toThrow(TypeError);
    });
  });

  describe("createDbh fallback", () => {
    test("should fall back to the env var when adapter type is not explicitly set", async () => {
      setAdapterEnvVar("postgres");
      await using dbh = await createDbh(undefined, {
        environment: "test",
        credentials: TEST_CREDENTIALS,
      });
      expect(dbh).toBeInstanceOf(SchemaVaultsPostgresAdapter);
    });

    test("should resolve the postgres-neon-proxy adapter from the env var", async () => {
      setAdapterEnvVar("postgres-neon-proxy");
      await using dbh = await createDbh(undefined, {
        environment: "test",
        credentials: TEST_CREDENTIALS,
      });
      expect(dbh).toBeInstanceOf(SchemaVaultsPostgresNeonProxyAdapter);
    });

    test("should prefer an explicitly passed adapter type over the env var", async () => {
      setAdapterEnvVar("postgres-neon-proxy");
      await using dbh = await createDbh("postgres", {
        environment: "test",
        credentials: TEST_CREDENTIALS,
      });
      expect(dbh).toBeInstanceOf(SchemaVaultsPostgresAdapter);
    });

    test("should throw when no adapter type is passed and the env var is not set", async () => {
      expect(
        createDbh(undefined, {
          environment: "test",
          credentials: TEST_CREDENTIALS,
        }),
      ).rejects.toThrow(TypeError);
    });

    test("should throw when no adapter type is passed and the env var is invalid", async () => {
      setAdapterEnvVar("not-a-real-adapter");
      expect(
        createDbh(undefined, {
          environment: "test",
          credentials: TEST_CREDENTIALS,
        }),
      ).rejects.toThrow(TypeError);
    });
  });
});
