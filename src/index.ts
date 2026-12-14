// index.ts

export { default as default, default as createDbh } from "./create-dbh";

// Adapter type discriminator ("postgres" | "postgres-neon-proxy") + helpers
// for resolving it from the SCHEMAVAULTS_DBH_ADAPTER environment variable
export {
  isValidDbhAdapterType,
  SCHEMAVAULTS_DBH_ADAPTER_TYPES,
} from "@/types/SchemaVaultsDbhAdapterType";
export type { SchemaVaultsDbhAdapterType } from "@/types/SchemaVaultsDbhAdapterType";
export { getDbhAdapterTypeFromEnv } from "@/utils/getDbhAdapterTypeFromEnv";

// Error thrown when the provided credentials (credentials option or env vars)
// are insufficient to connect — i.e. neither POSTGRES_URL nor the full set of
// component variables is available; lists every unresolved key
export {
  MissingDatabaseCredentialsError,
  POSTGRES_CREDENTIAL_COMPONENT_KEYS,
  REQUIRED_POSTGRES_CREDENTIAL_KEYS,
} from "@/errors/MissingDatabaseCredentialsError";
export type {
  PostgresCredentialComponentKey,
  RequiredPostgresCredentialKey,
} from "@/errors/MissingDatabaseCredentialsError";

// TLS configuration: modes (libpq sslmode semantics), the environment
// variables / credentials keys that configure TLS, and the programmatic `tls`
// adapter option. DatabaseTlsConfigurationError is thrown when the TLS
// settings are invalid or cannot be applied.
export {
  isValidPostgresTlsMode,
  POSTGRES_TLS_ENV_VARS,
  POSTGRES_TLS_MODES,
} from "@/types/PostgresTlsConfig";
export type {
  PostgresTlsEnvironmentVariables,
  PostgresTlsEnvVar,
  PostgresTlsMode,
  PostgresTlsOptions,
  PostgresTlsPemSource,
} from "@/types/PostgresTlsConfig";
export { DatabaseTlsConfigurationError } from "@/errors/DatabaseTlsConfigurationError";

// Postgres Neon Proxy Adapter (for use in serverless environments)
export { SchemaVaultsPostgresNeonProxyAdapter } from "@/adapters/schemavaults-postgres-neon-proxy-adapter";
export type {
  WsProxyUrlGenerator,
  IGetPostgresNeonWsProxyUrlOpts,
} from "@/adapters/schemavaults-postgres-neon-proxy-adapter";

// Postgres Adapter (for use in standard Node.js environments)
export { SchemaVaultsPostgresAdapter } from "@/adapters/schemavaults-postgres-adapter";

// Kysely SQL builder + types
export { sql } from "./sql";
export type * from "kysely";
