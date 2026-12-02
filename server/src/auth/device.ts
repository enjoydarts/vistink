import { timingSafeEqual } from "node:crypto";
import { hashPattern, sha256 } from "../frame.ts";

const devicePattern = /^[a-zA-Z0-9_-]{1,64}$/;
const bearerPattern = /^Bearer ([A-Za-z0-9_-]{43})$/i;

export async function authorizeDevice(
  id: string,
  authorization: string | null,
  deviceTokens: string | undefined,
): Promise<401 | 403 | 503 | null> {
  const token = authorization?.match(bearerPattern)?.[1];
  if (!token) return 401;
  let keys: unknown;
  try {
    keys = JSON.parse(deviceTokens ?? "");
  } catch {
    return 503;
  }
  if (!keys || typeof keys !== "object" || Array.isArray(keys)) return 503;
  const devices = Object.entries(keys);
  if (devices.length === 0 || devices.length > 32) return 503;

  const candidate = Buffer.from(await sha256(token), "hex");
  let matched: string | undefined;
  for (const [device, digest] of devices) {
    if (
      !devicePattern.test(device) ||
      typeof digest !== "string" ||
      !hashPattern.test(digest)
    )
      return 503;
    if (timingSafeEqual(candidate, Buffer.from(digest, "hex"))) {
      if (matched !== undefined) return 503;
      matched = device;
    }
  }
  if (matched === undefined) return 401;
  return matched === id ? null : 403;
}
