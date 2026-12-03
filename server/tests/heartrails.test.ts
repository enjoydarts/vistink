import assert from "node:assert/strict";
import { test } from "node:test";
import { getMunicipality } from "../src/providers/heartrails.ts";

const location = { latitude: 35.681, longitude: 139.767 };

test("HeartRails returns the nearest prefecture and city from the rounded coordinates", async () => {
  const result = await getMunicipality(location, async (url, init) => {
    assert.equal(
      url.origin + url.pathname,
      "https://geoapi.heartrails.com/api/json",
    );
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      method: "searchByGeoLocation",
      x: "139.767",
      y: "35.681",
    });
    assert.equal(new Headers(init?.headers).has("Authorization"), false);
    return Response.json({
      response: {
        location: [
          { prefecture: "東京都", city: "新宿区", x: "139.706", y: "35.691" },
          {
            prefecture: "東京都",
            city: "千代田区",
            town: "丸の内",
            x: "139.769014",
            y: "35.6817435",
          },
        ],
      },
    });
  });
  assert.deepEqual(result, "東京都 千代田区");
});

test("HeartRails skips out-of-coverage, missing and distant matches, and rejects broken responses", async () => {
  let called = false;
  assert.equal(
    await getMunicipality({ latitude: 0, longitude: 0 }, async () => {
      called = true;
      return Response.json({});
    }),
    null,
  );
  assert.equal(called, false);
  assert.equal(
    await getMunicipality(location, async () =>
      Response.json({ response: { error: "no results" } }),
    ),
    null,
  );
  assert.equal(
    await getMunicipality(location, async () =>
      Response.json({
        response: {
          location: [
            {
              prefecture: "北海道",
              city: "札幌市北区",
              x: "141.35",
              y: "43.083",
            },
          ],
        },
      }),
    ),
    null,
  );
  await assert.rejects(
    getMunicipality(location, async () => new Response(null, { status: 503 })),
  );
});
