import assert from "node:assert/strict";
import { test } from "node:test";
import { requestBrowser } from "../src/render/request-browser.ts";

test("opens a single browser for concurrent logos and the following frame", async () => {
  let opened = 0;
  let closed = 0;
  const browser = { close: async () => void closed++ };
  const session = requestBrowser(async () => {
    opened++;
    await Promise.resolve();
    return browser;
  }, new AbortController().signal);
  const use = (instance: typeof browser) => assert.equal(instance, browser);
  assert.equal(opened, 0);
  await Promise.all(Array.from({ length: 5 }, () => session.use(use)));
  await session.use(use);
  assert.deepEqual([opened, closed], [1, 0]);
  await Promise.all([session.close(), session.close()]);
  assert.deepEqual([opened, closed], [1, 1]);
});

test("closes a browser acquired after the request deadline", async () => {
  let closed = 0;
  let used = false;
  const controller = new AbortController();
  const opening = Promise.withResolvers<{ close(): Promise<void> }>();
  const session = requestBrowser(() => opening.promise, controller.signal);
  const result = session.use(() => (used = true));
  controller.abort();
  opening.resolve({ close: async () => void closed++ });
  await assert.rejects(result, { name: "AbortError" });
  await session.close();
  assert.deepEqual([used, closed], [false, 1]);
});

test("a failed logo browser acquisition still allows the frame to acquire a browser", async () => {
  let attempts = 0;
  let closed = 0;
  const session = requestBrowser(async () => {
    if (++attempts === 1) throw new Error("temporary browser failure");
    return { close: async () => void closed++ };
  }, new AbortController().signal);
  const results = await Promise.allSettled(
    Array.from({ length: 5 }, () => session.use(() => {})),
  );
  assert.ok(results.every((result) => result.status === "rejected"));
  assert.equal(attempts, 1);
  assert.equal(await session.use(() => "frame"), "frame");
  await session.close();
  assert.deepEqual([attempts, closed], [2, 1]);
});
