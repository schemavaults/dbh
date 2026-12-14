import type { WebSocketConstructor } from "@neondatabase/serverless";
import type { PostgresTlsConnectionOptions } from "@/types/PostgresTlsConfig";

const TLS_WEBSOCKET_BASE: unique symbol = Symbol.for(
  "@schemavaults/dbh/tls-websocket-base",
) as never;

type TaggedConstructor = WebSocketConstructor & {
  [TLS_WEBSOCKET_BASE]?: WebSocketConstructor;
};

/**
 * If `ctor` was created by {@link withTlsOptions}, return the constructor it
 * wraps; otherwise return `ctor` unchanged.
 */
export function unwrapTlsWebSocketConstructor<
  T extends WebSocketConstructor | undefined,
>(ctor: T): T {
  return ((ctor as TaggedConstructor | undefined)?.[TLS_WEBSOCKET_BASE] ??
    ctor) as T;
}

/**
 * Wrap a WebSocket constructor so that every socket it creates is opened with
 * the given TLS options.
 *
 * The options are passed as the constructor's second argument in a form that
 * both Bun's built-in `WebSocket` (which reads `options.tls`) and the `ws`
 * package (which reads `ca`, `cert`, `key`, ... from the options object)
 * understand. Node's built-in `WebSocket` ignores them; see
 * {@link getTlsCapableBuiltInWebSocket}.
 */
export function withTlsOptions(
  Base: WebSocketConstructor,
  tlsOptions: PostgresTlsConnectionOptions,
): WebSocketConstructor {
  const BaseConstructor = unwrapTlsWebSocketConstructor(Base);
  const Extendable = BaseConstructor as unknown as new (
    url: string | URL,
    options: object,
  ) => object;
  class TlsWebSocket extends Extendable {
    public constructor(url: string | URL) {
      // Fresh objects per socket, in case an implementation mutates them
      super(url, { ...tlsOptions, tls: { ...tlsOptions } });
    }
  }
  Object.defineProperty(TlsWebSocket, TLS_WEBSOCKET_BASE, {
    value: BaseConstructor,
  });
  return TlsWebSocket as unknown as WebSocketConstructor;
}

/**
 * The runtime's built-in `WebSocket`, if it can open connections with custom
 * TLS options: only Bun's can. (Node's built-in `WebSocket` silently ignores
 * them, so connections would not use the configured certificates.)
 */
export function getTlsCapableBuiltInWebSocket():
  | WebSocketConstructor
  | undefined {
  const g = globalThis as { Bun?: unknown; WebSocket?: unknown };
  return typeof g.Bun !== "undefined" && typeof g.WebSocket === "function"
    ? (g.WebSocket as WebSocketConstructor)
    : undefined;
}

/** The running Bun version, or `undefined` outside Bun. */
export function getBunVersion(): string | undefined {
  const version = (globalThis as { Bun?: { version?: unknown } }).Bun?.version;
  return typeof version === "string" ? version : undefined;
}

/**
 * First Bun release whose built-in `WebSocket` honors
 * `tls.checkServerIdentity`; earlier releases ignore it and always check the
 * server's hostname.
 */
export const BUN_WEBSOCKET_CHECK_SERVER_IDENTITY_SINCE = "1.4.4";

/**
 * Whether Bun's built-in `WebSocket` (in Bun `version`) honors
 * `tls.checkServerIdentity`, which the `verify-ca` mode needs to skip the
 * hostname check. Pre-release suffixes are ignored.
 */
export function bunWebSocketHonorsCheckServerIdentity(version: string): boolean {
  const parse = (v: string) =>
    v.split(/[-+]/, 1)[0].split(".").map((part) => Number.parseInt(part, 10) || 0);
  const current = parse(version);
  const since = parse(BUN_WEBSOCKET_CHECK_SERVER_IDENTITY_SINCE);
  for (let i = 0; i < since.length; i++) {
    if ((current[i] ?? 0) !== since[i]) {
      return (current[i] ?? 0) > since[i];
    }
  }
  return true;
}
