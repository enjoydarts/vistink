import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  firmwareImageIdentity,
  otaImageName,
  otaSignedText,
  parseOtaManifest,
} from "../src/ota.ts";
import { frameApp, type FrameServices } from "../src/routes/frame.ts";

const token = "A".repeat(43);
const image = Buffer.alloc(1024);
image[0] = 0xe9;
image.writeUInt16LE(9, 12);
image.writeUInt32LE(0xabcd5432, 32);
for (const [offset, value] of [
  [288, "VSTKOTA"],
  [296, "vistink"],
  [304, "e1002"],
  [312, "0.1.1"],
  [330, "production"],
  [342, "nvs"],
] as const)
  image.write(value, offset);
const identity = firmwareImageIdentity(image)!;
const imageSha256 = createHash("sha256").update(image).digest("hex");
const fields = { ...identity, size: image.length, sha256: imageSha256 };
const payload = otaSignedText(fields);
const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const signature = sign("sha256", Buffer.from(payload), pair.privateKey);
const manifest = payload + signature.toString("base64url") + "\n";
const digest = createHash("sha256").update(token).digest("hex");

test("reads the image identity and constructs a signed canonical manifest", () => {
  assert.deepEqual(identity, { version: "0.1.1", channel: "production" });
  assert.deepEqual(parseOtaManifest(manifest), {
    ...fields,
    signature: signature.toString("base64url"),
  });
  assert.ok(verify("sha256", Buffer.from(payload), pair.publicKey, signature));
  assert.ok(
    !verify(
      "sha256",
      Buffer.from(payload.replace("0.1.1", "0.1.2")),
      pair.publicKey,
      signature,
    ),
  );
  for (const changed of [manifest.replace("0.1.1", "00.1.1"), manifest + "\n"])
    assert.equal(parseOtaManifest(changed), null);
  const seededImage = Buffer.from(image);
  seededImage.write("seeded", 342);
  assert.equal(firmwareImageIdentity(seededImage), null);
});

test("authenticates OTA requests and serves only the declared release", async () => {
  let reads = 0;
  let declaredLength: string | undefined;
  let asset = new Uint8Array(image);
  let allow = true;
  const services: FrameServices = {
    deviceTokens: JSON.stringify({ test: digest }),
    now: () => new Date(),
    buildDashboard: () => {
      throw new Error("Unexpected frame render");
    },
    allowed: async () => allow,
    read: async () => null,
    write: async () => {},
    render: () => {
      throw new Error("Unexpected frame render");
    },
    firmware: {
      fetch: async (request) => {
        reads++;
        assert.equal(request.headers.has("Authorization"), false);
        const { pathname } = new URL(request.url);
        if (pathname === "/ota/manifest.txt") return new Response(manifest);
        assert.equal(pathname, "/ota/" + otaImageName(identity.version));
        return new Response(asset, {
          headers: declaredLength ? { "Content-Length": declaredLength } : {},
        });
      },
    },
  };
  const request = (
    suffix: string,
    bearer = true,
    url = "https://worker.test",
    id = "test",
  ) =>
    frameApp.fetch(
      new Request(url + "/v1/devices/" + id + "/firmware/" + suffix, {
        headers: bearer ? { Authorization: "Bearer " + token } : {},
      }),
      services,
    );
  assert.equal((await request("manifest", false)).status, 401);
  assert.equal(
    (await request("manifest", true, "http://worker.test")).status,
    403,
  );
  assert.equal(
    (await request("manifest", true, "https://worker.test", "other")).status,
    403,
  );
  assert.equal(reads, 0);
  const metadata = await request("manifest");
  assert.equal(metadata.status, 200);
  assert.equal(
    metadata.headers.get("content-type"),
    "text/plain; charset=utf-8",
  );
  assert.equal(
    metadata.headers.get("cache-control"),
    "private, no-store, no-transform",
  );
  assert.equal(await metadata.text(), manifest);
  assert.equal((await request("image/0.1.0")).status, 404);
  const download = await request("image/0.1.1");
  assert.equal(download.status, 200);
  assert.equal(download.headers.get("content-length"), String(image.length));
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), image);
  declaredLength = String(image.length + 1);
  assert.equal((await request("image/0.1.1")).status, 503);
  declaredLength = undefined;
  asset = new Uint8Array(image.length + 1);
  assert.equal((await request("image/0.1.1")).status, 503);
  asset = new Uint8Array(image);
  asset[asset.length - 1] = 1;
  assert.equal((await request("image/0.1.1")).status, 503);
  allow = false;
  assert.equal((await request("manifest")).status, 429);
});

test("the signing tool requires the matching public key in the release image", () => {
  const directory = mkdtempSync(join(tmpdir(), "vistink-sign-test-"));
  try {
    const binary = join(directory, "firmware.bin");
    const pem = join(directory, "key.pem");
    const signer = fileURLToPath(
      new URL("../scripts/sign-firmware.ts", import.meta.url),
    );
    writeFileSync(
      pem,
      pair.privateKey.export({ type: "pkcs8", format: "pem" }),
      {
        mode: 0o600,
      },
    );
    writeFileSync(binary, image);
    const sign = (output: string) =>
      spawnSync(
        process.execPath,
        [signer, binary, pem, join(directory, output)],
        {
          encoding: "utf8",
        },
      );
    const missingKey = sign("invalid");
    assert.equal(missingKey.status, 1);
    assert.match(missingKey.stderr, /matching OTA public key/);
    const complete = Buffer.from(image);
    complete.write(
      pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
      400,
    );
    writeFileSync(binary, complete);
    assert.equal(sign("valid").status, 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
