import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import SchemaVaultsPostgresAdapter from "@/adapters/schemavaults-postgres-adapter";
import SchemaVaultsPostgresNeonProxyAdapter from "@/adapters/schemavaults-postgres-neon-proxy-adapter";
import createDbh from "@/create-dbh";
import { DatabaseTlsConfigurationError } from "@/errors/DatabaseTlsConfigurationError";
import { POSTGRES_TLS_ENV_VARS } from "@/types/PostgresTlsConfig";
import type { ResolvedPostgresTlsConfig } from "@/types/PostgresTlsConfig";
import buildTlsConnectionOptions, {
  hasNonDefaultTlsOptions,
} from "@/utils/buildTlsConnectionOptions";
import loadPemSource from "@/utils/loadPemSource";
import {
  readTlsParamsFromPostgresUrl,
  stripTlsParamsFromPostgresUrl,
} from "@/utils/postgresUrlTlsParams";
import resolveDatabaseTlsConfig from "@/utils/resolveDatabaseTlsConfig";
import {
  bunWebSocketHonorsCheckServerIdentity,
  unwrapTlsWebSocketConstructor,
  withTlsOptions,
} from "@/utils/tlsWebSocketConstructor";
import { createTlsFixtures } from "./helpers/tlsFixtures";

// Throwaway certificates and keys, generated for this run (see helpers/tlsFixtures.ts).
const tlsFixtures = createTlsFixtures();
afterAll(() => tlsFixtures.cleanup());
const fixturePath = tlsFixtures.path;
const fixture = tlsFixtures.read;

const CA = fixture("ca.crt");
const OTHER_CA = fixture("other-ca.crt");
const CLIENT_CERT = fixture("client.crt");
const CLIENT_KEY = fixture("client.key");

const URL_CREDENTIALS = {
  POSTGRES_URL: "postgresql://test_user:test_password@localhost:5432/test_db",
};

function expectTlsError(fn: () => unknown, setting?: string): DatabaseTlsConfigurationError {
  let thrown: unknown;
  try {
    fn();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(DatabaseTlsConfigurationError);
  if (setting !== undefined) {
    expect((thrown as DatabaseTlsConfigurationError).setting).toBe(setting);
  }
  return thrown as DatabaseTlsConfigurationError;
}

describe("loadPemSource", () => {
  test("loads inline PEM text", () => {
    const loaded = loadPemSource(CA, "certificate", "TEST");
    expect(loaded.count).toBe(1);
    expect(loaded.pem).toBe(CA);
  });

  test("loads a bundle of several certificates, dropping text between blocks", () => {
    const bundle = `# Test CA\n${CA}\nBag Attributes: ignored\n${OTHER_CA}`;
    const loaded = loadPemSource(bundle, "certificate", "TEST");
    expect(loaded.count).toBe(2);
    expect(loaded.pem).toBe(CA + OTHER_CA);
  });

  test("loads PEM with newlines escaped as \\n on a single line", () => {
    const escaped = CA.trimEnd().replace(/\n/g, "\\n");
    expect(escaped).not.toContain("\n");
    expect(loadPemSource(escaped, "certificate", "TEST").pem).toBe(CA);
  });

  test("loads PEM whose newlines were replaced by spaces", () => {
    const flattened = CA.trimEnd().replace(/\n/g, " ");
    expect(loadPemSource(flattened, "certificate", "TEST").pem).toBe(CA);
  });

  test("loads quoted PEM and CRLF line endings", () => {
    const quoted = `"${CA.replace(/\n/g, "\r\n")}"`;
    expect(loadPemSource(quoted, "certificate", "TEST").pem).toBe(CA);
  });

  test("loads base64-encoded PEM", () => {
    const encoded = Buffer.from(CA).toString("base64");
    expect(loadPemSource(encoded, "certificate", "TEST").pem).toBe(CA);
  });

  test("loads a PEM file by path", () => {
    expect(loadPemSource(fixturePath("ca.crt"), "certificate", "TEST").pem).toBe(CA);
  });

  test("loads PEM bytes", () => {
    const bytes = new TextEncoder().encode(CA);
    expect(loadPemSource(bytes, "certificate", "TEST").pem).toBe(CA);
  });

  test("loads an unencrypted private key", () => {
    const loaded = loadPemSource(CLIENT_KEY, "private-key", "TEST");
    expect(loaded.pem).toBe(CLIENT_KEY);
  });

  test("rejects an encrypted private key", () => {
    const error = expectTlsError(
      () => loadPemSource(fixture("encrypted-client.key"), "private-key", "POSTGRES_CLIENT_KEY"),
      "POSTGRES_CLIENT_KEY",
    );
    expect(error.message).toContain("encrypted");
  });

  test("rejects a certificate where a private key is expected, and vice versa", () => {
    expectTlsError(() => loadPemSource(CLIENT_CERT, "private-key", "KEY"), "KEY");
    expectTlsError(() => loadPemSource(CLIENT_KEY, "certificate", "CERT"), "CERT");
  });

  test("rejects a malformed PEM block", () => {
    const malformed = "-----BEGIN CERTIFICATE-----\nnot*base64!\n-----END CERTIFICATE-----";
    expectTlsError(() => loadPemSource(malformed, "certificate", "TEST"), "TEST");
  });

  test("names a missing file in the error", () => {
    const missing = path.join(os.tmpdir(), "dbh-does-not-exist", "ca.pem");
    const error = expectTlsError(
      () => loadPemSource(missing, "certificate", "POSTGRES_CA_CERTIFICATES"),
      "POSTGRES_CA_CERTIFICATES",
    );
    expect(error.message).toContain(missing);
    expect(error.message).toContain("ENOENT");
  });

  test("does not echo a value that is not path-like (it may be secret material)", () => {
    const secretish = "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg";
    const error = expectTlsError(() => loadPemSource(secretish, "private-key", "KEY"));
    expect(error.message).not.toContain(secretish);
    expect(error.message).toContain(`value of ${secretish.length} characters not shown`);
  });

  test("rejects a file that is not PEM", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dbh-tls-"));
    const der = path.join(dir, "ca.der");
    fs.writeFileSync(der, Buffer.from([0x30, 0x82, 0x01, 0x0a, 0x02, 0x82]));
    try {
      const error = expectTlsError(() => loadPemSource(der, "certificate", "TEST"));
      expect(error.message).toContain("not a PEM file");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("rejects an empty value", () => {
    expectTlsError(() => loadPemSource("  ", "certificate", "TEST"), "TEST");
  });
});

describe("Postgres URL TLS parameters", () => {
  test("reads TLS parameters, ignoring the others", () => {
    expect(
      readTlsParamsFromPostgresUrl(
        "postgresql://u:p@h:5432/db?application_name=x&sslmode=verify-ca&sslrootcert=%2Fetc%2Fca.pem",
      ),
    ).toEqual({ sslmode: "verify-ca", sslrootcert: "/etc/ca.pem" });
    expect(readTlsParamsFromPostgresUrl("postgresql://u:p@h:5432/db")).toEqual({});
    expect(readTlsParamsFromPostgresUrl(undefined)).toEqual({});
  });

  test("strips TLS parameters, leaving the rest of the URL byte-for-byte", () => {
    expect(
      stripTlsParamsFromPostgresUrl(
        "postgresql://u:p%40ss@h:5432/db?sslmode=require&options=-c%20search_path%3Dapp&channel_binding=require&ssl=true&sslrootcert=/ca.pem&sslcert=/c&sslkey=/k&uselibpqcompat=true#frag",
      ),
    ).toBe(
      "postgresql://u:p%40ss@h:5432/db?options=-c%20search_path%3Dapp&channel_binding=require#frag",
    );
  });

  test("drops the query string entirely when only TLS parameters were present", () => {
    expect(stripTlsParamsFromPostgresUrl("postgresql://u:p@h/db?sslmode=require")).toBe(
      "postgresql://u:p@h/db",
    );
  });

  test("returns URLs without TLS parameters unchanged", () => {
    for (const url of [
      "postgresql://u:p@h/db",
      "postgresql://u:p@h/db?application_name=a+b",
      "not a url ? at all",
    ]) {
      expect(stripTlsParamsFromPostgresUrl(url)).toBe(url);
    }
  });
});

describe("resolveDatabaseTlsConfig", () => {
  test("returns undefined when TLS is not configured, even if POSTGRES_URL has sslmode", () => {
    expect(
      resolveDatabaseTlsConfig({
        source: {},
        postgresUrl: "postgresql://u:p@h/db?sslmode=require",
      }),
    ).toBeUndefined();
    expect(resolveDatabaseTlsConfig({ tls: {}, source: {} })).toBeUndefined();
  });

  test("defaults to verify-full when CA certificates are set", () => {
    const tls = resolveDatabaseTlsConfig({ source: { POSTGRES_CA_CERTIFICATES: CA } });
    expect(tls).toEqual({ mode: "verify-full", caCertificates: CA, caCertificateCount: 1 });
  });

  test("reads every setting from the source", () => {
    const tls = resolveDatabaseTlsConfig({
      source: {
        POSTGRES_TLS_MODE: "'Verify-CA'",
        POSTGRES_CA_CERTIFICATES: fixturePath("ca.crt"),
        POSTGRES_CLIENT_CERTIFICATE: CLIENT_CERT,
        POSTGRES_CLIENT_KEY: Buffer.from(CLIENT_KEY).toString("base64"),
      },
    });
    expect(tls).toEqual({
      mode: "verify-ca",
      caCertificates: CA,
      caCertificateCount: 1,
      clientCertificate: CLIENT_CERT,
      clientKey: CLIENT_KEY,
    });
  });

  test("lets each 'tls' option field override the source", () => {
    const tls = resolveDatabaseTlsConfig({
      tls: { mode: "require", caCertificates: [CA, fixturePath("other-ca.crt")] },
      source: {
        POSTGRES_TLS_MODE: "verify-full",
        POSTGRES_CA_CERTIFICATES: "/does/not/exist.pem",
        POSTGRES_CLIENT_CERTIFICATE: CLIENT_CERT,
        POSTGRES_CLIENT_KEY: CLIENT_KEY,
      },
    });
    expect(tls?.mode).toBe("require");
    expect(tls?.caCertificates).toBe(CA + OTHER_CA);
    expect(tls?.caCertificateCount).toBe(2);
    expect(tls?.clientCertificate).toBe(CLIENT_CERT);
  });

  test("names the array entry at fault", () => {
    expectTlsError(
      () => resolveDatabaseTlsConfig({ tls: { caCertificates: [CA, CLIENT_KEY] } }),
      "tls.caCertificates[1]",
    );
  });

  test("rejects an invalid mode", () => {
    const error = expectTlsError(
      () => resolveDatabaseTlsConfig({ source: { POSTGRES_TLS_MODE: "prefer" } }),
      "POSTGRES_TLS_MODE",
    );
    expect(error.message).toContain("disable, require, verify-ca, verify-full");
  });

  test("falls back to the POSTGRES_URL sslmode", () => {
    const tls = resolveDatabaseTlsConfig({
      source: { POSTGRES_CA_CERTIFICATES: CA },
      postgresUrl: "postgresql://u:p@h/db?sslmode=verify-ca",
    });
    expect(tls?.mode).toBe("verify-ca");
  });

  test("prefers POSTGRES_TLS_MODE over the POSTGRES_URL sslmode", () => {
    const tls = resolveDatabaseTlsConfig({
      source: { POSTGRES_TLS_MODE: "verify-full", POSTGRES_CA_CERTIFICATES: CA },
      postgresUrl: "postgresql://u:p@h/db?sslmode=prefer",
    });
    expect(tls?.mode).toBe("verify-full");
  });

  test("maps the POSTGRES_URL's pg-specific sslmode=no-verify and ssl=false", () => {
    const source = { POSTGRES_CA_CERTIFICATES: CA };
    expect(
      resolveDatabaseTlsConfig({ source, postgresUrl: "postgresql://h/db?sslmode=no-verify" })?.mode,
    ).toBe("require");
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(
        resolveDatabaseTlsConfig({ source, postgresUrl: "postgresql://h/db?ssl=false" })?.mode,
      ).toBe("disable");
    } finally {
      warn.mockRestore();
    }
  });

  test("reads a POSTGRES_URL sslmode of require/prefer/allow as verify-full, not libpq's verify-ca", () => {
    // Provider URLs carry sslmode=require by default; adding a CA must not
    // drop the hostname check
    for (const sslmode of ["require", "prefer", "allow"]) {
      const tls = resolveDatabaseTlsConfig({
        source: { POSTGRES_CA_CERTIFICATES: CA },
        postgresUrl: `postgresql://h/db?sslmode=${sslmode}`,
      });
      expect(tls?.mode).toBe("verify-full");
    }
    // An explicit POSTGRES_TLS_MODE=require keeps libpq semantics
    const explicit = resolveDatabaseTlsConfig({
      source: { POSTGRES_TLS_MODE: "require", POSTGRES_CA_CERTIFICATES: CA },
    });
    expect(explicit && buildTlsConnectionOptions(explicit)).toMatchObject({
      checkServerIdentity: expect.any(Function),
    });
  });

  test("rejects an unknown POSTGRES_URL sslmode", () => {
    const error = expectTlsError(
      () =>
        resolveDatabaseTlsConfig({
          source: { POSTGRES_CA_CERTIFICATES: CA },
          postgresUrl: "postgresql://h/db?sslmode=sometimes",
        }),
      "POSTGRES_URL sslmode",
    );
    expect(error.message).toContain("POSTGRES_TLS_MODE");
  });

  test("falls back to the POSTGRES_URL sslrootcert, sslcert and sslkey files", () => {
    const tls = resolveDatabaseTlsConfig({
      source: { POSTGRES_TLS_MODE: "verify-full" },
      postgresUrl: `postgresql://h/db?sslrootcert=${fixturePath("ca.crt")}&sslcert=${fixturePath("client.crt")}&sslkey=${fixturePath("client.key")}`,
    });
    expect(tls).toEqual({
      mode: "verify-full",
      caCertificates: CA,
      caCertificateCount: 1,
      clientCertificate: CLIENT_CERT,
      clientKey: CLIENT_KEY,
    });
  });

  test("treats sslrootcert=system as the default trust store", () => {
    const tls = resolveDatabaseTlsConfig({
      source: { POSTGRES_TLS_MODE: "verify-full" },
      postgresUrl: "postgresql://h/db?sslrootcert=system",
    });
    expect(tls).toEqual({ mode: "verify-full", caCertificateCount: 0 });
  });

  test("requires CA certificates for verify-ca", () => {
    expectTlsError(
      () => resolveDatabaseTlsConfig({ source: { POSTGRES_TLS_MODE: "verify-ca" } }),
      "POSTGRES_TLS_MODE",
    );
  });

  test("requires a client certificate and key together", () => {
    expectTlsError(
      () => resolveDatabaseTlsConfig({ source: { POSTGRES_CLIENT_CERTIFICATE: CLIENT_CERT } }),
      "POSTGRES_CLIENT_CERTIFICATE",
    );
    expectTlsError(
      () => resolveDatabaseTlsConfig({ tls: { clientKey: CLIENT_KEY } }),
      "tls.clientKey",
    );
  });

  test("warns that certificates are ignored when TLS is disabled, without loading them", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const tls = resolveDatabaseTlsConfig({
        source: {
          POSTGRES_TLS_MODE: "disable",
          POSTGRES_CA_CERTIFICATES: "/does/not/exist.pem",
        },
      });
      expect(tls).toEqual({ mode: "disable", caCertificateCount: 0 });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain("POSTGRES_CA_CERTIFICATES will be ignored");
    } finally {
      warn.mockRestore();
    }
  });
});

describe("buildTlsConnectionOptions", () => {
  const resolved = (
    mode: ResolvedPostgresTlsConfig["mode"],
    extra: Partial<ResolvedPostgresTlsConfig> = {},
  ): ResolvedPostgresTlsConfig => ({ mode, caCertificateCount: 0, ...extra });
  const withCa = { caCertificates: CA, caCertificateCount: 1 };

  test("disable turns TLS off", () => {
    expect(buildTlsConnectionOptions(resolved("disable", withCa))).toBe(false);
  });

  test("require without CA certificates encrypts without verifying", () => {
    const options = buildTlsConnectionOptions(resolved("require"));
    expect(options).toEqual({ rejectUnauthorized: false });
  });

  test("require with CA certificates, and verify-ca, verify the chain but not the hostname", () => {
    for (const mode of ["require", "verify-ca"] as const) {
      const options = buildTlsConnectionOptions(resolved(mode, withCa));
      expect(options).toMatchObject({ rejectUnauthorized: true, ca: CA });
      expect(options && options.checkServerIdentity?.("other.host", {})).toBeUndefined();
    }
  });

  test("verify-full verifies chain and hostname, against the default trust store if no CA is set", () => {
    expect(buildTlsConnectionOptions(resolved("verify-full"))).toEqual({ rejectUnauthorized: true });
    expect(buildTlsConnectionOptions(resolved("verify-full", withCa))).toEqual({
      rejectUnauthorized: true,
      ca: CA,
    });
  });

  test("includes the client certificate and key", () => {
    expect(
      buildTlsConnectionOptions(
        resolved("verify-full", { clientCertificate: CLIENT_CERT, clientKey: CLIENT_KEY }),
      ),
    ).toEqual({ rejectUnauthorized: true, cert: CLIENT_CERT, key: CLIENT_KEY });
  });

  test("hasNonDefaultTlsOptions is false only for default verification", () => {
    expect(hasNonDefaultTlsOptions({ rejectUnauthorized: true })).toBe(false);
    expect(hasNonDefaultTlsOptions({ rejectUnauthorized: false })).toBe(true);
    expect(hasNonDefaultTlsOptions({ rejectUnauthorized: true, ca: CA })).toBe(true);
  });
});

describe("TLS WebSocket constructor", () => {
  test("passes TLS options in both Bun's and the ws package's shape, and can be unwrapped", () => {
    const received: unknown[][] = [];
    class FakeWebSocket {
      constructor(...args: unknown[]) {
        received.push(args);
      }
    }
    const base = FakeWebSocket as unknown as Parameters<typeof withTlsOptions>[0];
    const wrapped = withTlsOptions(base, { rejectUnauthorized: true, ca: CA });
    // Wrapping a wrapper wraps the original constructor, not the wrapper
    const rewrapped = withTlsOptions(wrapped, { rejectUnauthorized: false });

    new wrapped("wss://example.test/v2");
    new rewrapped("wss://example.test/v2");

    expect(received[0]).toEqual([
      "wss://example.test/v2",
      { rejectUnauthorized: true, ca: CA, tls: { rejectUnauthorized: true, ca: CA } },
    ]);
    expect(received[1]).toEqual([
      "wss://example.test/v2",
      { rejectUnauthorized: false, tls: { rejectUnauthorized: false } },
    ]);
    expect(unwrapTlsWebSocketConstructor(wrapped)).toBe(base);
    expect(unwrapTlsWebSocketConstructor(rewrapped)).toBe(base);
    expect(unwrapTlsWebSocketConstructor(base)).toBe(base);
    expect(unwrapTlsWebSocketConstructor(undefined)).toBeUndefined();
  });
});

describe("bunWebSocketHonorsCheckServerIdentity", () => {
  test("is true from Bun 1.4.4 on", () => {
    for (const version of ["1.4.0", "1.4.3", "1.3.9", "0.9.99"]) {
      expect(bunWebSocketHonorsCheckServerIdentity(version)).toBe(false);
    }
    for (const version of ["1.4.4", "1.4.10", "1.5.0", "2.0.0", "1.4.4-canary.1+abc"]) {
      expect(bunWebSocketHonorsCheckServerIdentity(version)).toBe(true);
    }
  });
});

describe("adapters", () => {
  const savedEnv: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const key of [...POSTGRES_TLS_ENV_VARS, "SCHEMAVAULTS_DBH_DEBUG"]) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    process.env.SCHEMAVAULTS_DBH_DEBUG = "false";
  });
  afterEach(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  class InspectablePostgresAdapter extends SchemaVaultsPostgresAdapter<object> {
    public get resolvedTls(): ResolvedPostgresTlsConfig | undefined {
      return this.tls;
    }
  }

  test("leave TLS unconfigured when no TLS settings are given", () => {
    const dbh = new InspectablePostgresAdapter({ environment: "test", credentials: URL_CREDENTIALS });
    expect(dbh.resolvedTls).toBeUndefined();
  });

  test("read TLS settings from environment variables when no credentials are passed", () => {
    process.env.POSTGRES_CA_CERTIFICATES = CA;
    const saved = process.env.POSTGRES_URL;
    process.env.POSTGRES_URL = URL_CREDENTIALS.POSTGRES_URL;
    try {
      const dbh = new InspectablePostgresAdapter({ environment: "test" });
      expect(dbh.resolvedTls).toEqual({ mode: "verify-full", caCertificates: CA, caCertificateCount: 1 });
    } finally {
      // POSTGRES_URL is declared required on ProcessEnv, so widen to unset it
      const env: Record<string, string | undefined> = process.env;
      if (saved === undefined) delete env.POSTGRES_URL;
      else env.POSTGRES_URL = saved;
    }
  });

  test("read TLS settings from the credentials option instead of the environment when it is passed", () => {
    process.env.POSTGRES_TLS_MODE = "disable";
    const dbh = new InspectablePostgresAdapter({
      environment: "test",
      credentials: { ...URL_CREDENTIALS, POSTGRES_TLS_MODE: "require" },
    });
    expect(dbh.resolvedTls).toEqual({ mode: "require", caCertificateCount: 0 });
  });

  test("let the tls option override the credentials", () => {
    const dbh = new InspectablePostgresAdapter({
      environment: "test",
      credentials: { ...URL_CREDENTIALS, POSTGRES_TLS_MODE: "disable" },
      tls: { mode: "verify-full", caCertificates: CA },
    });
    expect(dbh.resolvedTls?.mode).toBe("verify-full");
  });

  test("fail construction with DatabaseTlsConfigurationError on invalid TLS settings", async () => {
    expectTlsError(
      () =>
        new SchemaVaultsPostgresAdapter({
          environment: "test",
          credentials: { ...URL_CREDENTIALS, POSTGRES_TLS_MODE: "sometimes" },
        }),
      "POSTGRES_TLS_MODE",
    );
    await expect(
      createDbh("postgres-neon-proxy", {
        environment: "test",
        credentials: URL_CREDENTIALS,
        tls: { clientCertificate: CLIENT_CERT },
      }),
    ).rejects.toBeInstanceOf(DatabaseTlsConfigurationError);
  });

  test("the neon proxy adapter initializes with TLS settings", async () => {
    await using dbh = await createDbh("postgres-neon-proxy", {
      environment: "production",
      credentials: URL_CREDENTIALS,
      tls: { mode: "verify-ca", caCertificates: CA },
    });
    expect(dbh).toBeInstanceOf(SchemaVaultsPostgresNeonProxyAdapter);
  });

});
