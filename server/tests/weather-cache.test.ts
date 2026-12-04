import assert from "node:assert/strict";
import { test } from "node:test";
import {
  refreshWeatherSource,
  type WeatherSourceEntry,
} from "../src/storage/weather-cache.ts";

const minute = 60_000;
const hour = 60 * minute;
const now = Date.parse("2026-01-02T01:00:00Z");
const original = { issuedAt: now - 11 * hour };

function cell() {
  let entry: WeatherSourceEntry<typeof original> | undefined;
  return {
    read: () => entry,
    write: (value: WeatherSourceEntry<typeof original>) => {
      entry = value;
    },
  };
}

test("fresh cache skips upstream, failures retain the last value with its actual age", async () => {
  const office = cell();
  const fetch = (
    time: number,
    load: (value: typeof original | null) => Promise<typeof original>,
  ) => refreshWeatherSource(office, time, (value) => value.issuedAt, load);
  assert.deepEqual(await fetch(now, async () => original), {
    value: original,
    stale: false,
    failed: false,
  });
  let attempts = 0;
  const broken = async () => {
    attempts++;
    throw new Error("upstream");
  };
  const hit = await fetch(now + 59 * minute, broken);
  assert.equal(hit.value, original);
  assert.equal(attempts, 0);
  assert.deepEqual(await fetch(now + hour, broken), {
    value: original,
    stale: true,
    failed: true,
  });
  await fetch(now + hour + minute, broken);
  assert.equal(attempts, 1);
  const updated = { issuedAt: now + hour };
  assert.deepEqual(
    await fetch(now + 2 * hour, async (last) => {
      assert.equal(last, original);
      return updated;
    }),
    { value: updated, stale: false, failed: false },
  );
});

test("a separate area stays empty while a matching refresh is already reserved", async () => {
  const area = cell();
  const otherArea = cell();
  const { promise, resolve } = Promise.withResolvers<typeof original>();
  const pending = refreshWeatherSource(
    area,
    now,
    (value) => value.issuedAt,
    () => promise,
  );
  const never = async () => {
    throw new Error("unexpected retry");
  };
  assert.deepEqual(
    await refreshWeatherSource(area, now, (value) => value.issuedAt, never),
    {
      value: null,
      stale: false,
      failed: false,
    },
  );
  assert.deepEqual(
    await refreshWeatherSource(
      otherArea,
      now,
      (value) => value.issuedAt,
      never,
    ),
    {
      value: null,
      stale: false,
      failed: true,
    },
  );
  resolve(original);
  assert.equal((await pending).value, original);
});
