export type WeatherIcon =
  "sun" | "moon" | "partly-cloudy" | "cloud" | "rain" | "snow" | "unknown";

export interface ForecastDay {
  date: string;
  icon: WeatherIcon;
  high: number | null;
  low: number | null;
}

export interface Renewal {
  date: string;
  initials: string;
  badgeColor: "black" | "red" | "blue" | "green";
  amountMinor: number | null;
  currency: string;
  amountDecimal?: string;
  logoPng?: string;
}

export type Section<T> =
  | { status: "ready" | "stale"; items: T }
  | { status: "unavailable" | "unconfigured" };

export interface WeatherView {
  icon: WeatherIcon;
  description: string;
  outside: number | null;
  high: number | null;
  low: number | null;
  rainChance: number | null;
  wind: number | null;
  forecast: readonly ForecastDay[];
  source?: "Open-Meteo";
}
export interface Dashboard {
  renderedAt: string;
  location: string | null;
  locationSource?: "HeartRails";
  weather: Section<WeatherView>;
  inside: { temperature: number | null; humidity: number | null };
  fx: Section<{ rate: number; observedAt?: string }>;
  renewals: Section<readonly Renewal[]>;
  device: {
    ssid: string | null;
    ipv4: string | null;
    rssi: number | null;
    battery: number | null;
    version: string | null;
  };
}
