const minute = 60_000;
const freshFor = 60 * minute;
const staleAfter = 12 * freshFor;
const maximumBackoff = freshFor;
// Both map requests can time out before this reservation expires.
const reservation = 20_000;

export interface WeatherSource<T> {
  value: T | null;
  failed: boolean;
  stale: boolean;
}

export interface WeatherSourceEntry<T> {
  value: T | null;
  fetchedAt: number | null;
  failures: number;
  nextAttemptAt: number;
}

interface WeatherSourceCell<T> {
  read(): WeatherSourceEntry<T> | undefined;
  write(entry: WeatherSourceEntry<T>): void;
}

export function emptyWeatherSource<T>(failed = false): WeatherSource<T> {
  return { value: null, failed, stale: false };
}

export async function refreshWeatherSource<T>(
  cell: WeatherSourceCell<T>,
  now: number,
  issuedAt: (value: T) => number,
  load: (previous: T | null) => Promise<T>,
): Promise<WeatherSource<T>> {
  const previous = cell.read() ?? {
    value: null,
    fetchedAt: null,
    failures: 0,
    nextAttemptAt: 0,
  };
  const present = ({
    value,
    failures,
  }: WeatherSourceEntry<T>): WeatherSource<T> => ({
    value,
    failed: failures > 0,
    stale: value !== null && now - issuedAt(value) >= staleAfter,
  });
  if (now < previous.nextAttemptAt) return present(previous);
  const ticket = { ...previous, nextAttemptAt: now + reservation };
  // The Durable Object storage read and write are synchronous. Concurrent
  // requests can serve the previous result while this refresh is in flight.
  cell.write(ticket);
  let next: WeatherSourceEntry<T>;
  try {
    next = {
      value: await load(previous.value),
      fetchedAt: now,
      failures: 0,
      nextAttemptAt: now + freshFor,
    };
  } catch {
    const failures = Math.min(previous.failures + 1, 5);
    const delay = Math.min(5 * minute * 2 ** (failures - 1), maximumBackoff);
    next = { ...previous, failures, nextAttemptAt: now + delay };
  }
  const current = cell.read();
  if (current && current.nextAttemptAt !== ticket.nextAttemptAt)
    return present(current);
  cell.write(next);
  return present(next);
}
