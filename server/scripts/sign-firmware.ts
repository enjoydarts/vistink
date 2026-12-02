import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
} from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  firmwareImageIdentity,
  maxOtaImage,
  otaImageName,
  otaSignedText,
  parseOtaManifest,
} from "../src/ota.ts";

const [source, privateKey, output, ...rest] = process.argv.slice(2);
if (!source || !privateKey || !output || rest.length)
  throw new Error(
    "Usage: npm run ota:sign -- firmware.bin private.pem asset-directory",
  );

const info = await stat(source);
if (!info.isFile() || info.size > maxOtaImage)
  throw new Error("Invalid application size");
const image = await readFile(source);
const identity = firmwareImageIdentity(image);
if (!identity) throw new Error("Vistink E1002 application identity is missing");
const key = createPrivateKey(await readFile(privateKey));
if (
  key.asymmetricKeyType !== "ec" ||
  key.asymmetricKeyDetails?.namedCurve !== "prime256v1"
)
  throw new Error("Signing requires a P-256 private key");

const publicKey = createPublicKey(key).export({ type: "spki", format: "pem" });
if (!image.includes(publicKey + "\0"))
  throw new Error("Application does not contain the matching OTA public key");

const payload = otaSignedText({
  ...identity,
  size: image.length,
  sha256: createHash("sha256").update(image).digest("hex"),
});
const signature = sign("sha256", Buffer.from(payload), key).toString(
  "base64url",
);
const manifest = payload + signature + "\n";
if (!parseOtaManifest(manifest)) throw new Error("Invalid generated manifest");

const directory = join(output, "ota");
await mkdir(directory, { recursive: true });
const filename = otaImageName(identity.version);
await writeFile(join(directory, filename), image, { flag: "wx" });
const temporary = join(directory, "manifest.txt." + process.pid + ".tmp");
await writeFile(temporary, manifest, { flag: "wx" });
await rename(temporary, join(directory, "manifest.txt"));
console.log(filename + " (" + identity.channel + ")");
