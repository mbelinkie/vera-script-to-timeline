import { expect } from "vitest";

interface Reader { query(sql: string): Promise<{ rows: unknown[] }> }

/** Every row of every table, so a refusal can be shown to have changed nothing. */
export async function allRows(db: Reader): Promise<Record<string, string[]>> {
  const tables = (await db.query("SELECT format('%I.%I',schemaname,tablename) AS name FROM pg_catalog.pg_tables " +
    "WHERE schemaname NOT IN ('pg_catalog','information_schema') ORDER BY 1")).rows as { name: string }[];
  const rows: Record<string, string[]> = {};
  for (const { name } of tables) {
    rows[name] = ((await db.query(`SELECT t::text AS row FROM ${name} t ORDER BY 1`)).rows as { row: string }[])
      .map(({ row }) => row);
  }
  return rows;
}

/** Runs one refused request and proves both the refusal and that no table changed. */
export async function refusedWithoutChange(
  db: Reader, label: string, request: () => Promise<unknown>, refusal: Record<string, unknown>,
): Promise<void> {
  const before = await allRows(db);
  expect(Object.values(before).flat().length, label).toBeGreaterThan(0);
  await expect(request(), label).rejects.toMatchObject(refusal);
  expect(await allRows(db), label).toEqual(before);
}
