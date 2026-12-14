/**
 * Connection string query parameters through which `pg` configures TLS. When
 * present in the connection string, `pg` lets them override its `ssl` option
 * entirely (e.g. `?sslmode=require` would discard configured CA certificates).
 */
export const POSTGRES_URL_TLS_PARAMS = [
  "ssl",
  "sslmode",
  "sslcert",
  "sslkey",
  "sslrootcert",
  "sslpassword",
  "uselibpqcompat",
] as const;

export type PostgresUrlTlsParam = (typeof POSTGRES_URL_TLS_PARAMS)[number];

const TLS_PARAMS: ReadonlySet<string> = new Set(POSTGRES_URL_TLS_PARAMS);

interface SplitUrl {
  base: string;
  query: string | undefined;
  fragment: string;
}

function splitUrl(url: string): SplitUrl {
  const queryStart = url.indexOf("?");
  if (queryStart === -1) {
    return { base: url, query: undefined, fragment: "" };
  }
  const fragmentStart = url.indexOf("#", queryStart);
  return {
    base: url.slice(0, queryStart),
    query: url.slice(
      queryStart + 1,
      fragmentStart === -1 ? undefined : fragmentStart,
    ),
    fragment: fragmentStart === -1 ? "" : url.slice(fragmentStart),
  };
}

function decodeParamKey(segment: string): string {
  const rawKey = segment.split("=", 1)[0].replace(/\+/g, " ");
  try {
    return decodeURIComponent(rawKey);
  } catch {
    return rawKey;
  }
}

/**
 * Read the TLS-related query parameters (`sslmode`, `sslrootcert`, ...) of a
 * Postgres connection string. Parameters that are absent are omitted.
 */
export function readTlsParamsFromPostgresUrl(
  url: string | undefined,
): Partial<Record<PostgresUrlTlsParam, string>> {
  const query = url ? splitUrl(url).query : undefined;
  if (!query) {
    return {};
  }
  const params: Partial<Record<PostgresUrlTlsParam, string>> = {};
  for (const [key, value] of new URLSearchParams(query)) {
    if (TLS_PARAMS.has(key) && value.length > 0) {
      params[key as PostgresUrlTlsParam] = value;
    }
  }
  return params;
}

/**
 * Remove the TLS-related query parameters from a Postgres connection string,
 * leaving every other part of it byte-for-byte unchanged, so that TLS can be
 * configured through the driver's `ssl` option instead.
 */
export function stripTlsParamsFromPostgresUrl(url: string): string {
  const { base, query, fragment } = splitUrl(url);
  if (query === undefined) {
    return url;
  }
  const segments = query.split("&");
  const kept = segments.filter(
    (segment) => segment.length > 0 && !TLS_PARAMS.has(decodeParamKey(segment)),
  );
  if (kept.length === segments.length) {
    return url;
  }
  return `${base}${kept.length > 0 ? `?${kept.join("&")}` : ""}${fragment}`;
}
