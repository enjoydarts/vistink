import assert from "node:assert/strict";
import { test } from "node:test";
import {
  defaultPageOrder,
  pageOrder,
  pageConfig,
  pageRequest,
  targetPage,
  type PageConfig,
} from "../src/pages.ts";

const command = {
  page: "vix",
  revision: "dd0867b8-a1bb-4f8b-9e8c-127fd2517218",
} as const;
const config: PageConfig = {
  order: ["home", "vix", "nikkei", "sp500", "nasdaq", "sox", "usdjpy"],
  homeOnSchedule: true,
  command,
};

test("legacy requests default to home without applying Studio's page command", () => {
  const legacy = pageRequest(new URLSearchParams());
  assert.deepEqual(targetPage(legacy!, config), { page: "home", legacy: true });
});

test("weather is negotiated and follows home even after reordering", () => {
  const order = [
    "usdjpy",
    "nikkei",
    "sp500",
    "home",
    "nasdaq",
    "sox",
    "vix",
  ] as const;
  assert.deepEqual(pageOrder(order, true), [
    "usdjpy",
    "nikkei",
    "sp500",
    "home",
    "weather",
    "nasdaq",
    "sox",
    "vix",
  ]);
  assert.equal(pageOrder(order, false), order);
  for (const query of [
    "page=weather",
    "page=weather&weather=0",
    "page=weather&weather=1&weather=1",
    "page=weather&weather=1&part=0",
    "page=weather&weather=1&part=255",
    "page=home&weather=1&part=2",
    "page=weather&weather=1&part=2&part=last",
    "page=home&displayed=weather",
  ]) {
    assert.equal(pageRequest(new URLSearchParams(query)), null, query);
  }
  const settings = {
    ...config,
    command: { ...command, page: "weather" as const },
  };
  const current = pageRequest(
    new URLSearchParams("page=weather&weather=1&part=last"),
  )!;
  assert.equal(current.part, "last");
  assert.equal(targetPage(current, settings).page, "weather");
  assert.equal(
    targetPage(pageRequest(new URLSearchParams("page=home"))!, settings).page,
    "home",
  );
});

test("page request permits exactly the seven page IDs and validated acknowledgement", () => {
  for (const page of defaultPageOrder) {
    assert.equal(pageRequest(new URLSearchParams({ page }))?.page, page);
  }
  for (const query of [
    "page=USDJPY",
    "page=",
    "page=home&page=sox",
    "page=home&displayed=etc",
    "page=home&schedule=2",
    "page=home&applied=bogus",
  ]) {
    assert.equal(pageRequest(new URLSearchParams(query)), null, query);
  }
});

test("pending direct selection overrides once; otherwise timer-only home applies", () => {
  const request = (fields: Record<string, string>) =>
    pageRequest(new URLSearchParams({ page: "nikkei", ...fields }))!;
  assert.deepEqual(targetPage(request({ schedule: "1" }), config), {
    page: "vix",
    legacy: false,
    revision: command.revision,
  });
  assert.deepEqual(
    targetPage(request({ schedule: "1", applied: command.revision }), config),
    { page: "home", legacy: false },
  );
  assert.deepEqual(targetPage(request({ applied: command.revision }), config), {
    page: "nikkei",
    legacy: false,
  });
});

test("order may be rearranged once each and home-on-schedule defaults off", () => {
  const order = new URLSearchParams(
    config.order.map((page) => ["order", page]),
  );
  assert.deepEqual(pageConfig(order), {
    order: config.order,
    homeOnSchedule: false,
  });
  order.append("homeOnSchedule", "1");
  assert.deepEqual(pageConfig(order), {
    order: config.order,
    homeOnSchedule: true,
  });
  order.append("order", "home");
  assert.equal(pageConfig(order), null);
});
