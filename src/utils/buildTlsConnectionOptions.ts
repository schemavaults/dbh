import type {
  PostgresTlsConnectionOptions,
  ResolvedPostgresTlsConfig,
} from "@/types/PostgresTlsConfig";

/**
 * Accept any certificate that chains to a trusted CA, whatever host it was
 * issued for (`rejectUnauthorized` still enforces the chain).
 */
function skipHostnameVerification(): undefined {
  return undefined;
}

/**
 * Translate a resolved TLS configuration into Node `tls.connect()` options,
 * the shape taken by `pg`'s `ssl` option and by WebSocket implementations.
 *
 * @returns `false` when TLS is disabled.
 */
export function buildTlsConnectionOptions(
  tls: ResolvedPostgresTlsConfig,
): PostgresTlsConnectionOptions | false {
  if (tls.mode === "disable") {
    return false;
  }

  const options: PostgresTlsConnectionOptions = { rejectUnauthorized: true };
  if (tls.caCertificates) {
    options.ca = tls.caCertificates;
  }
  if (tls.clientCertificate && tls.clientKey) {
    options.cert = tls.clientCertificate;
    options.key = tls.clientKey;
  }

  if (tls.mode === "require" && !tls.caCertificates) {
    // Encrypt only: libpq's `require` without a root certificate
    options.rejectUnauthorized = false;
  } else if (tls.mode === "require" || tls.mode === "verify-ca") {
    // libpq's `require` with a root certificate behaves like `verify-ca`
    options.checkServerIdentity = skipHostnameVerification;
  }

  return options;
}

/**
 * Whether the options differ from a client's defaults (verify the server
 * against the default trust store, no client certificate), i.e. whether they
 * must be passed to the client for the connection to behave as configured.
 */
export function hasNonDefaultTlsOptions(
  options: PostgresTlsConnectionOptions,
): boolean {
  return (
    options.rejectUnauthorized === false ||
    options.ca !== undefined ||
    options.cert !== undefined ||
    options.checkServerIdentity !== undefined
  );
}

export default buildTlsConnectionOptions;
