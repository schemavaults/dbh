import type {
  BaseInitializablePostgresDatabaseCredentials,
  PostgresDatabaseCredentials,
} from "@/types/PostgresDatabaseCredentials";
import { IDatabaseHandler } from "@/types/IDatabaseHandler";
import type {
  PostgresTlsOptions,
  ResolvedPostgresTlsConfig,
} from "@/types/PostgresTlsConfig";
import {
  isValidAppEnvironment,
  type SchemaVaultsAppEnvironment,
} from "@/types/SchemaVaultsAppEnvironment";
import isDbhInDebugMode from "@/utils/isDbhInDebugMode";
import parseDatabaseCredentials from "@/utils/parseDatabaseCredentials";
import parseDatabaseCredentialsFromEnv from "@/utils/parseDatabaseCredentialsFromEnv";
import resolveDatabaseTlsConfig from "@/utils/resolveDatabaseTlsConfig";
import type { Dialect } from "kysely";
import { Kysely, type KyselyConfig } from "kysely";

export interface IAbstractSchemaVaultsDbhAdapterConstructorOpts {
  /**
   * @description SchemaVaultsAppEnvironment.
   * @example 'development' 'test' 'staging' 'production'
   */
  environment: SchemaVaultsAppEnvironment;

  /**
   * @description PostgresDatabaseCredentials.
   * @default loaded from environment variables if not supplied
   */
  credentials?: BaseInitializablePostgresDatabaseCredentials;

  /**
   * @description TLS settings: mode, trusted CA certificates, and a client
   * certificate/key for mutual TLS. Each field overrides the matching
   * POSTGRES_TLS_MODE / POSTGRES_CA_CERTIFICATES / POSTGRES_CLIENT_CERTIFICATE
   * / POSTGRES_CLIENT_KEY key, read from `credentials` if supplied, else from
   * environment variables.
   * @default loaded from `credentials` or environment variables; when none
   * are set, TLS is left to the driver's defaults
   */
  tls?: PostgresTlsOptions;
}

export default abstract class AbstractSchemaVaultsDbhAdapter<
  KyselyTablesType extends object,
  TConstructorOpts extends IAbstractSchemaVaultsDbhAdapterConstructorOpts =
    IAbstractSchemaVaultsDbhAdapterConstructorOpts,
> implements IDatabaseHandler<KyselyTablesType> {
  protected readonly credentials: PostgresDatabaseCredentials;
  /**
   * Resolved TLS settings, or `undefined` when none were configured (TLS is
   * then left to the driver's defaults).
   */
  protected readonly tls: ResolvedPostgresTlsConfig | undefined;
  protected readonly kysely_db: Kysely<KyselyTablesType>;
  protected readonly env: SchemaVaultsAppEnvironment;
  protected readonly debug: boolean;

  public constructor(opts: TConstructorOpts) {
    // parse SCHEMAVAULTS_APP_ENVIRONMENT
    if (!isValidAppEnvironment(opts.environment)) {
      throw new TypeError("Invalid SCHEMAVAULTS_APP_ENVIRONMENT!");
    }
    this.env = opts.environment satisfies SchemaVaultsAppEnvironment;

    // checks if 'SCHEMAVAULTS_DBH_DEBUG="true"' is set in env vars, or defaults to yes if in dev/test/staging environment
    this.debug = isDbhInDebugMode(this.env);

    let credentials: PostgresDatabaseCredentials | undefined = undefined;
    if (opts.credentials) {
      if (typeof opts.credentials !== "object") {
        throw new TypeError("'credentials' is truthy but not an object!");
      }
      credentials = parseDatabaseCredentials(opts.credentials, this.debug);
    } else {
      credentials = parseDatabaseCredentialsFromEnv(process.env, this.debug);
    }
    if (!credentials) {
      throw new Error(
        "Failed to parse database credentials from options or environment variables!",
      );
    }
    this.credentials = credentials;

    // TLS settings are read from the same place as the credentials
    this.tls = resolveDatabaseTlsConfig({
      tls: opts.tls,
      source: opts.credentials ?? process.env,
      postgresUrl: credentials.POSTGRES_URL,
      debug: this.debug,
    });

    const dialect: Dialect = this.initializeDbDialect(opts);

    const kysely_configuration: KyselyConfig = {
      dialect,
      log: ["query", "error"],
    };

    this.kysely_db = new Kysely<KyselyTablesType>(kysely_configuration);
  }

  protected abstract initializeDbDialect(
    opts: Omit<TConstructorOpts, "credentials" | "environment" | "tls">,
  ): Dialect;

  public get db(): Kysely<KyselyTablesType> {
    return this.kysely_db;
  }

  public async destroy(): Promise<void> {
    return await this.kysely_db.destroy();
  }

  public async [Symbol.asyncDispose](): Promise<void> {
    return await this.destroy();
  }
}
