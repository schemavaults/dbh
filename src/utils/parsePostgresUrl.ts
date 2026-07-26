export interface PostgresUrlComponents {
  POSTGRES_HOST?: string;
  POSTGRES_DATABASE?: string;
  POSTGRES_USER?: string;
  POSTGRES_PASSWORD?: string;
  POSTGRES_PORT?: number;
}

function decodeComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    // Not valid percent-encoding; treat the raw value as literal
    return value;
  }
}

/**
 * Extract connection components (host, database, user, password, port) from a
 * Postgres connection string such as
 * `postgresql://user:password@host:5432/database`.
 *
 * Components absent from the URL are omitted from the result rather than
 * defaulted, so callers can distinguish "not provided" from any value.
 *
 * @throws Error when the string cannot be parsed as a URL or does not use the
 * `postgres://` / `postgresql://` scheme.
 */
export function parsePostgresUrl(connectionUrl: string): PostgresUrlComponents {
  let parsed: URL;
  try {
    parsed = new URL(connectionUrl);
  } catch {
    throw new Error(
      "Failed to parse POSTGRES_URL as a connection string! " +
        "Expected a URL like: postgresql://user:password@host:5432/database",
    );
  }

  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(
      `Invalid POSTGRES_URL scheme '${parsed.protocol.replace(/:$/, "")}'! ` +
        "Expected a URL like: postgresql://user:password@host:5432/database",
    );
  }

  const components: PostgresUrlComponents = {};

  if (parsed.hostname) {
    components.POSTGRES_HOST = decodeComponent(parsed.hostname);
  }
  if (parsed.username) {
    components.POSTGRES_USER = decodeComponent(parsed.username);
  }
  if (parsed.password) {
    components.POSTGRES_PASSWORD = decodeComponent(parsed.password);
  }

  const databaseName = parsed.pathname.replace(/^\//, "");
  if (databaseName) {
    components.POSTGRES_DATABASE = decodeComponent(databaseName);
  }

  if (parsed.port) {
    const port = Number.parseInt(parsed.port, 10);
    if (!Number.isNaN(port)) {
      components.POSTGRES_PORT = port;
    }
  }

  return components;
}

export default parsePostgresUrl;
