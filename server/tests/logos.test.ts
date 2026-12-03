import assert from "node:assert/strict";
import { test } from "node:test";
import { getLogo, type CachedLogo } from "../src/providers/logos.ts";
import { validRasterLogo } from "../src/providers/logo-media.ts";

function pngHeader(width: number, height: number) {
  const bytes = new Uint8Array(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  const data = new DataView(bytes.buffer);
  data.setUint32(16, width);
  data.setUint32(20, height);
  return bytes;
}

const url = "https://cycrio.com/service-logos/example.svg";
test("logos reject unapproved origins, redirects, large responses and invalid PNG headers", async () => {
  let fetched = 0,
    normalized = 0;
  const values = new Map<string, CachedLogo>();
  const cache = {
    read: async (id: string) => values.get(id) ?? null,
    write: async (id: string, entry: CachedLogo) => {
      values.set(id, entry);
    },
  };
  const render = async () => {
    normalized++;
    return pngHeader(56, 56);
  };
  const fetch = async () => {
    fetched++;
    return new Response(null, {
      status: 302,
      headers: { Location: "https://evil.invalid" },
    });
  };
  for (const unsafe of [
    "http://cycrio.com/service-logos/x.svg",
    "https://127.0.0.1/service-logos/x.svg",
    "https://cycrio.com.evil.invalid/service-logos/x.svg",
    "https://cycrio.com/service-logos/x.svg?redirect=1",
    "https://cycrio.com/brand/private/x.png",
    "https://cycrio.com/brand/services/nested/x.png",
    "https://cycrio.com/brand/services/x.png?redirect=1",
  ]) {
    assert.equal(await getLogo(unsafe, 0, cache, render, fetch), undefined);
  }
  assert.equal(fetched, 0);
  assert.equal(await getLogo(url, 0, cache, render, fetch), undefined);
  assert.equal(
    await getLogo(
      url,
      0,
      cache,
      render,
      async () =>
        new Response(new Uint8Array(1024 * 1024 + 1), {
          headers: { "content-type": "image/svg+xml" },
        }),
    ),
    undefined,
  );
  assert.equal(
    await getLogo(
      url.replace(".svg", ".png"),
      0,
      cache,
      render,
      async () =>
        new Response(pngHeader(1025, 56), {
          headers: { "content-type": "image/png" },
        }),
    ),
    undefined,
  );
  assert.equal(normalized, 0);
});

test("normalized logo is reused, revalidated with ETag and retained on a temporary failure", async () => {
  const values = new Map<string, CachedLogo>();
  const cache = {
    read: async (id: string) => values.get(id) ?? null,
    write: async (id: string, entry: CachedLogo) => {
      values.set(id, entry);
    },
  };
  const render = async () => pngHeader(56, 56);
  const image = new Uint8Array([60, 115, 118, 103, 62]);
  const png = await getLogo(url, 1, cache, render, async (_url, init) => {
    assert.equal(new Headers(init?.headers).has("Authorization"), false);
    return new Response(image, {
      headers: { "content-type": "image/svg+xml", ETag: '"asset"' },
    });
  });
  assert.match(png ?? "", /^iVBOR/);
  const unavailable = async () => {
    throw new Error("temporarily unavailable");
  };
  assert.equal(await getLogo(url, 60_000, cache, render, unavailable), png);
  assert.equal(
    await getLogo(url, 86_400_001, cache, render, async (_url, init) => {
      assert.equal(new Headers(init?.headers).get("if-none-match"), '"asset"');
      return new Response(null, { status: 304 });
    }),
    png,
  );
  assert.equal(
    await getLogo(url, 172_800_001, cache, render, unavailable),
    png,
  );
});

test("logo conversion starts with its own deadline after downloading the source", async () => {
  let fetchSignal: AbortSignal | null | undefined;
  const png = await getLogo(
    url,
    0,
    { read: async () => null, write: async () => {} },
    async (_bytes, _type, conversionSignal) => {
      assert.ok(fetchSignal);
      assert.notEqual(conversionSignal, fetchSignal);
      return pngHeader(56, 56);
    },
    async (_url, init) => {
      fetchSignal = init?.signal;
      return new Response("<svg/>", {
        headers: { "content-type": "image/svg+xml" },
      });
    },
  );
  assert.match(png ?? "", /^iVBOR/);
});

test("classifies a logo response failure without reporting its URL or response body", async () => {
  const outcomes: unknown[] = [];
  await getLogo(
    url,
    0,
    { read: async () => null, write: async () => {} },
    async () => pngHeader(56, 56),
    async () => new Response("private upstream error", { status: 403 }),
    (outcome) => outcomes.push(outcome),
  );
  assert.deepEqual(outcomes, ["http_403"]);
});

test("accepts the Cycrio brand catalogue path with its declared image format", async () => {
  const outcomes: unknown[] = [];
  const png = await getLogo(
    "https://cycrio.com/brand/services/example.png",
    0,
    { read: async () => null, write: async () => {} },
    async (_bytes, media) => {
      assert.equal(media, "image/png");
      return pngHeader(56, 56);
    },
    async (_url, init) => {
      assert.equal(new Headers(init?.headers).has("Authorization"), false);
      return new Response(pngHeader(256, 256), {
        headers: { "content-type": "image/png" },
      });
    },
    (outcome) => outcomes.push(outcome),
  );
  assert.match(png ?? "", /^iVBOR/);
  assert.deepEqual(outcomes, ["converted"]);
});

test("bounds JPEG, WebP and embedded icon dimensions before decoding", async () => {
  const jpeg = Uint8Array.from([255, 216, 255, 192, 0, 8, 8, 0, 56, 0, 56, 1]);
  assert.ok(validRasterLogo(jpeg, "image/jpeg"));
  assert.equal(validRasterLogo(jpeg.subarray(0, 10), "image/jpeg"), false);
  jpeg[9] = 5;
  assert.equal(validRasterLogo(jpeg, "image/jpeg"), false);

  const webp = Buffer.alloc(30);
  webp.write("RIFF", 0);
  webp.writeUInt32LE(22, 4);
  webp.write("WEBPVP8X", 8);
  webp.writeUInt32LE(10, 16);
  webp[24] = webp[27] = 55;
  assert.ok(validRasterLogo(webp, "image/webp"));
  webp[25] = 4;
  assert.equal(validRasterLogo(webp, "image/webp"), false);

  const icon = Buffer.alloc(46);
  icon.writeUInt16LE(1, 2);
  icon.writeUInt16LE(1, 4);
  icon[6] = icon[7] = 56;
  icon.writeUInt32LE(24, 14);
  icon.writeUInt32LE(22, 18);
  icon.set(pngHeader(56, 56), 22);
  assert.ok(validRasterLogo(icon, "image/x-icon"));
  assert.match(
    (await getLogo(
      "https://cycrio.com/brand/services/example.ico",
      0,
      { read: async () => null, write: async () => {} },
      async (_bytes, media) => {
        assert.equal(media, "image/x-icon");
        return pngHeader(56, 56);
      },
      async () =>
        new Response(icon, {
          headers: { "content-type": "image/vnd.microsoft.icon" },
        }),
    )) ?? "",
    /^iVBOR/,
  );
  icon.set(pngHeader(1025, 56), 22);
  assert.equal(validRasterLogo(icon, "image/x-icon"), false);
});
