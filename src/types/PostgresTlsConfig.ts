/**
 * TLS modes, following libpq's `sslmode` semantics
 * (https://www.postgresql.org/docs/current/libpq-ssl.html#LIBPQ-SSL-PROTECTION):
 *
 * - `disable`     — no TLS.
 * - `require`     — TLS, but the server certificate is not verified. If CA
 *                   certificates are provided, behaves like `verify-ca`
 *                   (matching libpq when a root certificate is present).
 * - `verify-ca`   — TLS; the server certificate must chain to one of the
 *                   provided CA certificates (hostname is not checked).
 *                   Requires CA certificates.
 * - `verify-full` — TLS; the server certificate must chain to a trusted CA
 *                   (the provided CA certificates, or the runtime's default
 *                   trust store when none are provided) and match the host.
 *
 * libpq's `allow` and `prefer` modes are not supported: they rely on
 * falling back to a plaintext connection, which the underlying drivers
 * cannot do.
 */
export const POSTGRES_TLS_MODES = [
  "disable",
  "require",
  "verify-ca",
  "verify-full",
] as const;

export type PostgresTlsMode = (typeof POSTGRES_TLS_MODES)[number];

export function isValidPostgresTlsMode(
  mode: unknown,
): mode is PostgresTlsMode {
  return (
    typeof mode === "string" &&
    (POSTGRES_TLS_MODES satisfies readonly string[] as readonly string[]).includes(
      mode,
    )
  );
}

/**
 * Environment variables (or `credentials` option keys) that configure TLS.
 *
 * Certificate and key values may each be given as:
 *   - PEM text (literal newlines, or `\n`-escaped on a single line);
 *   - base64-encoded PEM text; or
 *   - a path to a PEM file (requires a runtime with filesystem access).
 */
export const POSTGRES_TLS_ENV_VARS = [
  "POSTGRES_TLS_MODE",
  "POSTGRES_CA_CERTIFICATES",
  "POSTGRES_CLIENT_CERTIFICATE",
  "POSTGRES_CLIENT_KEY",
] as const;

export type PostgresTlsEnvVar = (typeof POSTGRES_TLS_ENV_VARS)[number];

export interface PostgresTlsEnvironmentVariables {
  /** One of {@link POSTGRES_TLS_MODES}. */
  POSTGRES_TLS_MODE?: string;
  /** Trusted CA certificate(s): one or more concatenated PEM certificates. */
  POSTGRES_CA_CERTIFICATES?: string;
  /** Client certificate (PEM) for mutual TLS. Requires POSTGRES_CLIENT_KEY. */
  POSTGRES_CLIENT_CERTIFICATE?: string;
  /** Unencrypted client private key (PEM) for mutual TLS. Requires POSTGRES_CLIENT_CERTIFICATE. */
  POSTGRES_CLIENT_KEY?: string;
}

declare global {
  namespace NodeJS {
    interface ProcessEnv extends PostgresTlsEnvironmentVariables {}
  }
}

/**
 * A certificate or key: PEM text, base64-encoded PEM text, a path to a PEM
 * file, or the raw bytes of a PEM file.
 */
export type PostgresTlsPemSource = string | Uint8Array;

/**
 * Programmatic TLS configuration, accepted as the `tls` adapter option. Each
 * field overrides the matching environment variable / `credentials` key.
 */
export interface PostgresTlsOptions {
  /**
   * @default "verify-full" when any certificate is configured; otherwise
   * TLS is left to the driver's defaults (see README).
   */
  mode?: PostgresTlsMode;
  /** Overrides POSTGRES_CA_CERTIFICATES. Each entry may hold several PEM certificates. */
  caCertificates?: PostgresTlsPemSource | readonly PostgresTlsPemSource[];
  /** Overrides POSTGRES_CLIENT_CERTIFICATE. */
  clientCertificate?: PostgresTlsPemSource;
  /** Overrides POSTGRES_CLIENT_KEY. */
  clientKey?: PostgresTlsPemSource;
}

/** TLS configuration after resolving every source and loading certificates. */
export interface ResolvedPostgresTlsConfig {
  mode: PostgresTlsMode;
  /** PEM bundle of every trusted CA certificate, if any were provided. */
  caCertificates?: string;
  /** Number of certificates in {@link caCertificates}. */
  caCertificateCount: number;
  clientCertificate?: string;
  clientKey?: string;
}

/**
 * TLS options in the shape accepted by Node's `tls.connect()` — and so by
 * `pg`'s `ssl` option, Bun's `WebSocket` `tls` option and the `ws` package.
 */
export interface PostgresTlsConnectionOptions {
  rejectUnauthorized: boolean;
  ca?: string;
  cert?: string;
  key?: string;
  checkServerIdentity?: (hostname: string, cert: unknown) => Error | undefined;
}
