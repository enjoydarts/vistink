import { calendarDate } from "../jst.ts";
import { isObject, providerJson, type FetchJson } from "./json.ts";

export interface FxRate {
  rate: number;
  observedAt: string;
  source: "Frankfurter";
  kind: "daily-reference";
}

export async function getUsdJpy(fetcher: FetchJson = fetch): Promise<FxRate> {
  const raw = await providerJson(
    fetcher,
    new URL("https://api.frankfurter.dev/v2/rate/usd/jpy"),
    4096,
  );
  if (
    !isObject(raw) ||
    !calendarDate(raw.date) ||
    raw.base !== "USD" ||
    raw.quote !== "JPY" ||
    typeof raw.rate !== "number" ||
    !Number.isFinite(raw.rate) ||
    raw.rate <= 0
  ) {
    throw new Error("Invalid Frankfurter response");
  }
  return {
    rate: raw.rate,
    observedAt: raw.date,
    source: "Frankfurter",
    kind: "daily-reference",
  };
}
