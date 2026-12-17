// schemavaults-postgres-neon-proxy-adapter.ts
// This file sets up kysely to connect to postgres via a Neon websocket proxy
// (allows database usage from a serverless/edge environment)

import { NeonDialect } from "kysely-neon";
import {
  neonConfig,
  type WebSocketConstructor,
} from "@neondatabase/serverless";
import { DatabaseTlsConfigurationError } from "@/errors/DatabaseTlsConfigurationError";
import type { ResolvedPostgresTlsConfig } from "@/types/PostgresTlsConfig";
import buildTlsConnectionOptions, {
  hasNonDefaultTlsOptions,
} from "@/utils/buildTlsConnectionOptions";
import {
  BUN_WEBSOCKET_CHECK_SERVER_IDENTITY_SINCE,
  bunWebSocketHonorsCheckServerIdentity,
  getBunVersion,
  getTlsCapableBuiltInWebSocket,
  unwrapTlsWebSocketConstructor,
  withTlsOptions,
} from "@/utils/tlsWebSocketConstructor";
import type { SchemaVaultsAppEnvironment } from "@/types/SchemaVaultsAppEnvironment";
import getPostgresNeonWsProxyUrl, {
  type WsProxyUrlGenerator,
  type IGetPostgresNeonWsProxyUrlOpts,
} from "@/utils/getPostgresNeonWsProxyUrl";
import type { IDatabaseHandler } from "@/types/IDatabaseHandler";
import parsePort from "@/utils/parsePort";
import type { IAbstractSchemaVaultsDbhAdapterConstructorOpts } from "@/adapters/abstract-schemavaults-dbh-adapter";
import AbstractSchemaVaultsDbhAdapter from "@/adapters/abstract-schemavaults-dbh-adapter";
import type { Dialect } from "kysely";

type NeonDialectConfig = ConstructorParameters<typeof NeonDialect>[0];

export interface ISchemaVaultsPostgresNeonProxyAdapterConstructorOpts extends IAbstractSchemaVaultsDbhAdapterConstructorOpts {
  /**
   * @description Pass a custom function, it will receive an object containing the 'pg_host' and 'environment' and should output the endpoint of the proxy to use
   * @example given { pg_host: 'localhost', environment: 'development' } it might return => 'localhost:5433/v1'
   */
  wsProxyUrl?: WsProxyUrlGenerator | string;

  /**
   * @description WebSocket implementation used to reach the proxy, such as
   * the `ws` package's `WebSocket`. Needed on runtimes without a global
   * `WebSocket`, and to apply CA/client certificates or a non-default TLS
   * mode on runtimes whose built-in `WebSocket` cannot take TLS options
   * (e.g. Node.js; Bun's can).
   * @default `neonConfig.webSocketConstructor` if the application set it,
   * else the runtime's built-in `WebSocket`
   */
  webSocketConstructor?: WebSocketConstructor;
}

/**
 * When TLS settings must be passed to the WebSocket implementation (custom CA
 * or client certificates, or a mode other than the default verification),
 * return a WebSocket constructor that applies them; otherwise `undefined`.
 *
 * @throws DatabaseTlsConfigurationError when no available WebSocket
 * implementation can apply them.
 */
function createTlsWebSocketConstructor(
  tls: ResolvedPostgresTlsConfig | undefined,
  webSocketConstructor: WebSocketConstructor | undefined,
): WebSocketConstructor | undefined {
  const tlsOptions = tls ? buildTlsConnectionOptions(tls) : false;
  if (!tlsOptions || !hasNonDefaultTlsOptions(tlsOptions)) {
    return undefined;
  }
  const base =
    webSocketConstructor ??
    unwrapTlsWebSocketConstructor(neonConfig.webSocketConstructor) ??
    getTlsCapableBuiltInWebSocket();
  if (!base) {
    throw new DatabaseTlsConfigurationError(
      "The configured TLS settings (CA certificates, client certificate, or TLS mode) cannot be applied to the WebSocket connection to the proxy: " +
        "this runtime's built-in WebSocket does not accept TLS options. " +
        "Pass a WebSocket implementation that does as the 'webSocketConstructor' option " +
        "(e.g. `import { WebSocket } from \"ws\"`), set `neonConfig.webSocketConstructor`, or run under Bun.",
      "webSocketConstructor",
    );
  }
  const builtIn = getTlsCapableBuiltInWebSocket();
  const bunVersion = getBunVersion();
  if (
    tlsOptions.checkServerIdentity &&
    builtIn !== undefined &&
    base === builtIn &&
    bunVersion !== undefined &&
    !bunWebSocketHonorsCheckServerIdentity(bunVersion)
  ) {
    // Fails closed: the connection is verified as with verify-full
    console.warn(
      `[SchemaVaultsPostgresNeonProxyAdapter] TLS mode '${tls!.mode}' skips the hostname check, but the built-in WebSocket of Bun ${bunVersion} cannot ` +
        `(Bun >= ${BUN_WEBSOCKET_CHECK_SERVER_IDENTITY_SINCE} can), so the proxy's certificate must also match its hostname, as with 'verify-full'. ` +
        "Upgrade Bun, or pass the `ws` package as the 'webSocketConstructor' option.",
    );
  }
  return withTlsOptions(base, tlsOptions);
}

export class SchemaVaultsPostgresNeonProxyAdapter<
  KyselyTablesType extends object,
>
  extends AbstractSchemaVaultsDbhAdapter<
    KyselyTablesType,
    ISchemaVaultsPostgresNeonProxyAdapterConstructorOpts
  >
  implements IDatabaseHandler<KyselyTablesType>
{
  protected initializeDbDialect(
    opts: Omit<
      ISchemaVaultsPostgresNeonProxyAdapterConstructorOpts,
      "credentials"
    >,
  ): Dialect {
    const debug: boolean = this.debug;
    const environment: SchemaVaultsAppEnvironment = this.env;
    const credentials = this.credentials;
    const tls = this.tls;
    const tlsWebSocketConstructor = createTlsWebSocketConstructor(
      tls,
      opts.webSocketConstructor,
    );
    const kysely_neon_dialect_config: NeonDialectConfig = {
      connectionString: credentials.POSTGRES_URL satisfies string,
      host: credentials.POSTGRES_HOST satisfies string,
      user: credentials.POSTGRES_USER satisfies string,
      password: credentials.POSTGRES_PASSWORD satisfies string,
      database: credentials.POSTGRES_DATABASE satisfies string,
      // With TLS configured, the WebSocket tunnel is what it secures (the
      // driver disables TLS inside the tunnel: neonConfig.forceDisablePgSSL)
      // Without TLS settings, hosted Neon (production and staging) gets wss://
      // and the local proxy container (development and test) gets ws://
      useSecureWebSocket: (tls
        ? tls.mode !== "disable"
        : this.env === "production" || this.env === "staging") satisfies boolean,
      port: parsePort(credentials.POSTGRES_PORT) satisfies number,
      wsProxy: (pg_host: string): string => {
        if (debug) {
          console.log(
            `[SchemaVaultsPostgresNeonProxyAdapter] NeonDialectConfig.wsProxy("${pg_host}")`,
          );
        }
        // Calculate the wsProxy url from host
        let resolvedWsProxyUrl: string;
        try {
          const wsProxyUrlGeneratorSettings: IGetPostgresNeonWsProxyUrlOpts = {
            pg_host,
            environment,
            debug: this.debug,
          };

          if (typeof opts.wsProxyUrl === "undefined" || !opts.wsProxyUrl) {
            // Default ws proxy URL generator
            resolvedWsProxyUrl = getPostgresNeonWsProxyUrl(
              wsProxyUrlGeneratorSettings,
            );
          } else if (
            typeof opts.wsProxyUrl === "string" &&
            opts.wsProxyUrl &&
            opts.wsProxyUrl.length > 0
          ) {
            resolvedWsProxyUrl = opts.wsProxyUrl;
          } else if (typeof opts.wsProxyUrl === "function" && opts.wsProxyUrl) {
            const wsProxyUrlBuilder: WsProxyUrlGenerator = opts.wsProxyUrl;
            resolvedWsProxyUrl = wsProxyUrlBuilder(wsProxyUrlGeneratorSettings);
          } else {
            throw new Error(
              `Invalid wsProxy url for host: "${pg_host}". Not a string, undefined, or function!`,
            );
          }
        } catch (error: unknown) {
          console.error(
            `[SchemaVaultsPostgresNeonProxyAdapter] NeonDialectConfig.wsProxy("${pg_host}") => Failure: `,
            error,
          );
          throw new Error(
            `Failed to calculate wsProxy url for host: "${pg_host}"`,
          );
        }

        if (this.debug) {
          console.log(
            `[SchemaVaultsPostgresNeonProxyAdapter] NeonDialectConfig.wsProxy("${pg_host}") => `,
            resolvedWsProxyUrl,
          );
        }

        return resolvedWsProxyUrl;
      },
    };

    // kysely-neon copies this config onto the process-global `neonConfig`
    // when the dialect initializes. Resolve the constructor at that moment
    // so that a TLS-configured constructor installed by another adapter
    // instance is never inherited by this one, while a constructor the
    // application set on `neonConfig` itself stays in place.
    Object.defineProperty(kysely_neon_dialect_config, "webSocketConstructor", {
      enumerable: true,
      configurable: true,
      get: (): WebSocketConstructor | undefined =>
        tlsWebSocketConstructor ??
        opts.webSocketConstructor ??
        unwrapTlsWebSocketConstructor(neonConfig.webSocketConstructor),
    });
    if (this.debug && tlsWebSocketConstructor) {
      console.log(
        "[SchemaVaultsPostgresNeonProxyAdapter] Applying the configured TLS settings to WebSocket connections to the proxy",
      );
    }

    if (this.debug) {
      kysely_neon_dialect_config.pipelineTLS = false;
      kysely_neon_dialect_config.pipelineConnect = false;
    }

    if (this.debug) {
      console.log(
        "[SchemaVaultsPostgresNeonProxyAdapter] Kysely Neon DB adapter configuration: ",
        kysely_neon_dialect_config,
      );
    }

    const dialect: Dialect = new NeonDialect(kysely_neon_dialect_config);
    return dialect;
  }

  public constructor(
    opts: ISchemaVaultsPostgresNeonProxyAdapterConstructorOpts,
  ) {
    super(opts);
    if (this.debug) {
      console.log(
        "[SchemaVaultsPostgresNeonProxyAdapter] Initialized SchemaVaults x Kysely x Neon database adapter in environment: ",
        this.env,
      );
    }
  }
}

export default SchemaVaultsPostgresNeonProxyAdapter;

export type {
  WsProxyUrlGenerator,
  IGetPostgresNeonWsProxyUrlOpts,
} from "@/utils/getPostgresNeonWsProxyUrl";
