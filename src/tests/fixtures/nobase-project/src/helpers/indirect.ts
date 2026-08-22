// Extensionless relative import whose target uses an alias itself, so the
// import-graph scan has to walk through it.
import { deepTableName } from "./deep";

export const INDIRECT_TABLE_NAME = deepTableName;
