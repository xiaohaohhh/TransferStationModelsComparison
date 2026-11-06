import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

export function database() {
  const sql = new DatabaseSync(":memory:");
  sql.exec(readFileSync(new URL("../migrations/0001_cloud.sql", import.meta.url), "utf8"));
  function prepare(query) {
    let values = [];
    const statement = {
      bind(...args) { values = args; return statement; },
      async first() { return sql.prepare(query).get(...values) || null; },
      async all() { return { results: sql.prepare(query).all(...values) }; },
      async run() {
        const result = sql.prepare(query).run(...values);
        return { meta: { changes: Number(result.changes) } };
      }
    };
    return statement;
  }
  return { prepare, async batch(statements) {
    sql.exec("BEGIN");
    try { const result = []; for (const statement of statements) result.push(await statement.run()); sql.exec("COMMIT"); return result; }
    catch (error) { sql.exec("ROLLBACK"); throw error; }
  } };
}
