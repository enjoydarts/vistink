import type { MarketId } from "./market.ts";

export const defaultPageOrder = [
  "home",
  "nikkei",
  "sp500",
  "nasdaq",
  "sox",
  "vix",
  "usdjpy",
] as const;
type BasePageId = (typeof defaultPageOrder)[number];
export type PageId = BasePageId | "weather";
export type MarketPageId = Exclude<BasePageId, "home">;
export const maxWeatherParts = 254;

export function marketPageId(page: MarketPageId): MarketId {
  return page === "usdjpy" ? "usdJpy" : page;
}

export interface PageConfig {
  order: readonly BasePageId[];
  homeOnSchedule: boolean;
  command?: { page: PageId; revision: string };
}

export const defaultPageConfig: PageConfig = {
  order: defaultPageOrder,
  homeOnSchedule: false,
};

export function isPageId(value: string): value is PageId {
  return value === "weather" || isBasePageId(value);
}

function isBasePageId(value: string): value is BasePageId {
  return defaultPageOrder.some((id) => value === id);
}

export function pageOrder(
  order: PageConfig["order"],
  weather: boolean,
): readonly PageId[] {
  return weather
    ? order.flatMap((page) =>
        page === "home" ? (["home", "weather"] as const) : [page],
      )
    : order;
}

const selectionRevision = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

interface PageRequest {
  page: PageId;
  legacy: boolean;
  displayed: PageId | null;
  scheduled: boolean;
  applied: string | null;
  weather: boolean;
  part: number | "last";
}

export function pageRequest(query: URLSearchParams): PageRequest | null {
  const page = query.get("page");
  if (page === null)
    return {
      page: "home",
      legacy: true,
      displayed: "home",
      scheduled: false,
      applied: null,
      weather: false,
      part: 1,
    };
  for (const field of [
    "page",
    "displayed",
    "schedule",
    "applied",
    "weather",
    "part",
  ]) {
    if (query.getAll(field).length > 1) return null;
  }
  const displayed = query.get("displayed");
  const scheduled = query.get("schedule");
  const applied = query.get("applied");
  const weather = query.get("weather");
  const part = query.get("part");
  if (
    !isPageId(page) ||
    (displayed !== null && !isPageId(displayed)) ||
    (weather !== null && weather !== "1") ||
    ((page === "weather" || displayed === "weather") && weather !== "1") ||
    (part !== null &&
      (page !== "weather" ||
        (part !== "last" &&
          (!/^[1-9]\d{0,2}$/.test(part) || Number(part) > maxWeatherParts)))) ||
    (scheduled !== null && scheduled !== "1") ||
    (applied !== null && !selectionRevision.test(applied))
  )
    return null;
  return {
    page,
    displayed,
    scheduled: scheduled === "1",
    applied,
    legacy: false,
    weather: weather === "1",
    part: part === "last" ? part : Number(part ?? "1"),
  };
}

export function targetPage(
  request: PageRequest,
  config: PageConfig,
): { page: PageId; legacy: boolean; revision?: string } {
  if (request.legacy) return { page: "home", legacy: true };
  if (
    config.command &&
    config.command.revision !== request.applied &&
    (request.weather || config.command.page !== "weather")
  )
    return { ...config.command, legacy: false };
  return {
    page: request.scheduled && config.homeOnSchedule ? "home" : request.page,
    legacy: false,
  };
}

export function pageConfig(fields: URLSearchParams): PageConfig | null {
  const order = fields.getAll("order");
  const schedule = fields.getAll("homeOnSchedule");
  if (
    order.length !== defaultPageOrder.length ||
    new Set(order).size !== defaultPageOrder.length ||
    !order.every(isBasePageId) ||
    schedule.length > 1 ||
    (schedule.length === 1 && schedule[0] !== "1")
  )
    return null;
  return { order, homeOnSchedule: schedule.length === 1 };
}
