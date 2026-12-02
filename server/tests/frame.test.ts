import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { sha256, encodeFrame, frameLength } from "../src/frame.ts";

const vector = JSON.parse(
  readFileSync(
    new URL("../../protocol/test-vectors/epd6-v1.json", import.meta.url),
    "utf8",
  ),
);
const ids = new Uint8Array(384_000);
ids.set([0, 1, 2, 3, 4, 5]);
ids.set([5, 4, 3, 2, 1, 0], ids.length - 6);

test("encodes the shared vector, including nibble order and complete SHA-256", async () => {
  const bytes = encodeFrame(ids);
  assert.equal(bytes.length, 192_016);
  assert.equal(bytes.length, frameLength);
  assert.equal(
    Buffer.from(bytes.subarray(0, 16)).toString("hex"),
    vector.header_hex,
  );
  assert.equal(Buffer.from(bytes.subarray(16, 19)).toString("hex"), "012345");
  assert.equal(Buffer.from(bytes.subarray(-3)).toString("hex"), "543210");
  assert.equal(await sha256(bytes), vector.sha256);
});

test("rejects pixels outside the six-color palette and incorrect size", () => {
  assert.throws(() => encodeFrame(new Uint8Array(1)), RangeError);
  const unknown = ids.slice();
  unknown[383_999] = 6;
  assert.throws(() => encodeFrame(unknown), RangeError);
});
