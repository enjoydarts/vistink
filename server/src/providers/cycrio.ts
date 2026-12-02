import { decimalAmountPattern } from "../render/money.ts";
import { calendarDate, jstDate } from "../jst.ts";
import type { Renewal } from "../render/model.ts";
import { isObject, providerJson, type FetchJson } from "./json.ts";

export interface CycrioConfig {
  origin: string;
  token: string;
}

export type CycrioRenewal = Renewal & { id: string; logoUrl: string | null };

export async function getUpcoming(
  config: CycrioConfig,
  now: Date,
  fetcher: FetchJson = fetch,
): Promise<CycrioRenewal[]> {
  const origin = new URL(config.origin);
  if (
    origin.protocol !== "https:" ||
    origin.username ||
    origin.password ||
    origin.search ||
    origin.hash ||
    origin.pathname !== "/"
  ) {
    throw new Error("Invalid Cycrio origin");
  }
  const url = new URL("/v1/external/subscriptions/upcoming?days=365", origin);
  const raw = await providerJson(fetcher, url, 256 * 1024, config.token);
  const day = jstDate(now);
  if (
    !isObject(raw) ||
    raw.timezone !== "Asia/Tokyo" ||
    !calendarDate(raw.from) ||
    !calendarDate(raw.until) ||
    raw.from > day ||
    raw.until <= day ||
    !Array.isArray(raw.upcoming)
  ) {
    throw new Error("Invalid Cycrio response");
  }

  const entries: CycrioRenewal[] = [];
  const ids = new Set<string>();
  for (const row of raw.upcoming) {
    if (
      !isObject(row) ||
      !calendarDate(row.date) ||
      typeof row.status !== "string" ||
      typeof row.subscription_id !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        row.subscription_id,
      ) ||
      typeof row.service !== "string" ||
      ids.has(row.subscription_id)
    ) {
      throw new Error("Invalid Cycrio renewal");
    }
    ids.add(row.subscription_id);
    if (
      (row.status !== "active" && row.status !== "unknown") ||
      row.date < day ||
      row.date >= raw.until
    )
      continue;
    const name =
      (typeof row.display_name === "string" && row.display_name.trim()) ||
      row.service.trim();
    const currency =
      typeof row.currency === "string" && /^[A-Z]{3}$/.test(row.currency)
        ? row.currency
        : null;
    entries.push({
      id: row.subscription_id,
      date: row.date,
      initials: [...name].slice(0, 2).join(""),
      badgeColor: "black",
      amountMinor: null,
      amountDecimal:
        currency &&
        typeof row.amount === "string" &&
        decimalAmountPattern.test(row.amount)
          ? row.amount
          : undefined,
      currency: currency ?? "XXX",
      logoUrl: typeof row.logo_url === "string" ? row.logo_url : null,
    });
  }
  return entries
    .sort(
      (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id, "en"),
    )
    .slice(0, 5);
}
