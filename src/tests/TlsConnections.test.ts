// Real TLS handshakes against in-process servers using certificates generated
// for the run, so the TLS settings are verified end to end without a
// database:
//   - a fake Postgres server that performs Postgres' SSLRequest negotiation,
//     upgrades to TLS, and answers the startup message with a sentinel error;
//   - a wss:// proxy (like the Neon WebSocket proxy) relaying to that server.
// A query whose error is the sentinel therefore made it through every layer.

import { serve, version as bunVersion } from "bun";
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import net from "net";
import tls from "tls";
import { neonConfig } from "@neondatabase/serverless";
import createDbh from "@/create-dbh";
import { DatabaseTlsConfigurationError } from "@/errors/DatabaseTlsConfigurationError";
import { sql } from "@/sql";
import type { IDatabaseHandler } from "@/types/IDatabaseHandler";
import type { PostgresTlsOptions } from "@/types/PostgresTlsConfig";
import {
  BUN_WEBSOCKET_CHECK_SERVER_IDENTITY_SINCE,
  bunWebSocketHonorsCheckServerIdentity,
  unwrapTlsWebSocketConstructor,
} from "@/utils/tlsWebSocketConstructor";
import { createTlsFixtures } from "./helpers/tlsFixtures";

// Throwaway certificates and keys, generated for this run (see helpers/tlsFixtures.ts).
const tlsFixtures = createTlsFixtures();
afterAll(() => tlsFixtures.cleanup());
const CA = tlsFixtures.ca;
const OTHER_CA = tlsFixtures.otherCa;
const CLIENT_CERT = tlsFixtures.client.cert;
const CLIENT_KEY = tlsFixtures.client.key;
const SERVER = tlsFixtures.server;
const WRONG_HOST = tlsFixtures.wrongHost;

const TLS_OK = "dbh-test: reached postgres over TLS";
const PLAINTEXT_OK = "dbh-test: reached postgres in plaintext";
const SSL_REQUEST_CODE = 80877103;

/** A Postgres ErrorResponse message carrying `message`. */
function errorResponse(message: string): Buffer {
  const fields = Buffer.from(`SFATAL\0VFATAL\0C28000\0M${message}\0\0`);
  const header = Buffer.alloc(5);
  header.write("E", 0);
  header.writeInt32BE(fields.length + 4, 1);
  return Buffer.concat([header, fields]);
}

interface FakePostgres {
  port: number;
  /** Subject CN of each client certificate presented. */
  clientCertificates: string[];
  close(): void;
}

async function startFakePostgres(
  serverCert: { cert: string; key: string },
  opts: { requireClientCertificate?: boolean } = {},
): Promise<FakePostgres> {
  const clientCertificates: string[] = [];
  const server = net.createServer((socket) => {
    socket.on("error", () => {});
    socket.once("data", (chunk: Buffer) => {
      if (chunk.length < 8 || chunk.readInt32BE(4) !== SSL_REQUEST_CODE) {
        socket.end(errorResponse(PLAINTEXT_OK));
        return;
      }
      socket.write("S");
      const secure = new tls.TLSSocket(socket, {
        isServer: true,
        ...serverCert,
        ...(opts.requireClientCertificate
          ? { ca: CA, requestCert: true, rejectUnauthorized: true }
          : {}),
      });
      secure.on("error", () => {});
      secure.once("secure", () => {
        const cn = secure.getPeerCertificate()?.subject?.CN;
        if (cn) clientCertificates.push(String(cn));
      });
      secure.once("data", () => secure.end(errorResponse(TLS_OK)));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as net.AddressInfo).port,
    clientCertificates,
    close: () => server.close(),
  };
}

interface FakeWsProxy {
  port: number;
  /** Number of WebSocket connections established (i.e. TLS handshakes passed). */
  connections: number;
  close(): void;
}

/** A WebSocket proxy relaying binary messages to a TCP Postgres server. */
function startFakeWsProxy(
  pgPort: number,
  opts: {
    serverCert?: { cert: string; key: string };
    requireClientCertificate?: boolean;
  } = {},
): FakeWsProxy {
  const state = { connections: 0 };
  type Data = { tcp?: net.Socket };
  const server = serve<Data>({
    port: 0,
    hostname: "127.0.0.1",
    ...(opts.serverCert
      ? {
          tls: {
            ...opts.serverCert,
            ...(opts.requireClientCertificate
              ? { ca: CA, requestCert: true, rejectUnauthorized: true }
              : {}),
          },
        }
      : {}),
    fetch(req, srv) {
      return srv.upgrade(req, { data: {} }) ? undefined : new Response("upgrade required", { status: 426 });
    },
    websocket: {
      open(ws) {
        state.connections++;
        const tcp = net.connect(pgPort, "127.0.0.1");
        tcp.on("data", (data) => ws.sendBinary(data));
        tcp.on("close", () => ws.close());
        tcp.on("error", () => ws.close());
        ws.data.tcp = tcp;
      },
      message(ws, message) {
        ws.data.tcp?.write(typeof message === "string" ? Buffer.from(message) : message);
      },
      close(ws) {
        ws.data.tcp?.destroy();
      },
    },
  });
  return {
    port: server.port as number,
    get connections() {
      return state.connections;
    },
    close: () => server.stop(true),
  };
}

async function queryError(dbh: IDatabaseHandler<object>): Promise<string> {
  try {
    await sql`select 1`.execute(dbh.db);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    await dbh.destroy();
  }
  throw new Error("Expected the query to fail");
}

function credentials(port: number, query = "") {
  return {
    POSTGRES_URL: `postgresql://test_user:test_password@localhost:${port}/test_db${query}`,
  };
}

let savedDebug: typeof process.env.SCHEMAVAULTS_DBH_DEBUG;
let silencedLog: typeof console.log;
beforeAll(() => {
  savedDebug = process.env.SCHEMAVAULTS_DBH_DEBUG;
  process.env.SCHEMAVAULTS_DBH_DEBUG = "false";
  // Kysely logs every failing query; every query here fails by design
  silencedLog = console.error;
  console.error = () => {};
});
afterAll(() => {
  if (savedDebug === undefined) delete process.env.SCHEMAVAULTS_DBH_DEBUG;
  else process.env.SCHEMAVAULTS_DBH_DEBUG = savedDebug;
  console.error = silencedLog;
});

describe("postgres adapter TLS connections", () => {
  let pg: FakePostgres;
  let wrongHostPg: FakePostgres;
  let mtlsPg: FakePostgres;
  beforeAll(async () => {
    pg = await startFakePostgres(SERVER);
    wrongHostPg = await startFakePostgres(WRONG_HOST);
    mtlsPg = await startFakePostgres(SERVER, { requireClientCertificate: true });
  });
  afterAll(() => {
    pg.close();
    wrongHostPg.close();
    mtlsPg.close();
  });

  async function connect(
    port: number,
    tlsOptions: PostgresTlsOptions | undefined,
    urlQuery = "",
    extraCredentials: Record<string, string> = {},
  ): Promise<string> {
    const dbh = await createDbh<object>("postgres", {
      environment: "test",
      credentials: { ...credentials(port, urlQuery), ...extraCredentials },
      tls: tlsOptions,
    });
    return await queryError(dbh);
  }

  test("without TLS settings, connects as before (driver default: plaintext)", async () => {
    expect(await connect(pg.port, undefined)).toBe(PLAINTEXT_OK);
  });

  test("verify-full trusts the configured CA certificates", async () => {
    expect(await connect(pg.port, undefined, "", { POSTGRES_CA_CERTIFICATES: CA })).toBe(TLS_OK);
  });

  test("verify-full rejects a server certificate from another CA", async () => {
    const message = await connect(pg.port, { caCertificates: OTHER_CA });
    expect(message).not.toBe(TLS_OK);
    expect(message).toMatch(/certificate/i);
  });

  test("verify-full rejects a certificate for another hostname", async () => {
    const message = await connect(wrongHostPg.port, { mode: "verify-full", caCertificates: CA });
    expect(message).toMatch(/Hostname\/IP does not match/);
  });

  test("verify-ca accepts a certificate for another hostname from the configured CA", async () => {
    expect(await connect(wrongHostPg.port, { mode: "verify-ca", caCertificates: CA })).toBe(TLS_OK);
  });

  test("verify-ca still rejects a certificate from another CA", async () => {
    const message = await connect(wrongHostPg.port, { mode: "verify-ca", caCertificates: OTHER_CA });
    expect(message).toMatch(/certificate/i);
  });

  test("require encrypts without verifying the server certificate", async () => {
    expect(await connect(wrongHostPg.port, { mode: "require" })).toBe(TLS_OK);
  });

  test("CA certificates are not discarded by ?sslmode=require in POSTGRES_URL", async () => {
    expect(await connect(pg.port, { caCertificates: CA }, "?sslmode=require")).toBe(TLS_OK);
    // ...and are what the server is verified against
    expect(await connect(pg.port, { caCertificates: OTHER_CA }, "?sslmode=require")).toMatch(
      /certificate/i,
    );
    // ...including its hostname
    expect(
      await connect(wrongHostPg.port, { caCertificates: CA }, "?sslmode=require"),
    ).toMatch(/Hostname\/IP does not match/);
  });

  test("disable connects in plaintext even when POSTGRES_URL asks for TLS", async () => {
    expect(await connect(pg.port, { mode: "disable" }, "?sslmode=verify-full")).toBe(PLAINTEXT_OK);
  });

  test("presents the client certificate for mutual TLS", async () => {
    expect(
      await connect(mtlsPg.port, {
        caCertificates: CA,
        clientCertificate: CLIENT_CERT,
        clientKey: CLIENT_KEY,
      }),
    ).toBe(TLS_OK);
    expect(mtlsPg.clientCertificates).toContain("dbh_test_client");
  });

  test("fails mutual TLS without a client certificate", async () => {
    expect(await connect(mtlsPg.port, { caCertificates: CA })).not.toBe(TLS_OK);
  });
});

describe("postgres-neon-proxy adapter TLS connections", () => {
  let pg: FakePostgres;
  let proxy: FakeWsProxy;
  let wrongHostProxy: FakeWsProxy;
  let mtlsProxy: FakeWsProxy;
  let plainProxy: FakeWsProxy;
  beforeAll(async () => {
    pg = await startFakePostgres(SERVER);
    proxy = startFakeWsProxy(pg.port, { serverCert: SERVER });
    wrongHostProxy = startFakeWsProxy(pg.port, { serverCert: WRONG_HOST });
    mtlsProxy = startFakeWsProxy(pg.port, { serverCert: SERVER, requireClientCertificate: true });
    plainProxy = startFakeWsProxy(pg.port);
  });
  afterAll(() => {
    for (const server of [pg, proxy, wrongHostProxy, mtlsProxy, plainProxy]) {
      server.close();
    }
  });

  async function connect(
    target: FakeWsProxy,
    tlsOptions: PostgresTlsOptions | undefined,
    environment: "development" | "production" = "production",
  ): Promise<string> {
    const dbh = await createDbh<object>("postgres-neon-proxy", {
      environment,
      credentials: credentials(5432),
      wsProxyUrl: `localhost:${target.port}/v1`,
      tls: tlsOptions,
    });
    return await queryError(dbh);
  }

  async function expectRefused(target: FakeWsProxy, tlsOptions: PostgresTlsOptions) {
    const before = target.connections;
    expect(await connect(target, tlsOptions)).not.toBe(PLAINTEXT_OK);
    expect(target.connections).toBe(before);
  }

  // Postgres-level TLS is disabled inside the tunnel
  // (neonConfig.forceDisablePgSSL), so a successful query reaches the
  // server in plaintext — through a wss:// tunnel.

  test("verify-full trusts the configured CA certificates", async () => {
    expect(await connect(proxy, { caCertificates: CA })).toBe(PLAINTEXT_OK);
  });

  test("verify-full rejects a proxy certificate from another CA", async () => {
    await expectRefused(proxy, { caCertificates: OTHER_CA });
  });

  test("verify-full rejects a proxy certificate for another hostname", async () => {
    await expectRefused(wrongHostProxy, { mode: "verify-full", caCertificates: CA });
  });

  // Bun's built-in WebSocket only honors checkServerIdentity (which verify-ca
  // needs to skip the hostname check) since Bun 1.4.4. Each runtime gets the
  // assertion matching what its WebSocket can do.
  const bunSkipsHostnameCheck = bunWebSocketHonorsCheckServerIdentity(bunVersion);

  test.if(bunSkipsHostnameCheck)(
    "verify-ca accepts a proxy certificate for another hostname from the configured CA",
    async () => {
      expect(await connect(wrongHostProxy, { mode: "verify-ca", caCertificates: CA })).toBe(
        PLAINTEXT_OK,
      );
    },
  );

  test.if(!bunSkipsHostnameCheck)(
    `verify-ca on Bun < ${BUN_WEBSOCKET_CHECK_SERVER_IDENTITY_SINCE} still checks the proxy's hostname, and warns`,
    async () => {
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      try {
        await expectRefused(wrongHostProxy, { mode: "verify-ca", caCertificates: CA });
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0][0])).toContain(
          `Bun >= ${BUN_WEBSOCKET_CHECK_SERVER_IDENTITY_SINCE}`,
        );
        // Certificates for the right hostname still work
        expect(await connect(proxy, { mode: "verify-ca", caCertificates: CA })).toBe(
          PLAINTEXT_OK,
        );
      } finally {
        warn.mockRestore();
      }
    },
  );

  test("require encrypts without verifying the proxy certificate", async () => {
    expect(await connect(wrongHostProxy, { mode: "require" })).toBe(PLAINTEXT_OK);
  });

  test("presents the client certificate for mutual TLS", async () => {
    expect(
      await connect(mtlsProxy, {
        caCertificates: CA,
        clientCertificate: CLIENT_CERT,
        clientKey: CLIENT_KEY,
      }),
    ).toBe(PLAINTEXT_OK);
  });

  test("fails mutual TLS without a client certificate", async () => {
    await expectRefused(mtlsProxy, { caCertificates: CA });
  });

  test("disable uses an insecure WebSocket, even in production", async () => {
    expect(await connect(plainProxy, { mode: "disable" })).toBe(PLAINTEXT_OK);
  });

  test("a later adapter without TLS settings does not inherit another's TLS WebSocket", async () => {
    await connect(proxy, { caCertificates: CA });
    expect(await connect(plainProxy, undefined, "development")).toBe(PLAINTEXT_OK);
    const current = neonConfig.webSocketConstructor;
    expect(unwrapTlsWebSocketConstructor(current)).toBe(current);
  });

  test("applies TLS settings to an application-set neonConfig.webSocketConstructor", async () => {
    let constructed = 0;
    class AppWebSocket extends WebSocket {
      constructor(url: string | URL, options?: object) {
        super(url, options as never);
        constructed++;
      }
    }
    const saved = neonConfig.webSocketConstructor;
    neonConfig.webSocketConstructor = AppWebSocket;
    try {
      expect(await connect(proxy, { caCertificates: CA })).toBe(PLAINTEXT_OK);
      expect(constructed).toBe(1);
      // A later adapter without TLS settings is handed the app's constructor back
      expect(await connect(plainProxy, undefined, "development")).toBe(PLAINTEXT_OK);
      expect(constructed).toBe(2);
      expect(neonConfig.webSocketConstructor).toBe(AppWebSocket);
    } finally {
      neonConfig.webSocketConstructor = saved;
    }
  });

  test("applies TLS settings to the webSocketConstructor option", async () => {
    let constructed = 0;
    class OptionWebSocket extends WebSocket {
      constructor(url: string | URL, options?: object) {
        super(url, options as never);
        constructed++;
      }
    }
    const dbh = await createDbh<object>("postgres-neon-proxy", {
      environment: "production",
      credentials: credentials(5432),
      wsProxyUrl: `localhost:${proxy.port}/v1`,
      tls: { caCertificates: CA },
      webSocketConstructor: OptionWebSocket,
    });
    expect(await queryError(dbh)).toBe(PLAINTEXT_OK);
    expect(constructed).toBe(1);
  });

  test("errors at initialization rather than ignoring an unusable TLS setting", async () => {
    await expect(
      createDbh("postgres-neon-proxy", {
        environment: "production",
        credentials: credentials(5432),
        tls: { mode: "verify-ca" },
      }),
    ).rejects.toBeInstanceOf(DatabaseTlsConfigurationError);
  });
});
