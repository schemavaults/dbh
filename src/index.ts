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

// Error thrown when required database credentials are absent from both the
// credentials option and environment variables; lists every missing key
export {
  MissingDatabaseCredentialsError,
  REQUIRED_POSTGRES_CREDENTIAL_KEYS,
} from "@/errors/MissingDatabaseCredentialsError";
export type { RequiredPostgresCredentialKey } from "@/errors/MissingDatabaseCredentialsError";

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
