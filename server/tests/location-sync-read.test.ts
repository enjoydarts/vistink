import assert from "node:assert/strict";
import { test } from "node:test";
import { getMunicipalityDetails } from "../src/providers/heartrails.ts";
import {
  emptyHome,
  finishSources,
  readLocationForSync,
  renewLocation,
  reserveGeocode,
  type Home,
} from "../src/storage/home.ts";

const now = Date.UTC(2026, 0, 1);
const location = { latitude: 36, longitude: 140, label: null, observedAt: now };
const resolved = { label: "東京都 千代田区", romanLabel: "Chiyoda-ku" };

function reader(home: Home, time = now) {
  return {
    read: () => home,
    reserve: () => reserveGeocode(home, time, true),
    finish: (ticket: string, value: typeof resolved) => {
      finishSources(home, time, { geocode: { ticket, value } });
      return home;
    },
  };
}

test("uses the winning HeartRails candidate's validated city reading", async () => {
  const get = (kana: string, key = "city_kana") =>
    getMunicipalityDetails(location, async () =>
      Response.json({
        response: {
          location: [
            {
              prefecture: "東京都",
              city: "新宿区",
              city_kana: "しんじゅくく",
              x: 139.99,
              y: 36,
            },
            {
              prefecture: "東京都",
              city: "千代田区",
              [key]: kana,
              town_kana: "まるのうち",
              x: 140,
              y: 36,
            },
          ],
        },
      }),
    );
  assert.deepEqual(await get("ちよだく"), resolved);
  assert.deepEqual(await get("ちよだく", "city-kana"), resolved);
  assert.deepEqual(await get("千代田"), { ...resolved, romanLabel: null });
});

test("sync read preserves explicit names and shares bounded old-cache refresh", async () => {
  const home = emptyHome();
  renewLocation(home, location);
  home.sources.geocode.value = { label: resolved.label };
  home.sources.geocode.fetchedAt = now;
  const read = reader(home);
  let requests = 0;
  const geocode = async () => {
    requests++;
    return resolved;
  };
  assert.deepEqual(await readLocationForSync(read, now), location);
  assert.deepEqual(await readLocationForSync(read, now, geocode), {
    ...location,
    label: resolved.romanLabel,
  });
  assert.deepEqual(await readLocationForSync(read, now, geocode), {
    ...location,
    label: resolved.romanLabel,
  });
  renewLocation(home, {
    ...location,
    observedAt: now + 1,
    label: "Owner City",
  });
  assert.equal(
    (await readLocationForSync(read, now, geocode))?.label,
    "Owner City",
  );
  assert.equal(requests, 1);
});

test("moving while lookup is in flight never attaches the old city's name", async () => {
  const home = emptyHome();
  renewLocation(home, location);
  const read = reader(home);
  const next = { ...location, longitude: 141, observedAt: now + 1 };
  const result = await readLocationForSync(read, now, async () => {
    assert.deepEqual(
      await readLocationForSync(read, now, async () => {
        assert.fail(
          "a shared reservation must not duplicate the provider request",
        );
      }),
      location,
    );
    renewLocation(home, next);
    return resolved;
  });
  assert.deepEqual(result, next);
  assert.equal(home.sources.geocode.value, null);
});

test("the old malformed-kana cache bypasses its backoff once and recovers after a transient error", async () => {
  const home = emptyHome();
  renewLocation(home, location);
  const slot = home.sources.geocode;
  slot.value = { label: resolved.label, romanLabel: null };
  slot.fetchedAt = now - 1000;
  slot.nextAttemptAt = now + 29 * 60_000;
  let calls = 0;
  const geocode = async () => {
    calls++;
    if (calls === 1) {
      await readLocationForSync(reader(home), now, geocode);
      throw new Error("transient failure");
    }
    return resolved;
  };
  assert.deepEqual(
    await readLocationForSync(reader(home), now, geocode),
    location,
  );
  assert.equal(calls, 1);
  assert.deepEqual(slot.value, { label: resolved.label, romanLabel: null });
  const before = now + 29 * 60_000;
  assert.deepEqual(
    await readLocationForSync(reader(home, before), before, geocode),
    location,
  );
  assert.equal(calls, 1);
  const retry = now + 30 * 60_000;
  assert.equal(
    (await readLocationForSync(reader(home, retry), retry, geocode))?.label,
    resolved.romanLabel,
  );
  assert.equal(calls, 2);
});

test("a checked null Romanization waits for normal cache expiration", async () => {
  const home = emptyHome();
  renewLocation(home, location);
  let calls = 0;
  const geocode = async () => {
    calls++;
    return { ...resolved, romanLabel: null };
  };
  assert.deepEqual(
    await readLocationForSync(reader(home), now, geocode),
    location,
  );
  const later = now + 45 * 60_000;
  assert.deepEqual(
    await readLocationForSync(reader(home, later), later, geocode),
    location,
  );
  assert.equal(calls, 1);
});
