import type { Renewal } from "./model.ts";

export const decimalAmountPattern = /^(-?)(\d{1,24})(?:\.(\d{1,12}))?$/;

const yenAndDollar = new Set(["JPY", "USD"]);

export function currencyAmount(renewal: Renewal) {
  const { currency, amountMinor, amountDecimal } = renewal;
  if (!/^[A-Z]{3}$/.test(currency)) return "--";
  const options = {
    style: "currency",
    currency,
    currencyDisplay: yenAndDollar.has(currency) ? "narrowSymbol" : "code",
  } as const;
  const basis = new Intl.NumberFormat("en-US", options);
  const digits = basis.resolvedOptions().maximumFractionDigits ?? 0;

  let integer: bigint;
  let fraction: string;
  let negative: boolean;
  if (amountDecimal !== undefined) {
    const amount = decimalAmountPattern.exec(amountDecimal);
    if (!amount) return "--";
    negative = amount[1] === "-";
    integer = BigInt(amount[2]);
    fraction = (amount[3] ?? "").replace(/0+$/, "").padEnd(digits, "0");
  } else {
    if (amountMinor === null || !Number.isSafeInteger(amountMinor)) return "--";
    const minor = BigInt(amountMinor);
    const scale = 10n ** BigInt(digits);
    negative = minor < 0n;
    const absolute = negative ? -minor : minor;
    integer = absolute / scale;
    fraction =
      digits === 0 ? "" : (absolute % scale).toString().padStart(digits, "0");
  }
  const signed = negative ? (integer === 0n ? -0 : -integer) : integer;
  const formatter =
    fraction.length === digits
      ? basis
      : new Intl.NumberFormat("en-US", {
          ...options,
          minimumFractionDigits: fraction.length,
          maximumFractionDigits: fraction.length,
        });
  return formatter
    .formatToParts(signed)
    .map((part) => (part.type === "fraction" ? fraction : part.value))
    .join("");
}
