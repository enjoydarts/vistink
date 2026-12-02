import { readBounded } from "../body.ts";

export type FetchJson = (url: URL, init?: RequestInit) => Promise<Response>;

export class ProviderResponseError extends Error {
  readonly status: number;

  constructor(status: number) {
    super("Provider response unavailable");
    this.status = status;
  }
}

export async function providerJson(
  fetcher: FetchJson,
  url: URL,
  maximum: number,
  authorization?: string,
): Promise<unknown> {
  const response = await fetcher(url, {
    headers: {
      Accept: "application/json",
      ...(authorization ? { Authorization: "Bearer " + authorization } : {}),
    },
    redirect: "manual",
    signal: AbortSignal.timeout(5000),
  });
  if (
    response.status !== 200 ||
    response.headers.get("content-type")?.split(";")[0].trim() !==
      "application/json"
  ) {
    await response.body?.cancel();
    throw new ProviderResponseError(response.status);
  }
  const bytes = await readBounded(response.body, maximum);
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function nullableNumber(value: unknown, min: number, max: number) {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= min &&
    value <= max
    ? value
    : null;
}
