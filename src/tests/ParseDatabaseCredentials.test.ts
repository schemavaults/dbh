import { describe, expect, test } from "bun:test";
import {
  MissingDatabaseCredentialsError,
  REQUIRED_POSTGRES_CREDENTIAL_KEYS,
} from "@/errors/MissingDatabaseCredentialsError";
import parseDatabaseCredentials from "@/utils/parseDatabaseCredentials";

describe("parseDatabaseCredentials", () => {
  const validCredentials = {
    POSTGRES_HOST: "localhost",
    POSTGRES_DATABASE: "test_db",
    POSTGRES_USER: "test_user",
    POSTGRES_PASSWORD: "test_password",
  };

  test("should parse a complete set of credentials", () => {
    const credentials = parseDatabaseCredentials(validCredentials);
    expect(credentials.POSTGRES_HOST).toBe("localhost");
    expect(credentials.POSTGRES_DATABASE).toBe("test_db");
    expect(credentials.POSTGRES_USER).toBe("test_user");
    expect(credentials.POSTGRES_PASSWORD).toBe("test_password");
    expect(credentials.POSTGRES_PORT).toBe(5432);
    expect(credentials.POSTGRES_URL).toBe(
      "postgresql://test_user:test_password@localhost:5432/test_db",
    );
  });

  test("should throw a MissingDatabaseCredentialsError listing every missing variable when none are set", () => {
    let thrown: unknown;
    try {
      parseDatabaseCredentials({});
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(MissingDatabaseCredentialsError);
    const error = thrown as MissingDatabaseCredentialsError;
    expect(error.missing).toEqual([...REQUIRED_POSTGRES_CREDENTIAL_KEYS]);
    for (const key of REQUIRED_POSTGRES_CREDENTIAL_KEYS) {
      expect(error.message).toContain(key);
    }
  });

  test("should only list the variables that are actually missing", () => {
    let thrown: unknown;
    try {
      parseDatabaseCredentials({
        POSTGRES_HOST: "localhost",
        POSTGRES_DATABASE: "test_db",
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(MissingDatabaseCredentialsError);
    const error = thrown as MissingDatabaseCredentialsError;
    expect(error.missing).toEqual(["POSTGRES_USER", "POSTGRES_PASSWORD"]);
    expect(error.message).toContain("POSTGRES_USER");
    expect(error.message).toContain("POSTGRES_PASSWORD");
    expect(error.message).not.toContain("POSTGRES_HOST");
    expect(error.message).not.toContain("POSTGRES_DATABASE");
  });

  test("should treat empty-string values as missing", () => {
    let thrown: unknown;
    try {
      parseDatabaseCredentials({
        ...validCredentials,
        POSTGRES_PASSWORD: "",
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(MissingDatabaseCredentialsError);
    expect((thrown as MissingDatabaseCredentialsError).missing).toEqual([
      "POSTGRES_PASSWORD",
    ]);
  });
});
