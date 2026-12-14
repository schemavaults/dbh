import { DatabaseTlsConfigurationError } from "@/errors/DatabaseTlsConfigurationError";
import {
  isValidPostgresTlsMode,
  POSTGRES_TLS_MODES,
  type PostgresTlsEnvironmentVariables,
  type PostgresTlsEnvVar,
  type PostgresTlsMode,
  type PostgresTlsOptions,
  type PostgresTlsPemSource,
  type ResolvedPostgresTlsConfig,
} from "@/types/PostgresTlsConfig";
import loadPemSource from "@/utils/loadPemSource";
import maybeStripQuotes from "@/utils/maybeStripQuotes";
import { readTlsParamsFromPostgresUrl } from "@/utils/postgresUrlTlsParams";

export interface IResolveDatabaseTlsConfigOpts {
  /** The `tls` adapter option; each field overrides `source`. */
  tls?: PostgresTlsOptions;
  /**
   * Where the POSTGRES_TLS_* / POSTGRES_CA_CERTIFICATES / POSTGRES_CLIENT_*
   * variables are read from: the `credentials` option, or `process.env`.
   */
  source?: Readonly<PostgresTlsEnvironmentVariables>;
  /**
   * The connection string. Its `sslmode`, `sslrootcert`, `sslcert` and
   * `sslkey` parameters are fallbacks for settings not provided otherwise.
   */
  postgresUrl?: string;
  debug?: boolean;
}

interface Sourced<T> {
  value: T;
  setting: string;
}

const MODE_LIST = POSTGRES_TLS_MODES.join(", ");

function fromSource(
  source: Readonly<PostgresTlsEnvironmentVariables> | undefined,
  key: PostgresTlsEnvVar,
): Sourced<string> | undefined {
  // Values may not be strings at runtime (e.g. a hand-built credentials object)
  const raw: unknown = source?.[key];
  const value = typeof raw === "string" ? maybeStripQuotes(raw) : undefined;
  return value ? { value, setting: key } : undefined;
}

function parseMode({ value, setting }: Sourced<unknown>): PostgresTlsMode {
  const mode =
    typeof value === "string" ? maybeStripQuotes(value)?.toLowerCase() : value;
  if (!isValidPostgresTlsMode(mode)) {
    throw new DatabaseTlsConfigurationError(
      `Invalid ${setting} '${String(value)}'! Expected one of: ${MODE_LIST}.`,
      setting,
    );
  }
  return mode;
}

/**
 * Map a connection string's `sslmode`/`ssl` parameters to a TLS mode, or
 * `undefined` to use the default.
 *
 * `require`, `prefer` and `allow` only ask for TLS without choosing how to
 * verify the server; hosting providers put `sslmode=require` in nearly every
 * connection string they hand out. Reading it as libpq would (`verify-ca`
 * once CA certificates are configured) would skip the hostname check that
 * `pg` applies to the same URL today, letting any server holding a
 * certificate from a shared provider CA impersonate the database. So these
 * fall through to the `verify-full` default; only an explicit
 * POSTGRES_TLS_MODE / `tls.mode` selects the weaker modes.
 */
function modeFromPostgresUrl(
  params: ReturnType<typeof readTlsParamsFromPostgresUrl>,
): Sourced<PostgresTlsMode> | undefined {
  if (params.sslmode !== undefined) {
    const setting = "POSTGRES_URL sslmode";
    switch (params.sslmode) {
      case "disable":
      case "verify-ca":
      case "verify-full":
        return { value: params.sslmode, setting };
      case "no-verify": // pg's own "encrypt, but don't verify"
        return { value: "require", setting };
      case "require":
      case "prefer":
      case "allow":
        return undefined;
      default:
        throw new DatabaseTlsConfigurationError(
          `Unsupported ${setting} '${params.sslmode}'! Expected one of: ${MODE_LIST}. ` +
            "Set POSTGRES_TLS_MODE (or the 'tls.mode' option) to override it.",
          setting,
        );
    }
  }
  if (params.ssl === "0" || params.ssl === "false") {
    return { value: "disable", setting: "POSTGRES_URL ssl" };
  }
  return undefined;
}

function optionSources(
  value: PostgresTlsPemSource | readonly PostgresTlsPemSource[],
  setting: string,
): Sourced<PostgresTlsPemSource>[] {
  if (Array.isArray(value)) {
    return value.map((v, i) => ({ value: v, setting: `${setting}[${i}]` }));
  }
  return [{ value: value as PostgresTlsPemSource, setting }];
}

/**
 * Resolve the TLS configuration for a database connection.
 *
 * Each setting is taken from the first of these that provides it:
 *   1. the `tls` option;
 *   2. the `source` record (the `credentials` option, else `process.env`):
 *      POSTGRES_TLS_MODE, POSTGRES_CA_CERTIFICATES,
 *      POSTGRES_CLIENT_CERTIFICATE, POSTGRES_CLIENT_KEY;
 *   3. the connection string's `sslmode`, `sslrootcert`, `sslcert`, `sslkey`
 *      (see {@link modeFromPostgresUrl} for how `sslmode` is read).
 * The mode defaults to `verify-full`.
 *
 * @returns `undefined` when neither of the first two sources configures TLS,
 *   in which case the adapters leave TLS to the drivers' defaults, exactly
 *   as before TLS settings existed.
 * @throws DatabaseTlsConfigurationError on an invalid or inconsistent
 *   configuration, or a certificate/key that cannot be loaded.
 */
export function resolveDatabaseTlsConfig({
  tls = {},
  source,
  postgresUrl,
  debug = false,
}: IResolveDatabaseTlsConfigOpts): ResolvedPostgresTlsConfig | undefined {
  if (typeof tls !== "object" || tls === null) {
    throw new DatabaseTlsConfigurationError(
      "The 'tls' option must be an object.",
      "tls",
    );
  }

  const explicitMode: Sourced<unknown> | undefined =
    tls.mode !== undefined
      ? { value: tls.mode, setting: "tls.mode" }
      : fromSource(source, "POSTGRES_TLS_MODE");

  let caSources: Sourced<PostgresTlsPemSource>[] =
    tls.caCertificates !== undefined
      ? optionSources(tls.caCertificates, "tls.caCertificates")
      : [fromSource(source, "POSTGRES_CA_CERTIFICATES")].filter(
          (s): s is Sourced<string> => s !== undefined,
        );

  let clientCertificate: Sourced<PostgresTlsPemSource> | undefined =
    tls.clientCertificate !== undefined
      ? { value: tls.clientCertificate, setting: "tls.clientCertificate" }
      : fromSource(source, "POSTGRES_CLIENT_CERTIFICATE");

  let clientKey: Sourced<PostgresTlsPemSource> | undefined =
    tls.clientKey !== undefined
      ? { value: tls.clientKey, setting: "tls.clientKey" }
      : fromSource(source, "POSTGRES_CLIENT_KEY");

  if (
    !explicitMode &&
    caSources.length === 0 &&
    !clientCertificate &&
    !clientKey
  ) {
    return undefined;
  }

  // TLS is configured explicitly, so the adapters will strip the TLS
  // parameters from the connection string; honor them here as fallbacks.
  const urlParams = readTlsParamsFromPostgresUrl(postgresUrl);
  if (
    caSources.length === 0 &&
    urlParams.sslrootcert &&
    // libpq's keyword for "the default trust store"
    urlParams.sslrootcert !== "system"
  ) {
    caSources = [
      { value: urlParams.sslrootcert, setting: "POSTGRES_URL sslrootcert" },
    ];
  }
  if (!clientCertificate && urlParams.sslcert) {
    clientCertificate = {
      value: urlParams.sslcert,
      setting: "POSTGRES_URL sslcert",
    };
  }
  if (!clientKey && urlParams.sslkey) {
    clientKey = { value: urlParams.sslkey, setting: "POSTGRES_URL sslkey" };
  }

  const modeSource: Sourced<PostgresTlsMode> = explicitMode
    ? { value: parseMode(explicitMode), setting: explicitMode.setting }
    : (modeFromPostgresUrl(urlParams) ?? {
        value: "verify-full",
        setting: "default",
      });
  const mode = modeSource.value;

  if (mode === "disable") {
    const ignored = [
      ...caSources.map((s) => s.setting),
      clientCertificate?.setting,
      clientKey?.setting,
    ].filter((s): s is string => s !== undefined);
    if (ignored.length > 0) {
      console.warn(
        `[SchemaVaultsDbhAdapter] TLS is disabled (${modeSource.setting}), so ${ignored.join(", ")} will be ignored.`,
      );
    }
    if (debug) {
      console.log(
        `[SchemaVaultsDbhAdapter] TLS mode: disable (${modeSource.setting})`,
      );
    }
    return { mode, caCertificateCount: 0 };
  }

  if (Boolean(clientCertificate) !== Boolean(clientKey)) {
    const [present, missing] = clientCertificate
      ? [clientCertificate.setting, "POSTGRES_CLIENT_KEY (or 'tls.clientKey')"]
      : [
          clientKey!.setting,
          "POSTGRES_CLIENT_CERTIFICATE (or 'tls.clientCertificate')",
        ];
    throw new DatabaseTlsConfigurationError(
      `${present} is set but ${missing} is not: a client certificate and its private key must be provided together.`,
      present,
    );
  }

  if (mode === "verify-ca" && caSources.length === 0) {
    throw new DatabaseTlsConfigurationError(
      `TLS mode 'verify-ca' (${modeSource.setting}) requires CA certificates: set POSTGRES_CA_CERTIFICATES (or the 'tls.caCertificates' option). ` +
        "To verify against the default trust store, use 'verify-full'.",
      modeSource.setting,
    );
  }

  const resolved: ResolvedPostgresTlsConfig = { mode, caCertificateCount: 0 };

  if (caSources.length > 0) {
    const loaded = caSources.map((s) =>
      loadPemSource(s.value, "certificate", s.setting),
    );
    resolved.caCertificates = loaded.map((l) => l.pem).join("");
    resolved.caCertificateCount = loaded.reduce((n, l) => n + l.count, 0);
  }
  if (clientCertificate && clientKey) {
    resolved.clientCertificate = loadPemSource(
      clientCertificate.value,
      "certificate",
      clientCertificate.setting,
    ).pem;
    resolved.clientKey = loadPemSource(
      clientKey.value,
      "private-key",
      clientKey.setting,
    ).pem;
  }

  if (debug) {
    const trustStore =
      caSources.length > 0
        ? `${resolved.caCertificateCount} CA certificate(s) from ${caSources.map((s) => s.setting).join(", ")}`
        : "the default trust store";
    const verification =
      mode === "require" && caSources.length === 0
        ? "server certificate NOT verified"
        : `server certificate verified against ${trustStore}` +
          (mode === "verify-full" ? " and its hostname" : " (hostname not checked)");
    console.log(
      `[SchemaVaultsDbhAdapter] TLS mode: ${mode} (${modeSource.setting}); ${verification}; client certificate: ${clientCertificate ? clientCertificate.setting : "none"}`,
    );
  }

  return resolved;
}

export default resolveDatabaseTlsConfig;
