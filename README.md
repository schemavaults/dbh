# @schemavaults/dbh

[![npm version](https://img.shields.io/npm/v/@schemavaults/dbh?logo=npm)](https://www.npmjs.com/package/@schemavaults/dbh)

Published on npm as [`@schemavaults/dbh`](https://www.npmjs.com/package/@schemavaults/dbh).

## About

This package makes it easy to connect to a Postgres instance and run queries using the 'Kysely' type-safe query builder-- whether it's a local Postgres container or a serverless [Neon](https://neon.com/)-hosted Postgres container.

## Highlighted Dependencies

- [kysely](https://www.kysely.dev/) - TypeScript SQL query builder ([GitHub Repo](https://github.com/kysely-org/kysely))
- [neon](https://neon.com/) - Serverless Postgres ([@neondatabase/serverless driver GitHub Repo](https://github.com/neondatabase/serverless))
- [kysely-neon](https://github.com/seveibar/kysely-neon) - Kysely Dialect for using @neondatabase/serverless

## Usage

While `@schemavaults/dbh` can be used in development or production, this repository also contains tools to run your postgres database locally.

### In your docker-compose.yml

Ensure that you have both `postgres` and a `postgres-ws-proxy` containers running with Docker. For an example, see the e2e test `docker-compose.yml` file: [./tests/docker-compose.yml](./tests/docker-compose.yml)

You'll likely want to replace the `build:` sections for the services in the e2e test example `.yml` file with `image:`. For example, use `image: postgres:17.7` for the `postgres` service. For the proxy, you can pull the docker image from `ghcr.io/schemavaults/dbh/postgres-ws-proxy`; use the version number equal to your `@schemavaults/dbh` npm package installation:
```md
# NPM Package: @schemavaults/dbh@0.15.1 => ghcr.io/schemavaults/dbh/postgres-ws-proxy:0.15.1
```

### In your application server code

Set up an adapter based on your requirements (whether you need serverless/edge access to the database or whether using a standard ).

For an example, see the e2e test file: [./src/tests/e2e/ConnectToLocalDatabase.test.ts](./src/tests/e2e/ConnectToLocalDatabase.test.ts)

You may need to define a custom `WsProxyUrlGenerator` function to determine how the `postgres-ws-proxy` can be reached.

### From your command-line

#### CLI Help Command
```bash
# run migrations (and more) from the cli
npx @schemavaults/dbh --help
# or `bun run cli --help` if you have the dbh source repository as your working directory
```

#### Validate the shape of a migrations directory
```bash
# assert the migrations directory is well-formed:
#  - non-empty
#  - every file is prefixed with a 5-digit migration number (e.g. 00000-my-migration.ts)
#  - every module exports an up() and down() function
#  - there are no duplicate migration numbers (branch collisions, e.g. 00040-a.ts and 00040-b.ts)
# exits 0 when the directory is valid, non-zero otherwise.
bunx @schemavaults/dbh validate-migration-directory ./src/db/migrations

# treat duplicate migration numbers as warnings instead of errors (still exits 0)
bunx @schemavaults/dbh validate-migration-directory ./src/db/migrations --duplicates-as-warnings
```

Migration sources that import through tsconfig path aliases (e.g.
`import { sql } from "@/sql"`) are supported: validation discovers the nearest
`tsconfig.json` declaring `compilerOptions.paths` (walking up from the
migrations directory, following `extends` chains) and applies those aliases
when importing each migration module. Point at a specific config with
`--tsconfig`:

```bash
bunx @schemavaults/dbh validate-migration-directory ./src/db/migrations --tsconfig ./tsconfig.json
```

Alias-aware validation works under Bun and under Node.js >= 22.15 (Node.js
also needs >= 22.18 / >= 23.6 to import TypeScript migration sources at all);
on older Node.js versions a warning is reported and aliased imports may fail.

#### Build example database migrations with the CLI
```bash
mkdir ./tests/tmp

# compile TypeScript Kysely migrations to JavaScript (Bun is used for building migrations)
bunx @schemavaults/dbh build-db-migrations ./src/tests/example-migrations \
  --outdir ./tests/tmp/example-compiled-migrations \
  --sql-module ./src/sql.ts \
  --sql-outdir ./tests/tmp/

# apply built migrations to database (NodeJS is used for applying migrations)
npx @schemavaults/dbh migrate ./tests/tmp/example-compiled-migrations --environment production --env-file ./.env.production
  
rm -rf ./tests/tmp
```

#### Choosing a database adapter

The `migrate` and `reverse` commands accept an `-a, --adapter <adapter>` flag to select which database adapter is used:

- `postgres` — direct Postgres connection via a `pg` connection pool
- `postgres-neon-proxy` — Postgres connection tunneled through a Neon-compatible WebSocket proxy

```bash
# apply migrations over a direct postgres connection
npx @schemavaults/dbh migrate ./migrations --environment development --adapter postgres

# or select the adapter via environment variable instead of the flag
SCHEMAVAULTS_DBH_ADAPTER="postgres" npx @schemavaults/dbh migrate ./migrations --environment development
```

The adapter is resolved in the following order of precedence:

1. the explicit `--adapter` CLI flag
2. the `SCHEMAVAULTS_DBH_ADAPTER` environment variable (also honoured when defined in an `--env-file`)
3. `postgres-neon-proxy` (the default, matching historical CLI behavior)

The `createDbh()` factory honours the same environment variable when an adapter type is not explicitly set:

```ts
import createDbh from "@schemavaults/dbh/create-dbh";

// e.g. SCHEMAVAULTS_DBH_ADAPTER="postgres"
await using dbh = await createDbh(undefined, { environment: "development" });
```

Note that `createDbh()` has no default adapter: if no adapter type is passed and `SCHEMAVAULTS_DBH_ADAPTER` is unset (or set to an unrecognized value), it throws.

## Required Environment Variables

Database credentials can be supplied in either of two ways.

**Option 1 — a full connection string.** The host, database, user, password, and port are derived from it:
```bash
POSTGRES_URL="postgresql://user:password@host:5432/database"
```

**Option 2 — the individual variables.** `POSTGRES_URL` is constructed from these:
```bash
POSTGRES_HOST=""
POSTGRES_DATABASE=""
POSTGRES_USER=""
POSTGRES_PASSWORD=""
```

The two can be mixed: any variable set individually takes precedence over the corresponding component of `POSTGRES_URL`, and components absent from the URL are filled in from the individual variables.

If neither option is satisfied, the adapter throws a `MissingDatabaseCredentialsError` listing every unresolved variable, and the CLI prints the same information and exits non-zero.

### Optional Environment Variables

```bash
# Connection port; defaults to the port in POSTGRES_URL, or 5432
POSTGRES_PORT="5432"

# Direct (non-pooled) connection string
POSTGRES_URL_NON_POOLING=""

# Which database adapter to use when one is not explicitly selected
# (via the CLI's --adapter flag or createDbh()'s adapter_type argument):
#   "postgres" | "postgres-neon-proxy"
SCHEMAVAULTS_DBH_ADAPTER=""

# Enable verbose adapter logging ("true" | "false");
# defaults to enabled outside of the production environment
SCHEMAVAULTS_DBH_DEBUG=""
```

### TLS / CA certificates

TLS is configured with four optional variables, read when the database handle is initialized:

```bash
# TLS mode: "disable" | "require" | "verify-ca" | "verify-full"
# (defaults to "verify-full" once any certificate below is set)
POSTGRES_TLS_MODE="verify-full"

# Trusted CA certificate(s): one or more PEM certificates (e.g. your provider's CA bundle)
POSTGRES_CA_CERTIFICATES="./certs/ca-bundle.pem"

# Client certificate and unencrypted private key, for mutual TLS (set both or neither)
POSTGRES_CLIENT_CERTIFICATE=""
POSTGRES_CLIENT_KEY=""
```

Each certificate or key value may be:

- a **path** to a PEM file (needs a runtime with filesystem access);
- **PEM text**, either multi-line or on one line with newlines escaped as `\n` (convenient in `.env` files and secret managers);
- **base64-encoded** PEM text.

The modes follow [libpq's `sslmode`](https://www.postgresql.org/docs/current/libpq-ssl.html#LIBPQ-SSL-PROTECTION):

| Mode | Encrypted | Server certificate verified against | Hostname checked |
| --- | --- | --- | --- |
| `disable` | no | — | — |
| `require` | yes | nothing; or `POSTGRES_CA_CERTIFICATES` when set (then same as `verify-ca`) | no |
| `verify-ca` | yes | `POSTGRES_CA_CERTIFICATES` (required) | no |
| `verify-full` | yes | `POSTGRES_CA_CERTIFICATES`, or the runtime's default trust store | yes |

libpq's `allow` and `prefer` are not supported, because the drivers cannot fall back to an unencrypted connection.

In code, pass the same settings as the `tls` option. Each field overrides its environment variable:

```ts
import createDbh from "@schemavaults/dbh/create-dbh";

await using dbh = await createDbh("postgres", {
  environment: "production",
  tls: {
    mode: "verify-full",
    caCertificates: [process.env.RDS_CA_BUNDLE!, "./certs/internal-ca.pem"],
    clientCertificate: "./certs/client.crt",
    clientKey: "./certs/client.key",
  },
});
```

TLS settings come from the same place as the credentials: the `credentials` option when it is passed (it accepts the `POSTGRES_TLS_MODE`, `POSTGRES_CA_CERTIFICATES`, `POSTGRES_CLIENT_CERTIFICATE` and `POSTGRES_CLIENT_KEY` keys), otherwise environment variables. An invalid setting fails initialization with a `DatabaseTlsConfigurationError` that names the setting. The CLI reports it and exits non-zero.

**Interaction with `POSTGRES_URL`.** When any of the settings above is given, they take over TLS from the connection string's `sslmode`, `sslrootcert`, `sslcert` and `sslkey` parameters, which become fallbacks for settings you have not set. A URL `sslmode` of `require` (the default in most hosting providers' connection strings), `prefer` or `allow` is read as `verify-full`, so adding a CA certificate never turns the hostname check off. Set `POSTGRES_TLS_MODE` to choose a weaker mode explicitly. With none of the settings given, TLS is left to the drivers exactly as in previous versions.

**`postgres-neon-proxy` adapter.** Here TLS secures the WebSocket connection to the proxy (`wss://`), and the driver disables TLS inside the tunnel. With TLS settings present, `disable` selects `ws://` and every other mode `wss://`, in any environment. Without them, `wss://` is used in `production` only, as before. Custom CA or client certificates, `require` and `verify-ca` must be passed to the WebSocket implementation:

- **Bun**: works out of the box. Skipping the hostname check (`verify-ca`, or `require` with CA certificates) needs Bun >= 1.4.4. Older versions' `WebSocket` always checks it, so on them the proxy's certificate must also match its hostname, and the adapter warns about it.
- **Node.js**: its built-in `WebSocket` cannot take TLS options, so the adapter throws rather than silently ignoring them. Pass the [`ws`](https://www.npmjs.com/package/ws) package instead, either as the `webSocketConstructor` option or by setting `neonConfig.webSocketConstructor`:

  ```ts
  import { WebSocket } from "ws";

  await using dbh = await createDbh("postgres-neon-proxy", {
    environment: "production",
    webSocketConstructor: WebSocket,
  });
  ```

  To run the CLI's `migrate`/`reverse` this way, run it under Bun (`bunx --bun @schemavaults/dbh ...`), or use `--adapter postgres`.

The Neon driver keeps its WebSocket settings in process-wide state. Processes that talk to several databases through this adapter at the same time should give them the same TLS settings.

## Examples / Integration Tests

See the [`tests` docker-compose.yml](./tests/docker-compose.yml) file for an example of:
- a [postgres container](./postgres/Dockerfile) (runs on port `5432`).
- a [postgres-ws-proxy container](./postgres-ws-proxy/Dockerfile); that proxies HTTP traffic to the Postgres container via custom TCP protocol (runs on port `5433`).
- a [test container](./tests/Dockerfile), that uses the `@schemavaults/dbh` package to execute test queries in this containerized database setup.

If you have [docker compose](https://docs.docker.com/compose/) installed you can use the helper script to run the tests:
```bash
cd ./tests && /bin/bash ./run_e2e_tests.sh
```

## GitHub Repository

[https://github.com/schemavaults/dbh](https://github.com/schemavaults/dbh)
