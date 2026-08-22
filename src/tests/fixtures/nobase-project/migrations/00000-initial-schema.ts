import { sql } from "$nobase/db/sql";
import { INDIRECT_TABLE_NAME } from "$nobase/helpers/indirect";

export async function up(): Promise<void> {
  await sql`CREATE TABLE ${INDIRECT_TABLE_NAME} (id INT PRIMARY KEY);`.execute();
}

export async function down(): Promise<void> {
  await sql`DROP TABLE ${INDIRECT_TABLE_NAME};`.execute();
}
