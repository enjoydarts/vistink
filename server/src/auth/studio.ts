import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

export async function verifyStudioAssertion(
  assertion: string,
  issuer: string,
  audience: string,
  keySet: JWTVerifyGetKey,
) {
  if (assertion.length > 8192) return false;
  try {
    await jwtVerify(assertion, keySet, {
      issuer,
      audience,
      algorithms: ["RS256"],
      requiredClaims: ["exp"],
    });
    return true;
  } catch {
    return false;
  }
}

let remote:
  { issuer: string; keys: ReturnType<typeof createRemoteJWKSet> } | undefined;

export function studioAuth(origin: string, issuer: string, audience: string) {
  if (
    !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer) ||
    !/^[a-f0-9]{64}$/.test(audience)
  )
    return undefined;
  try {
    if (!origin.startsWith("https://") || new URL(origin).origin !== origin)
      return undefined;
  } catch {
    return undefined;
  }
  if (remote?.issuer !== issuer) {
    remote = {
      issuer,
      keys: createRemoteJWKSet(new URL("/cdn-cgi/access/certs", issuer), {
        timeoutDuration: 3000,
      }),
    };
  }
  const keys = remote.keys;
  return {
    origin,
    verify: (assertion: string) =>
      verifyStudioAssertion(assertion, issuer, audience, keys),
  };
}
