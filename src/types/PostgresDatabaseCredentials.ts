declare global {
  namespace NodeJS {
    interface ProcessEnv {
      POSTGRES_USER: string;
      POSTGRES_PASSWORD: string;
      POSTGRES_URL: string;
      POSTGRES_URL_NON_POOLING?: string | undefined;
      POSTGRES_HOST: string;
      POSTGRES_PORT: string;
      POSTGRES_DATABASE: string;
    }
  }
}

export interface PostgresDatabaseCredentials {
  POSTGRES_USER: string;
  POSTGRES_PASSWORD: string;
  POSTGRES_URL: string;
  POSTGRES_URL_NON_POOLING?: string;
  POSTGRES_HOST: string;
  POSTGRES_PORT: number | string;
  POSTGRES_DATABASE: string;
}

/**
 * Credentials accepted when initializing an adapter. All keys are optional at
 * the type level; at runtime, `parseDatabaseCredentials` requires EITHER
 * `POSTGRES_URL` (a full connection string, from which unset components are
 * derived) OR all of `POSTGRES_HOST`, `POSTGRES_DATABASE`, `POSTGRES_USER`,
 * and `POSTGRES_PASSWORD`, and throws a `MissingDatabaseCredentialsError`
 * listing every unresolved key otherwise.
 */
export interface BaseInitializablePostgresDatabaseCredentials
  extends Partial<PostgresDatabaseCredentials> {}
