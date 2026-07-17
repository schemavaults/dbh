import {
  isValidDbhAdapterType,
  SCHEMAVAULTS_DBH_ADAPTER_TYPES,
  type SchemaVaultsDbhAdapterType,
} from "@/types/SchemaVaultsDbhAdapterType";
import maybeStripQuotes from "@/utils/maybeStripQuotes";

/**
 * Read the database adapter type from the 'SCHEMAVAULTS_DBH_ADAPTER'
 * environment variable.
 *
 * @returns The adapter type if the variable is set to a valid value, or
 *   `undefined` if the variable is unset/empty.
 * @throws {TypeError} If the variable is set to an unrecognized value, so
 *   typos fail loudly instead of silently falling back to a default adapter.
 */
export function getDbhAdapterTypeFromEnv(
  env: Record<string, string | undefined> = process.env,
): SchemaVaultsDbhAdapterType | undefined {
  const adapter_type: string | undefined = maybeStripQuotes(
    env["SCHEMAVAULTS_DBH_ADAPTER"],
  );
  if (!adapter_type) {
    return undefined;
  }
  if (!isValidDbhAdapterType(adapter_type)) {
    throw new TypeError(
      `Invalid SCHEMAVAULTS_DBH_ADAPTER value '${adapter_type}'! Expected one of: ${SCHEMAVAULTS_DBH_ADAPTER_TYPES.join(", ")}`,
    );
  }
  return adapter_type;
}

export default getDbhAdapterTypeFromEnv;
