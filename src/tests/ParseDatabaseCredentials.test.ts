import { describe, expect, test } from "bun:test";
import {
  MissingDatabaseCredentialsError,
  REQUIRED_POSTGRES_CREDENTIAL_KEYS,
} from "@/errors/MissingDatabaseCredentialsError";
import parseDatabaseCredentials from "@/utils/parseDatabaseCredentials";

function expectMissingCredentialsError(
  credentials: Record<string, string | number | undefined>,
): MissingDatabaseCredentialsError {
  let thrown: unknown;
  try {
    parseDatabaseCredentials(credentials);
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(MissingDatabaseCredentialsError);
  return thrown as MissingDatabaseCredentialsError;
}

describe("parseDatabaseCredentials", () => {
  const validComponentCredentials = {
    POSTGRES_HOST: "localhost",
    POSTGRES_DATABASE: "test_db",
    POSTGRES_USER: "test_user",
    POSTGRES_PASSWORD: "test_password",
  };

  test("should parse a complete set of component credentials", () => {
    const credentials = parseDatabaseCredentials(validComponentCredentials);
    expect(credentials.POSTGRES_HOST).toBe("localhost");
    expect(credentials.POSTGRES_DATABASE).toBe("test_db");
    expect(credentials.POSTGRES_USER).toBe("test_user");
    expect(credentials.POSTGRES_PASSWORD).toBe("test_password");
    expect(credentials.POSTGRES_PORT).toBe(5432);
    expect(credentials.POSTGRES_URL).toBe(
      "postgresql://test_user:test_password@localhost:5432/test_db",
    );
  });

  test("should accept POSTGRES_URL alone, deriving the component values from it", () => {
    const credentials = parseDatabaseCredentials({
      POSTGRES_URL: "postgresql://url_user:url_password@db.example.com:5433/url_db",
    });
    expect(credentials.POSTGRES_HOST).toBe("db.example.com");
    expect(credentials.POSTGRES_DATABASE).toBe("url_db");
    expect(credentials.POSTGRES_USER).toBe("url_user");
    expect(credentials.POSTGRES_PASSWORD).toBe("url_password");
    expect(credentials.POSTGRES_PORT).toBe(5433);
    expect(credentials.POSTGRES_URL).toBe(
      "postgresql://url_user:url_password@db.example.com:5433/url_db",
    );
  });

  test("should accept the postgres:// scheme and default the port to 5432", () => {
    const credentials = parseDatabaseCredentials({
      POSTGRES_URL: "postgres://u:p@host/main",
    });
    expect(credentials.POSTGRES_HOST).toBe("host");
    expect(credentials.POSTGRES_PORT).toBe(5432);
    expect(credentials.POSTGRES_DATABASE).toBe("main");
  });

  test("should decode percent-encoded userinfo in POSTGRES_URL", () => {
    const credentials = parseDatabaseCredentials({
      POSTGRES_URL: "postgresql://us%40er:p%40ss%2Fword@host:5432/db",
    });
    expect(credentials.POSTGRES_USER).toBe("us@er");
    expect(credentials.POSTGRES_PASSWORD).toBe("p@ss/word");
  });

  test("should let individually-set variables take precedence over POSTGRES_URL components", () => {
    const credentials = parseDatabaseCredentials({
      POSTGRES_URL: "postgresql://url_user:url_password@url-host:5433/url_db",
      POSTGRES_USER: "explicit_user",
      POSTGRES_PORT: "6543",
    });
    expect(credentials.POSTGRES_USER).toBe("explicit_user");
    expect(credentials.POSTGRES_PORT).toBe(6543);
    // Components not set individually still come from the URL
    expect(credentials.POSTGRES_HOST).toBe("url-host");
    expect(credentials.POSTGRES_PASSWORD).toBe("url_password");
    expect(credentials.POSTGRES_DATABASE).toBe("url_db");
  });

  test("should fill in variables missing from an incomplete POSTGRES_URL", () => {
    const credentials = parseDatabaseCredentials({
      POSTGRES_URL: "postgresql://host:5433/db",
      POSTGRES_USER: "test_user",
      POSTGRES_PASSWORD: "test_password",
    });
    expect(credentials.POSTGRES_HOST).toBe("host");
    expect(credentials.POSTGRES_USER).toBe("test_user");
    expect(credentials.POSTGRES_PASSWORD).toBe("test_password");
  });

  test("should accept a numeric POSTGRES_PORT", () => {
    const credentials = parseDatabaseCredentials({
      ...validComponentCredentials,
      POSTGRES_PORT: 5433,
    });
    expect(credentials.POSTGRES_PORT).toBe(5433);
  });

  test("should throw a MissingDatabaseCredentialsError listing every missing variable when none are set", () => {
    const error = expectMissingCredentialsError({});
    expect(error.missing).toEqual([...REQUIRED_POSTGRES_CREDENTIAL_KEYS]);
    for (const key of REQUIRED_POSTGRES_CREDENTIAL_KEYS) {
      expect(error.message).toContain(key);
    }
  });

  test("should list the unresolved variables (and POSTGRES_URL) when only some components are set", () => {
    const error = expectMissingCredentialsError({
      POSTGRES_HOST: "localhost",
      POSTGRES_DATABASE: "test_db",
    });
    expect(error.missing).toEqual([
      "POSTGRES_USER",
      "POSTGRES_PASSWORD",
      "POSTGRES_URL",
    ]);
  });

  test("should not list POSTGRES_URL as missing when it was provided but incomplete", () => {
    const error = expectMissingCredentialsError({
      // No credentials in the URL, and no POSTGRES_USER/POSTGRES_PASSWORD set
      POSTGRES_URL: "postgresql://localhost:5432/test_db",
    });
    expect(error.missing).toEqual(["POSTGRES_USER", "POSTGRES_PASSWORD"]);
  });

  test("should treat empty-string values as missing", () => {
    const error = expectMissingCredentialsError({
      ...validComponentCredentials,
      POSTGRES_PASSWORD: "",
    });
    expect(error.missing).toEqual(["POSTGRES_PASSWORD", "POSTGRES_URL"]);
  });

  test("should throw a descriptive error for a malformed POSTGRES_URL when its components are needed", () => {
    expect(() =>
      parseDatabaseCredentials({ POSTGRES_URL: "not a valid url" }),
    ).toThrow(/Failed to parse POSTGRES_URL/);
  });

  test("should throw a descriptive error for a non-postgres URL scheme when its components are needed", () => {
    expect(() =>
      parseDatabaseCredentials({
        POSTGRES_URL: "mysql://user:password@host:3306/db",
      }),
    ).toThrow(/Invalid POSTGRES_URL scheme 'mysql'/);
  });

  test("should pass through an unparseable POSTGRES_URL when all components are set directly", () => {
    const dsn = "host=localhost dbname=test_db user=u password=p";
    const credentials = parseDatabaseCredentials({
      ...validComponentCredentials,
      POSTGRES_URL: dsn,
    });
    expect(credentials.POSTGRES_URL).toBe(dsn);
    expect(credentials.POSTGRES_HOST).toBe("localhost");
  });
});
