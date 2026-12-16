import { describe, expect, test } from "bun:test";
import getPostgresNeonWsProxyUrl from "@/utils/getPostgresNeonWsProxyUrl";

const NEON_HOST = "ep-example-123456.us-east-2.aws.neon.tech";

describe("getPostgresNeonWsProxyUrl", () => {
  test("production uses the hosted Neon proxy on the database host", () => {
    expect(
      getPostgresNeonWsProxyUrl({ pg_host: NEON_HOST, environment: "production" }),
    ).toBe(`${NEON_HOST}/v2`);
  });

  test("staging uses the hosted Neon proxy on the database host, like production", () => {
    expect(
      getPostgresNeonWsProxyUrl({ pg_host: NEON_HOST, environment: "staging" }),
    ).toBe(`${NEON_HOST}/v2`);
  });

  test("test uses the local postgres-ws-proxy container", () => {
    expect(
      getPostgresNeonWsProxyUrl({ pg_host: "postgres", environment: "test" }),
    ).toBe("postgres-ws-proxy:5433/v1");
  });

  test("development uses localhost when the database is on localhost", () => {
    expect(
      getPostgresNeonWsProxyUrl({
        pg_host: "localhost",
        environment: "development",
      }),
    ).toBe("localhost:5433/v1");
  });

  test("development uses the postgres-ws-proxy container otherwise", () => {
    expect(
      getPostgresNeonWsProxyUrl({
        pg_host: "postgres",
        environment: "development",
      }),
    ).toBe("postgres-ws-proxy:5433/v1");
  });
});
