# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Is

`@schemavaults/dbh` is an npm package that provides a Kysely-based adapter for connecting to Postgres databases through a Neon-compatible WebSocket proxy. It works with both Neon-hosted serverless Postgres and local Postgres instances (via a bundled WS proxy).

## Commands

Ensure dependencies are installed with `bun install` before attempting to run any other commands.

- **Build:** `bun run build` (runs tsc + tsc-alias, then cleans test files from dist/)
- **Lint:** `bun run lint` (eslint on src/)
- **Unit tests:** `bun run test` or `bun run test:unit`
- **Single test:** `bun test --test-name-pattern '<pattern>'`
- **E2E tests:** `cd tests && /bin/bash ./run_e2e_tests.sh` (requires Docker Compose — spins up postgres, ws-proxy, and test-runner containers)
- **CLI:** `bun run cli --help` locally or `bunx @schemavaults/dbh --help` remotely.

## Architecture

The core adapter is `SchemaVaultsPostgresNeonProxyAdapter<T>` (generic over Kysely table types). It wraps Kysely with a `NeonDialect` and handles credential parsing, WS proxy URL resolution, and debug logging. Consumers extend or instantiate it, passing an environment (`development|test|staging|production`), optional credentials (defaults to env vars), and an optional `wsProxyUrl` (string or generator function).

Key modules:
- `src/schemavaults-postgres-neon-proxy-adapter.ts` — the main adapter class
- `src/migrate.ts` — Kysely migration helpers (`migrate`, `reverse`), exported as a separate entrypoint (`@schemavaults/dbh/migrate`)
- `src/sql.ts` — re-exports Kysely's `sql` tag
- `src/utils/parseDatabaseCredentials.ts` — parses/validates DB credentials from an object or `process.env`
- `src/utils/resolveDatabaseTlsConfig.ts` — resolves TLS settings (`tls` option > `credentials`/env > `POSTGRES_URL` ssl params); `loadPemSource.ts` loads PEM from text, `\n`-escaped text, base64, or a file path. The `postgres` adapter passes them as pg's `ssl` and strips TLS params from the connection string (pg lets them override `ssl`); the neon-proxy adapter maps the mode to `ws://`/`wss://` and injects certificates via a wrapped WebSocket constructor (`tlsWebSocketConstructor.ts`; Bun's WebSocket or `ws`, never Node's built-in, which ignores TLS options)

The package has two export entrypoints: `.` (adapter + sql + types), `./sql` (Kysely template tag re-export), `./migrate` (migration utilities), and `./cli` (@schemavaults/dbh command-line utility).

## Versioning

Every push to `main` publishes the `package.json` version to npm and tags the `postgres-ws-proxy` image with it, so a change that ships needs a version bump. When you bump `version`, also update the version examples in README.md. The `bump-package-version` skill (`.claude/skills/bump-package-version/SKILL.md`) has the steps.

## Local Dev Environment

- Runtime/package manager: **Bun** (v1.4.5, pinned by `packageManager` in package.json; CI's setup-bun steps and the E2E Docker images read the version from there)
- TypeScript with path alias `@/*` → `src/*` (resolved by tsc-alias at build time)
- E2E tests run inside Docker containers (postgres:17.7 + a Go-based WS proxy on port 5433)

## Environment Variables

The adapter reads these from `process.env` when credentials aren't passed directly:
`POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_URL`, `POSTGRES_URL_NON_POOLING` (optional), `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_DATABASE`. TLS via `POSTGRES_TLS_MODE` (`disable` | `require` | `verify-ca` | `verify-full`), `POSTGRES_CA_CERTIFICATES`, `POSTGRES_CLIENT_CERTIFICATE`, `POSTGRES_CLIENT_KEY` (also accepted as `credentials` keys or the `tls` option); when none is set, TLS is left to the drivers' defaults. Debug mode via `SCHEMAVAULTS_DBH_DEBUG=true`. Adapter selection via `SCHEMAVAULTS_DBH_ADAPTER` (`postgres` | `postgres-neon-proxy`) — used by the CLI's `migrate`/`reverse` commands and by `createDbh` when no adapter type is passed explicitly; the CLI's `--adapter` flag takes precedence, and the CLI defaults to `postgres-neon-proxy`.
