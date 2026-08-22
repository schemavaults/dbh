// Imports through the exact "$fixture/sql" tsconfig path alias.
import { sql } from "$fixture/sql";

export async function up(): Promise<void> {
  await sql`CREATE TABLE fixture_examples (id INT PRIMARY KEY);`.execute();
}

export async function down(): Promise<void> {
  await sql`DROP TABLE fixture_examples;`.execute();
}
