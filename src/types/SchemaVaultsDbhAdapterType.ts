export const SCHEMAVAULTS_DBH_ADAPTER_TYPES = [
  "postgres",
  "postgres-neon-proxy",
] as const;

export type SchemaVaultsDbhAdapterType =
  (typeof SCHEMAVAULTS_DBH_ADAPTER_TYPES)[number];

declare global {
  namespace NodeJS {
    interface ProcessEnv {
      SCHEMAVAULTS_DBH_ADAPTER?: SchemaVaultsDbhAdapterType;
    }
  }
}

export function isValidDbhAdapterType(
  adapter_type: unknown,
): adapter_type is SchemaVaultsDbhAdapterType {
  if (typeof adapter_type !== "string") {
    return false;
  }
  return (
    SCHEMAVAULTS_DBH_ADAPTER_TYPES satisfies readonly string[] as readonly string[]
  ).includes(adapter_type);
}
