import assert from "node:assert/strict";
import { test } from "node:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { studioAuth, verifyStudioAssertion } from "../src/auth/studio.ts";

const issuer = "https://studio-test.cloudflareaccess.com";
const audience = "a".repeat(64);

test("requires the team signature, application audience, issuer, and an unexpired assertion", async () => {
  const key = await generateKeyPair("RS256");
  const foreign = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(key.publicKey)), kid: "studio-key" };
  const keySet = createLocalJWKSet({ keys: [jwk] });
  const verify = (value: string) =>
    verifyStudioAssertion(value, issuer, audience, keySet);
  const sign = (claims = {}, privateKey = key.privateKey) =>
    new SignJWT({
      iss: issuer,
      aud: [audience],
      exp: Math.floor(Date.now() / 1000) + 60,
      ...claims,
    })
      .setProtectedHeader({ alg: "RS256", kid: jwk.kid })
      .sign(privateKey);
  assert.equal(await verify(await sign()), true);
  assert.equal(await verify(await sign({}, foreign.privateKey)), false);
  assert.equal(
    await verify(await sign({ iss: "https://other.cloudflareaccess.com" })),
    false,
  );
  assert.equal(await verify(await sign({ aud: ["b".repeat(64)] })), false);
  assert.equal(await verify(await sign({ exp: 1 })), false);
  assert.equal(await verify(await sign({ exp: undefined })), false);
  assert.equal(
    await verify(await sign({ nbf: Math.floor(Date.now() / 1000) + 120 })),
    false,
  );
});

test("requires a separate HTTPS origin and a configured Cloudflare Access team", () => {
  assert.deepEqual(
    studioAuth("http://studio.example.invalid", issuer, audience),
    undefined,
  );
  assert.deepEqual(
    studioAuth("https://studio.example.invalid/path", issuer, audience),
    undefined,
  );
  assert.deepEqual(
    studioAuth(
      "https://studio.example.invalid",
      "https://wrong.example.invalid",
      audience,
    ),
    undefined,
  );
  assert.deepEqual(
    studioAuth("https://studio.example.invalid", issuer, ""),
    undefined,
  );
  assert.equal(
    studioAuth("https://studio.example.invalid", issuer, audience)?.origin,
    "https://studio.example.invalid",
  );
});
