/**
 * Environment variables (or `credentials` option keys) involved in satisfying
 * the database connection requirements. Credentials are satisfied by EITHER:
 *   - `POSTGRES_URL` — a full connection string
 *     (e.g. `postgresql://user:password@host:5432/database`), from which any
 *     unset component variables are derived; OR
 *   - all of `POSTGRES_HOST`, `POSTGRES_DATABASE`, `POSTGRES_USER`, and
 *     `POSTGRES_PASSWORD`, from which `POSTGRES_URL` is constructed.
 *
 * `POSTGRES_PORT` (defaults to 5432, or the port in `POSTGRES_URL`) and
 * `POSTGRES_URL_NON_POOLING` are always optional.
 */
export const REQUIRED_POSTGRES_CREDENTIAL_KEYS = [
  "POSTGRES_HOST",
  "POSTGRES_DATABASE",
  "POSTGRES_USER",
  "POSTGRES_PASSWORD",
  "POSTGRES_URL",
] as const;

export type RequiredPostgresCredentialKey =
  (typeof REQUIRED_POSTGRES_CREDENTIAL_KEYS)[number];

/**
 * The individual component variables that must all be resolvable — either set
 * directly or derived from `POSTGRES_URL` — for a connection to be possible.
 */
export const POSTGRES_CREDENTIAL_COMPONENT_KEYS = [
  "POSTGRES_HOST",
  "POSTGRES_DATABASE",
  "POSTGRES_USER",
  "POSTGRES_PASSWORD",
] as const;

export type PostgresCredentialComponentKey =
  (typeof POSTGRES_CREDENTIAL_COMPONENT_KEYS)[number];

/**
 * Thrown when the database credentials provided (via the credentials option
 * or environment variables) are insufficient to establish a connection.
 * Lists every unresolved key at once (rather than only the first), so callers
 * can fix their configuration in a single pass.
 */
export class MissingDatabaseCredentialsError extends Error {
  /**
   * Names of the credential keys that could not be resolved. Includes
   * `POSTGRES_URL` when no connection string was provided; component keys
   * (host/database/user/password) appear when they are neither set directly
   * nor derivable from a provided `POSTGRES_URL`.
   */
  public readonly missing: readonly string[];

  public constructor(missing: readonly string[]) {
    const plural = missing.length === 1 ? "" : "s";
    super(
      `Missing required database credential environment variable${plural}: ${missing.join(", ")}. ` +
        "Provide either POSTGRES_URL (a full connection string), or all of: " +
        `${POSTGRES_CREDENTIAL_COMPONENT_KEYS.join(", ")}.`,
    );
    this.name = "MissingDatabaseCredentialsError";
    this.missing = missing;
  }
}

export default MissingDatabaseCredentialsError;
