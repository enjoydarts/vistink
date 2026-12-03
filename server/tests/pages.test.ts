import assert from "node:assert/strict";
import { test } from "node:test";
import {
  defaultPageOrder,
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
