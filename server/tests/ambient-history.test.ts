import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  initializeAmbient,
  readAmbient,
  recordAmbient,
} from "../src/storage/ambient-history.ts";

test("six-hour ambient history retains latest real observations and rejects stale current data", () => {
  const db = new DatabaseSync(":memory:");
  const sql = {
    exec(query: string, ...bindings: Array<string | number | null>) {
      const statement = db.prepare(query);
      if (query.trim().startsWith("SELECT"))
        return { toArray: () => statement.all(...bindings) };
      statement.run(...bindings);
      return { toArray: () => [] };
    },
  } as unknown as Pick<SqlStorage, "exec">;
  initializeAmbient(sql);
  const hour = 3600000,
    now = Date.parse("2026-12-20T08:00:00Z");
  recordAmbient(sql, "device", now - 7 * hour, 10, 40);
  recordAmbient(sql, "other", now - hour, 31, 60);
  for (let i = 0; i < 24; i++) {
    const at = now - 6 * hour + i * 900000;
    recordAmbient(sql, "device", at, 20, 45);
    recordAmbient(sql, "device", at + 60000, 21 + i / 10, 45);
  }
  const data = readAmbient(sql, "device", now);
  assert.ok(data);
  assert.equal(data.history.length, 24);
  assert.equal(data.history[0]?.temperatureC, 21);
  assert.equal(data.temperatureC, 23.3);
  assert.equal(readAmbient(sql, "other", now)?.temperatureC, 31);
  assert.equal(readAmbient(sql, "device", now + hour), null);
  db.close();
});
