// Imports through the wildcard "$fixture/*" alias; the helper module itself
// uses an extensionless relative import.
import { sql } from "$fixture/sql";
import { EXAMPLE_TABLE_NAME } from "$fixture/helpers/tableName";

export async function up(): Promise<void> {
  await sql`ALTER TABLE ${EXAMPLE_TABLE_NAME} ADD COLUMN name TEXT;`.execute();
}

export async function down(): Promise<void> {
  await sql`ALTER TABLE ${EXAMPLE_TABLE_NAME} DROP COLUMN name;`.execute();
}
