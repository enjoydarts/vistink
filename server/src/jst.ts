const dayMs = 86_400_000;
const jstMs = 9 * 3_600_000;

export function jstDate(date: Date, offset = 0): string {
  return new Date(date.getTime() + jstMs + offset * dayMs)
    .toISOString()
    .slice(0, 10);
}

export function calendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false;
  const date = new Date(value + "T00:00:00Z");
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}
