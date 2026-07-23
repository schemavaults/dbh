/**
 * Environment variables (or `credentials` option keys) that must be present
 * to construct a database connection. `POSTGRES_PORT`, `POSTGRES_URL`, and
 * `POSTGRES_URL_NON_POOLING` are optional: the port defaults to 5432 and the
 * URL is constructed from the required values when not provided.
 */
export const REQUIRED_POSTGRES_CREDENTIAL_KEYS = [
  "POSTGRES_HOST",
  "POSTGRES_DATABASE",
  "POSTGRES_USER",
  "POSTGRES_PASSWORD",
  "POSTGRES_URL"
] as const;

export type RequiredPostgresCredentialKey =
  (typeof REQUIRED_POSTGRES_CREDENTIAL_KEYS)[number];

/**
 * Thrown when one or more required database credential values are absent from
 * both the provided credentials object and the environment. Lists every
 * missing key at once (rather than only the first), so callers can fix their
 * configuration in a single pass.
 */
export class MissingDatabaseCredentialsError extends Error {
  /** Names of the required credential keys that were not set. */
  public readonly missing: readonly string[];

  public constructor(missing: readonly string[]) {
    const plural = missing.length === 1 ? "" : "s";
    super(
      `Missing required database credential environment variable${plural}: ${missing.join(", ")}`,
    );
    this.name = "MissingDatabaseCredentialsError";
    this.missing = missing;
  }
}

export default MissingDatabaseCredentialsError;
