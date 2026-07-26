import type {
  BaseInitializablePostgresDatabaseCredentials,
  PostgresDatabaseCredentials,
} from "@/types/PostgresDatabaseCredentials";
import {
  MissingDatabaseCredentialsError,
  POSTGRES_CREDENTIAL_COMPONENT_KEYS,
  REQUIRED_POSTGRES_CREDENTIAL_KEYS,
  type PostgresCredentialComponentKey,
} from "@/errors/MissingDatabaseCredentialsError";
import maybeStripQuotes from "@/utils/maybeStripQuotes";
import parsePostgresUrl, {
  type PostgresUrlComponents,
} from "@/utils/parsePostgresUrl";
import buildPostgresUrl from "./buildPostgresUrl";

function parseDatabaseCredentials(
  minimum_credentials:
    | Record<string, boolean | string | number | undefined>
    | BaseInitializablePostgresDatabaseCredentials,
  debug: boolean = false,
): PostgresDatabaseCredentials {
  if (typeof minimum_credentials !== "object") {
    throw new Error(
      "Did not receive an object to parse database credentials from!",
    );
  }

  if (
    // ensure there are no strange types in the (probably process.env) object
    Object.values(minimum_credentials).some(
      (value) =>
        typeof value !== "string" &&
        typeof value !== "undefined" &&
        typeof value !== "number" &&
        typeof value !== "boolean",
    )
  ) {
    const invalidTypes: Set<string> = new Set(
      Object.values(minimum_credentials).map((value) => typeof value),
    );
    invalidTypes.delete("undefined");
    invalidTypes.delete("string");
    invalidTypes.delete("number");
    invalidTypes.delete("boolean");
    throw new TypeError(
      "Received invalid database credentials; " +
        "expected only strings or undefined in values object provided to parse credentials from. " +
        `Received invalid types: ${Array.from(invalidTypes).join(", ")}`,
    );
  }

  const POSTGRES_URL_NON_POOLING = maybeStripQuotes(
    typeof minimum_credentials.POSTGRES_URL_NON_POOLING === "string"
      ? minimum_credentials.POSTGRES_URL_NON_POOLING
      : undefined,
  );
  if (!POSTGRES_URL_NON_POOLING) {
    if (debug) {
      console.warn(
        "POSTGRES_URL_NON_POOLING is not set in environment variables!",
      );
    }
  } else {
    if (debug) {
      console.log(
        `[SchemaVaultsPostgresNeonProxyAdapter] Using postgres no-pooling connection url POSTGRES_URL_NON_POOLING: "${POSTGRES_URL_NON_POOLING}"`,
      );
    }
  }

  const POSTGRES_URL_INPUT = maybeStripQuotes(
    typeof minimum_credentials.POSTGRES_URL === "string" &&
      minimum_credentials.POSTGRES_URL.length > 0
      ? minimum_credentials.POSTGRES_URL
      : undefined,
  );

  const components: Record<PostgresCredentialComponentKey, string | undefined> =
    {
      POSTGRES_HOST: maybeStripQuotes(
        typeof minimum_credentials.POSTGRES_HOST === "string"
          ? minimum_credentials.POSTGRES_HOST
          : undefined,
      ),
      POSTGRES_DATABASE: maybeStripQuotes(
        typeof minimum_credentials.POSTGRES_DATABASE === "string"
          ? minimum_credentials.POSTGRES_DATABASE
          : undefined,
      ),
      POSTGRES_USER: maybeStripQuotes(
        typeof minimum_credentials.POSTGRES_USER === "string"
          ? minimum_credentials.POSTGRES_USER
          : undefined,
      ),
      POSTGRES_PASSWORD: maybeStripQuotes(
        typeof minimum_credentials.POSTGRES_PASSWORD === "string"
          ? minimum_credentials.POSTGRES_PASSWORD
          : undefined,
      ),
    };

  // A POSTGRES_URL connection string can stand in for the individual
  // component variables: any component not set directly is derived from it.
  let urlComponents: PostgresUrlComponents = {};
  if (POSTGRES_URL_INPUT) {
    const someComponentMissing = POSTGRES_CREDENTIAL_COMPONENT_KEYS.some(
      (key) => !components[key],
    );
    try {
      urlComponents = parsePostgresUrl(POSTGRES_URL_INPUT);
    } catch (error) {
      if (someComponentMissing) {
        // The URL is the only possible source for the missing components, so
        // an unusable URL is fatal
        throw error;
      }
      // All components were provided directly; pass the connection string
      // through untouched (it may use a driver-specific format)
      if (debug) {
        console.warn(
          "[SchemaVaultsDbhAdapter] Could not parse POSTGRES_URL as a URL; " +
            "using the individually-set POSTGRES_* variables for connection components.",
        );
      }
    }
    for (const key of POSTGRES_CREDENTIAL_COMPONENT_KEYS) {
      if (!components[key] && urlComponents[key]) {
        components[key] = urlComponents[key];
      }
    }
  }

  const missingComponents = POSTGRES_CREDENTIAL_COMPONENT_KEYS.filter(
    (key) => !components[key],
  );
  if (missingComponents.length > 0) {
    const missing = REQUIRED_POSTGRES_CREDENTIAL_KEYS.filter((key) =>
      key === "POSTGRES_URL" ? !POSTGRES_URL_INPUT : !components[key],
    );
    throw new MissingDatabaseCredentialsError(missing);
  }

  const POSTGRES_HOST = components.POSTGRES_HOST as string;
  const POSTGRES_DATABASE = components.POSTGRES_DATABASE as string;
  const POSTGRES_USER = components.POSTGRES_USER as string;
  const POSTGRES_PASSWORD = components.POSTGRES_PASSWORD as string;

  if (debug) {
    console.log(
      `[SchemaVaultsPostgresNeonProxyAdapter] Using database POSTGRES_HOST: "${POSTGRES_HOST}"`,
    );
  }

  // Port precedence: explicit POSTGRES_PORT > port in POSTGRES_URL > 5432
  let POSTGRES_PORT: number;
  if (typeof minimum_credentials.POSTGRES_PORT === "number") {
    POSTGRES_PORT = minimum_credentials.POSTGRES_PORT;
  } else if (
    typeof minimum_credentials.POSTGRES_PORT === "string" &&
    minimum_credentials.POSTGRES_PORT.length > 0
  ) {
    POSTGRES_PORT = Number.parseInt(
      maybeStripQuotes(minimum_credentials.POSTGRES_PORT) ?? "NaN",
    );
  } else if (typeof urlComponents.POSTGRES_PORT === "number") {
    POSTGRES_PORT = urlComponents.POSTGRES_PORT;
  } else {
    POSTGRES_PORT = 5432;
  }
  if (typeof POSTGRES_PORT !== "number" || isNaN(POSTGRES_PORT)) {
    throw new Error(
      "Failed to load POSTGRES_PORT from environment variables! NaN error!",
    );
  }

  const POSTGRES_URL: string =
    POSTGRES_URL_INPUT ??
    buildPostgresUrl({
      POSTGRES_DATABASE,
      POSTGRES_HOST,
      POSTGRES_PORT,
      POSTGRES_USER,
      POSTGRES_PASSWORD,
    });
  if (!POSTGRES_URL) {
    throw new Error(
      "Failed to load POSTGRES_URL from environment variables, or to construct it from other environment variables!",
    );
  }

  if (debug) {
    console.log(
      `[SchemaVaultsPostgresNeonProxyAdapter] Using postgres connection url POSTGRES_URL: "${POSTGRES_URL}"`,
    );
  }

  return {
    POSTGRES_USER,
    POSTGRES_PASSWORD,
    POSTGRES_URL,
    POSTGRES_URL_NON_POOLING,
    POSTGRES_HOST,
    POSTGRES_PORT,
    POSTGRES_DATABASE,
  };
}

export default parseDatabaseCredentials;
