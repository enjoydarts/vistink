import assert from "node:assert/strict";
import { test } from "node:test";
import { quantize, type Raster } from "../src/render/palette.ts";

test("maps the six dashboard colors and composites transparency on white", () => {
  const source: Raster = {
    width: 7,
    height: 1,
    rgba: Uint8Array.of(
      254,
      254,
      254,
      255,
      12,
      14,
      12,
      255,
      193,
      0,
      0,
      255,
      255,
      255,
      0,
      255,
      0,
      0,
      192,
      255,
      0,
      128,
      0,
      255,
      0,
      0,
      0,
      0,
    ),
  };
  const palette = quantize(source);
  assert.deepEqual([...palette.ids], [0, 1, 2, 3, 4, 5, 0]);
  assert.deepEqual([...palette.rgba.slice(-4)], [255, 255, 255, 255]);
  assert.equal(source.rgba.at(-1), 0);
});

test("rejects incomplete input", () => {
  assert.throws(
    () => quantize({ width: 1, height: 1, rgba: Uint8Array.of(1, 2, 3) }),
    RangeError,
  );
});

test("preserves neutral text and antialiasing without introducing green fringes", () => {
  const colors = quantize({
    width: 2,
    height: 1,
    rgba: Uint8Array.of(114, 114, 114, 255, 145, 145, 145, 255),
  });
  assert.deepEqual([...colors.ids], [1, 0]);
});
