import { height, width } from "./render/dashboard.ts";

export const frameFormat = "epd6-v1";
const headerLength = 16;
const pixelCount = width * height;
const payloadLength = pixelCount / 2;
export const frameLength = headerLength + payloadLength;
export const hashPattern = /^[a-f0-9]{64}$/;

export function encodeFrame(pixels: Uint8Array): Uint8Array<ArrayBuffer> {
  if (pixels.length !== pixelCount)
    throw new RangeError("Unexpected pixel count");
  const output = new Uint8Array(frameLength);
  const header = new DataView(output.buffer);
  output.set([0x45, 0x50, 0x44, 0x36, 1]);
  header.setUint16(6, width, true);
  header.setUint16(8, height, true);
  header.setUint32(10, payloadLength, true);
  for (let index = 0; index < pixelCount; index += 2) {
    const left = pixels[index];
    const right = pixels[index + 1];
    if (left > 5 || right > 5) throw new RangeError("Unknown color ID");
    output[headerLength + index / 2] = (left << 4) | right;
  }
  return output;
}

export async function sha256(input: string | BufferSource): Promise<string> {
  const bytes =
    typeof input === "string" ? new TextEncoder().encode(input) : input;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
