import { readBounded } from "./body.ts";
import { hashPattern, sha256 } from "./frame.ts";

export const maxOtaManifest = 512;
export const maxOtaImage = 8 * 1024 * 1024;
export const minOtaImage = 350;
export const otaTextType = "text/plain; charset=utf-8";
const protocol = "VISTINK-OTA-1";

export type OtaChannel = "production" | "lan";
export interface OtaIdentity {
  version: string;
  channel: OtaChannel;
}
export interface OtaManifest extends OtaIdentity {
  size: number;
  sha256: string;
  signature: string;
}

export function otaChannel(value: string): value is OtaChannel {
  return value === "production" || value === "lan";
}

export function otaVersion(value: string) {
  const part = "(0|[1-9][0-9]{0,4})";
  const match = new RegExp("^" + part + "\\." + part + "\\." + part + "$").exec(
    value,
  );
  return (
    !!match &&
    match[0] === value &&
    match.slice(1).every((component) => Number(component) <= 65535)
  );
}

export function otaSignedText(fields: Omit<OtaManifest, "signature">) {
  return [
    protocol,
    fields.channel,
    "vistink",
    "e1002",
    fields.version,
    fields.size,
    fields.sha256,
    "",
  ].join("\n");
}

export function parseOtaManifest(body: string): OtaManifest | null {
  if (body.length > maxOtaManifest) return null;
  const lines = body.split("\n");
  if (lines.length !== 9 || lines[8] !== "") return null;
  const [header, channel, product, model, version, length, sha256, signature] =
    lines;
  const size = Number(length);
  if (
    header !== protocol ||
    !otaChannel(channel) ||
    product !== "vistink" ||
    model !== "e1002" ||
    !otaVersion(version) ||
    !Number.isSafeInteger(size) ||
    size < minOtaImage ||
    size > maxOtaImage ||
    String(size) !== length ||
    sha256.length !== 64 ||
    !hashPattern.test(sha256) ||
    !/^[A-Za-z0-9_-]{11,96}$/.test(signature)
  )
    return null;
  const encoded = Buffer.from(signature, "base64url");
  return encoded.length >= 8 &&
    encoded.length <= 72 &&
    encoded[0] === 0x30 &&
    encoded.toString("base64url") === signature
    ? { channel, version, size, sha256, signature }
    : null;
}

export function otaImageName(version: string) {
  return "vistink-e1002-v" + version + ".bin";
}

export function firmwareImageIdentity(bytes: Buffer): OtaIdentity | null {
  if (
    bytes.length < minOtaImage ||
    bytes.length > maxOtaImage ||
    bytes[0] !== 0xe9 ||
    bytes.readUInt16LE(12) !== 9 ||
    bytes.readUInt32LE(32) !== 0xabcd5432
  )
    return null;
  const identity = bytes.subarray(288, minOtaImage);
  function field(offset: number, size: number) {
    const block = identity.subarray(offset, offset + size);
    const end = block.indexOf(0);
    if (end < 0 || block.subarray(end).some((byte) => byte !== 0)) return "";
    return block.subarray(0, end).toString("latin1");
  }
  if (
    field(0, 8) !== "VSTKOTA" ||
    field(8, 8) !== "vistink" ||
    field(16, 8) !== "e1002" ||
    field(54, 8) !== "nvs"
  )
    return null;
  const version = field(24, 18);
  const channel = field(42, 12);
  return otaVersion(version) && otaChannel(channel)
    ? { version, channel }
    : null;
}

export interface FirmwareAssets {
  fetch(request: Request): Promise<Response>;
}

function fetchAsset(assets: FirmwareAssets, name: string) {
  return assets.fetch(
    new Request("https://ota.vistink.invalid/ota/" + name, {
      headers: { "Accept-Encoding": "identity" },
      redirect: "manual",
    }),
  );
}

export async function firmwareResponse(
  assets: FirmwareAssets,
  requestedVersion?: string,
) {
  const response = await fetchAsset(assets, "manifest.txt");
  if (response.status === 404) return null;
  if (response.status !== 200) {
    await response.body?.cancel();
    throw new Error("Firmware manifest unavailable");
  }
  const bytes = await readBounded(response.body, maxOtaManifest);
  const manifest = parseOtaManifest(
    new TextDecoder("utf-8", { fatal: true }).decode(bytes),
  );
  if (!manifest) throw new Error("Firmware manifest invalid");
  if (requestedVersion === undefined)
    return new Response(bytes, {
      headers: {
        "Content-Type": otaTextType,
        "Content-Length": String(bytes.length),
      },
    });
  if (requestedVersion !== manifest.version) return null;

  const image = await fetchAsset(assets, otaImageName(manifest.version));
  const contentLength = image.headers.get("Content-Length");
  const encoding = image.headers.get("Content-Encoding");
  if (
    image.status !== 200 ||
    !image.body ||
    (contentLength !== null && contentLength !== String(manifest.size)) ||
    (encoding !== null && encoding !== "identity")
  ) {
    await image.body?.cancel();
    throw new Error("Firmware image unavailable");
  }
  // Static Assets may omit Content-Length. Give the device a fixed-length
  // response after checking the bounded asset against the release manifest.
  const firmware = await readBounded(image.body, manifest.size);
  if (
    firmware.length !== manifest.size ||
    (await sha256(firmware)) !== manifest.sha256
  )
    throw new Error("Firmware image does not match the manifest");
  return new Response(firmware, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(manifest.size),
    },
  });
}
