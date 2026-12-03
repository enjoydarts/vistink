import { timingSafeEqual } from "node:crypto";
import { hashPattern, sha256 } from "../frame.ts";

const devicePattern = /^[a-zA-Z0-9_-]{1,64}$/;
const bearerPattern = /^Bearer ([A-Za-z0-9_-]{43})$/i;

async function credentialHash(authorization: string | null) {
  const token = authorization?.match(bearerPattern)?.[1];
  return token ? Buffer.from(await sha256(token), "hex") : null;
}

function equalDigest(candidate: Buffer, digest: unknown) {
  return (
    typeof digest === "string" &&
    hashPattern.test(digest) &&
    timingSafeEqual(candidate, Buffer.from(digest, "hex"))
  );
}

export async function authorizeLocation(
  authorization: string | null,
  tokenHash: string,
  deviceTokens: string | undefined,
) {
  const candidate = await credentialHash(authorization);
  if (!candidate || !equalDigest(candidate, tokenHash)) return false;
  try {
    const devices: unknown = JSON.parse(deviceTokens ?? "{}");
    return (
      !!devices &&
      typeof devices === "object" &&
      !Object.values(devices).some((value) => equalDigest(candidate, value))
    );
  } catch {
    return false;
  }
}

export async function authorizeDevice(
  id: string,
  authorization: string | null,
  deviceTokens: string | undefined,
  locationTokenHash?: string,
): Promise<401 | 403 | 503 | null> {
  const candidate = await credentialHash(authorization);
  if (!candidate || equalDigest(candidate, locationTokenHash)) return 401;
  const devices = deviceDigests(deviceTokens);
  if (!devices) return 503;
  let matched: string | undefined;
  for (const [device, digest] of devices) {
    if (equalDigest(candidate, digest)) {
      if (matched !== undefined) return 503;
      matched = device;
    }
  }
  if (matched === undefined) return 401;
  return matched === id ? null : 403;
}

export function registeredDeviceIds(deviceTokens: string | undefined) {
  return deviceDigests(deviceTokens)?.map(([device]) => device) ?? [];
}

function deviceDigests(deviceTokens: string | undefined) {
  let keys: unknown;
  try {
    keys = JSON.parse(deviceTokens ?? "");
  } catch {
    return null;
  }
  if (!keys || typeof keys !== "object" || Array.isArray(keys)) return null;
  const devices = Object.entries(keys);
  if (
    devices.length === 0 ||
    devices.length > 32 ||
    devices.some(
      ([id, digest]) =>
        !devicePattern.test(id) ||
        typeof digest !== "string" ||
        !hashPattern.test(digest),
    )
  )
    return null;
  return devices;
}
