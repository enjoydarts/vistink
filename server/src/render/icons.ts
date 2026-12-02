import type { WeatherIcon } from "./model.ts";

const sun =
  '<circle cx="32" cy="32" r="21" fill="#ff0" stroke="#000"/><path d="M32 3v4m0 50v4M3 32h4m50 0h4M11 11l3 3m36 36 3 3m0-42-3 3M14 50l-3 3" stroke="#000" stroke-width="1.6"/>';
const cloud =
  '<path d="M10 47c-6-14 6-21 15-20 5-12 21-11 25 0 9-1 14 8 10 20Z" fill="#fff" stroke="#000" stroke-width="2.5"/>';
const weather: Record<WeatherIcon, string> = {
  sun,
  moon: '<path d="M45 52A23 23 0 0 1 21 13a24 24 0 0 0 24 39Z" fill="#ff0" stroke="#000" stroke-width="2"/>',
  "partly-cloudy": `<g transform="translate(0 -4) scale(.78)">${sun}</g><g transform="translate(5 2) scale(.9)">${cloud}</g>`,
  cloud,
  rain: '<path d="M3 34Q32-10 61 34Z" fill="#0000c0"/><path d="M31 34v14q1 8 10 5" fill="none" stroke="#0000c0" stroke-width="4"/>',
  snow: '<path d="M32 6v52M9 19l46 26M9 45l46-26M25 11l7 7 7-7m-14 42 7-7 7 7M12 25l9-1-3-10m34 25-9 1 3 10M12 39l9 1-3 10m34-25-9-1 3-10" fill="none" stroke="#0000c0" stroke-width="2.5"/>',
  unknown: '<path d="M19 32h26" stroke="#000" stroke-width="3"/>',
};

export function weatherIcon(icon: WeatherIcon) {
  return `<svg viewBox="0 0 64 64" aria-hidden="true">${weather[icon]}</svg>`;
}
