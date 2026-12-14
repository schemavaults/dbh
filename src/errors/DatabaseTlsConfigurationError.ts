/**
 * Thrown when the TLS configuration (from the `tls` option, the `credentials`
 * option or environment variables) is invalid or cannot be applied: an
 * unknown TLS mode, an unreadable or malformed certificate, a client
 * certificate without its key, and so on.
 */
export class DatabaseTlsConfigurationError extends Error {
  /**
   * The setting at fault, e.g. `POSTGRES_CA_CERTIFICATES` or
   * `tls.caCertificates`, when the error concerns a single setting.
   */
  public readonly setting: string | undefined;

  public constructor(message: string, setting?: string) {
    super(message);
    this.name = "DatabaseTlsConfigurationError";
    this.setting = setting;
  }
}

export default DatabaseTlsConfigurationError;
