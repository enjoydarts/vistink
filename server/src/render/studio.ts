import { html, raw } from "hono/html";
import { brandPath, studioTitle, tagline } from "../brand.ts";

const sectionLinks = {
  frame: ["frame-heading", "画面プレビュー"],
  pages: ["pages-heading", "ページ設定"],
  location: ["location-heading", "滞在先"],
  market: ["market-heading", "市場データ"],
} as const;

export type StudioSection = keyof typeof sectionLinks;

export function studioLayout(
  nonce: string,
  origin: string,
  content: ReturnType<typeof html>,
  sections: readonly StudioSection[] = [],
) {
  return html`<!doctype html>
    <html lang="ja" prefix="og: https://ogp.me/ns#">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${studioTitle}</title>
        <link rel="icon" href="${brandPath.favicon}" />
        <link
          rel="apple-touch-icon"
          sizes="180x180"
          href="${brandPath.appleTouchIcon}"
        />
        <link
          rel="manifest"
          href="${brandPath.manifest}"
          crossorigin="use-credentials"
        />
        <meta property="og:title" content="${studioTitle}" />
        <meta property="og:description" content="${tagline}" />
        <meta property="og:type" content="website" />
        <meta property="og:url" content="${origin}/" />
        <meta property="og:image" content="${origin + brandPath.socialImage}" />
        <meta property="og:image:width" content="1200" />
        <meta property="og:image:height" content="630" />
        <meta property="og:image:alt" content="Vistink" />
        <style nonce="${nonce}">
          ${raw(studioCss)}
        </style>
      </head>
      <body>
        <a class="skip-link" href="#studio-main">本文へ移動</a>
        <div class="studio-shell">
          <aside class="studio-sidebar">
            <a class="studio-brand" href="/" aria-label="Vistink Studio">
              <span class="studio-logo">
                <img
                  src="${brandPath.logo}"
                  alt="Vistink"
                  width="120"
                  height="32"
                />
              </span>
              <span class="studio-name" aria-hidden="true">Studio</span>
            </a>
            <nav aria-label="Studio" class="studio-nav">
              <a href="/"
                ><span
                  class="nav-icon"
                  data-shape="devices"
                  aria-hidden="true"
                ></span
                >端末一覧</a
              >
              ${sections.map((section) => {
                const [target, label] = sectionLinks[section];
                return html`<a href="#${target}"
                  ><span
                    class="nav-icon"
                    data-shape="${section}"
                    aria-hidden="true"
                  ></span
                  >${label}</a
                >`;
              })}
            </nav>
            <a class="studio-about" href="/about">Vistinkについて</a>
          </aside>
          <main class="studio-main" id="studio-main" tabindex="-1">
            ${content}
          </main>
        </div>
      </body>
    </html>`;
}

const studioCss = `
:root {
  color-scheme: light;
  font: 16px/1.55 system-ui, -apple-system, "Hiragino Sans", sans-serif;
  --text: #15221d;
  --muted: #53645a;
  --page: #f2f5f3;
  --surface: #fff;
  --sidebar: #f8faf8;
  --accent: #205847;
  --accent-hover: #174434;
  --accent-text: #fff;
  --accent-soft: #e9f3ec;
  --border: #dce5df;
  --control: #788d81;
  --stage: #e9efeb;
  --stage-dot: #c5d2c9;
  --bezel: #2c3832;
  --warning: #704b19;
  --warning-soft: #faf2e4;
  --shadow: 0 1px 2px #19362808, 0 12px 28px #19362807;
  background: var(--page);
  color: var(--text);
}
@media (prefers-color-scheme: dark) {
  :root {
    color-scheme: dark;
    --text: #ecf3ee;
    --muted: #b0c2b6;
    --page: #141a17;
    --surface: #1d2621;
    --sidebar: #19211d;
    --accent: #b3dbc6;
    --accent-hover: #d0ecde;
    --accent-text: #183427;
    --accent-soft: #2b4136;
    --border: #34483d;
    --control: #718e7f;
    --stage: #18201c;
    --stage-dot: #3a4c41;
    --bezel: #43534a;
    --warning: #f0cb8c;
    --warning-soft: #3c3021;
    --shadow: 0 1px 3px #0005;
  }
  .studio-logo {
    /* Brighten the wordmark separately from the original mark. */
    --wordmark-start: calc(100% / 3);
    position: relative;
  }
  .studio-logo img {
    clip-path: inset(0 calc(100% - var(--wordmark-start)) 0 0);
  }
  .studio-logo::after {
    content: "";
    position: absolute;
    inset: 0;
    background: url("${brandPath.logo}") 0 0 / 100% 100% no-repeat;
    clip-path: inset(0 0 0 var(--wordmark-start));
    filter: invert(1);
    pointer-events: none;
  }
}
*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; }
h1, h2, h3, p, figure, dl, dd { margin: 0; }
a { color: var(--accent); text-underline-offset: .18em; }
a:hover { color: var(--accent-hover); }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
.skip-link {
  position: fixed;
  z-index: 2;
  top: 12px;
  left: 12px;
  padding: 8px 12px;
  background: var(--surface);
  transform: translateY(-180%);
}
.skip-link:focus { transform: none; }
.studio-shell {
  min-height: 100vh;
  display: grid;
  grid-template-columns: 218px minmax(0, 1fr);
}
.studio-sidebar {
  min-width: 0;
  height: 100vh;
  position: sticky;
  top: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 28px;
  background: var(--sidebar);
  border-right: 1px solid var(--border);
  padding: 30px 14px 18px;
}
.studio-brand {
  min-height: 43px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  margin-inline: 8px;
  text-decoration: none;
}
.studio-logo img { display: block; width: 120px; height: auto; }
.studio-name {
  color: var(--muted);
  font-size: .69rem;
  font-weight: 750;
  letter-spacing: .07em;
  text-transform: uppercase;
}
.studio-nav { display: grid; gap: 5px; }
.studio-nav a, .studio-about {
  display: flex;
  align-items: center;
  gap: 11px;
  min-height: 40px;
  padding: 8px 11px;
  border-radius: 8px;
  text-decoration: none;
  color: var(--muted);
  font-size: .875rem;
  font-weight: 650;
}
.studio-nav a:hover, .studio-about:hover { background: var(--accent-soft); color: var(--accent); }
.studio-shell:not(:has(:target)) .studio-nav a[href="#frame-heading"],
.studio-shell:has(#frame-heading:target) .studio-nav a[href="#frame-heading"],
.studio-shell:has(#pages-heading:target) .studio-nav a[href="#pages-heading"],
.studio-shell:has(#location-heading:target) .studio-nav a[href="#location-heading"],
.studio-shell:has(#market-heading:target) .studio-nav a[href="#market-heading"] {
  background: var(--accent-soft);
  color: var(--accent);
}
.studio-about { margin-top: auto; border-top: 1px solid var(--border); border-radius: 0; }
.nav-icon {
  width: 15px;
  height: 15px;
  flex: 0 0 15px;
  position: relative;
  border: 1.5px solid currentColor;
  border-radius: 4px;
}
.nav-icon[data-shape="devices"] { height: 11px; box-shadow: 0 3px 0 -1px currentColor; }
.nav-icon[data-shape="pages"] { height: 12px; box-shadow: 0 3px 0 -1px currentColor; }
.nav-icon[data-shape="frame"] { height: 12px; }
.nav-icon[data-shape="frame"]::after, .nav-icon[data-shape="pages"]::after {
  content: "";
  display: block;
  height: 4px;
  border-bottom: 1px solid currentColor;
}
.nav-icon[data-shape="location"] {
  border-radius: 50% 50% 50% 2px;
  transform: scale(.9) rotate(-45deg);
}
.nav-icon[data-shape="location"]::after {
  content: "";
  position: absolute;
  inset: 4px;
  border: 1px solid currentColor;
  border-radius: 50%;
}
.nav-icon[data-shape="market"] {
  border-width: 0 0 1.5px 1.5px;
  border-radius: 0 0 0 2px;
  background: linear-gradient(currentColor, currentColor) 2px 100% / 2px 35% no-repeat,
    linear-gradient(currentColor, currentColor) 6px 100% / 2px 57% no-repeat,
    linear-gradient(currentColor, currentColor) 10px 100% / 2px 83% no-repeat;
}
.studio-main {
  width: 100%;
  max-width: 1440px;
  margin-inline: auto;
  padding: clamp(24px, 3.3vw, 48px);
  min-width: 0;
  overflow-wrap: anywhere;
}
.page-header { margin-block-end: 24px; }
.breadcrumb {
  color: var(--muted);
  font-size: .875rem;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: .6rem;
  margin-block-end: .7rem;
}
.breadcrumb a { color: inherit; }
.breadcrumb span[aria-hidden] { color: var(--control); }
h1 { font-size: clamp(1.625rem, 3vw, 2.5rem); line-height: 1.16; letter-spacing: -.033em; }
h2 { font-size: 1.125rem; line-height: 1.35; letter-spacing: -.019em; font-weight: 720; }
h2[id] { scroll-margin-top: 24px; }
.muted, .frame-meta { color: var(--muted); }
.muted { font-size: .875rem; }
.location-meta time { display: block; font-variant-numeric: tabular-nums; }
.device-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(250px, 294px);
  gap: 20px;
  align-items: start;
}
.device-tools { min-width: 0; display: grid; gap: 20px; }
.card {
  min-width: 0;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 14px;
  box-shadow: var(--shadow);
  padding: 20px;
}
.card > h2, .section-header { margin-block-end: 14px; }
.card p + p, .card p + form { margin-block-start: 12px; }
.section-header {
  display: flex;
  align-items: start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
}
.frame-card { padding: 0; }
.frame-card > .section-header { margin: 0; padding: 18px 20px; align-items: center; }
.frame-meta { font-size: .8125rem; margin-block-start: 4px; font-variant-numeric: tabular-nums; }
.frame-stage {
  display: grid;
  place-items: center;
  min-width: 0;
  padding: clamp(12px, 2.6vw, 32px);
  border-block: 1px solid var(--border);
  background: radial-gradient(circle, var(--stage-dot) 1px, transparent 1.2px) 50% 50% / 14px 14px,
    var(--stage);
}
.frame-shell {
  width: min(100%, 800px);
  padding: clamp(5px, .75vw, 10px);
  border-radius: 13px;
  background: var(--bezel);
  box-shadow: 0 12px 24px #1d342626, 0 2px 4px #1a322333;
}
canvas { display: block; width: 100%; height: auto; border-radius: 5px; }
.frame-wait {
  width: min(100%, 800px);
  min-height: 190px;
  padding: 24px;
  display: grid;
  align-content: center;
  justify-items: center;
  text-align: center;
  gap: 10px;
  color: var(--muted);
  background: var(--surface);
  border: 1px dashed var(--control);
  border-radius: 10px;
}
.frame-wait img { display: block; height: auto; }
.frame-caption { padding: 15px 20px 17px; color: var(--muted); }
.frame-caption p + p { margin-block-start: 5px; }
.frame-caption .source + .source { margin-block-start: 8px; }
.frame-visual .frame-stage:last-child { border-bottom: 0; border-radius: 0 0 13px 13px; }
.frame-label { font-size: .8125rem; font-weight: 700; color: var(--accent); }
label { display: block; font-size: .875rem; font-weight: 620; color: var(--text); }
label + select { margin-block-start: 5px; }
input, select, button, .button {
  min-width: 0;
  min-height: 40px;
  border: 1px solid var(--control);
  border-radius: 8px;
  padding: 7px 10px;
  font: inherit;
}
input, select { width: 100%; display: block; background: var(--surface); color: var(--text); }
label > :is(input, select) { margin-block-start: 4px; }
input[type="checkbox"] { display: inline; min-height: auto; width: auto; margin: 0 6px 0 0; accent-color: var(--accent); }
button, .button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  font-size: .875rem;
  font-weight: 700;
  text-decoration: none;
  text-align: center;
  text-wrap: balance;
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-text);
  cursor: pointer;
}
button:hover, .button:hover { background: var(--accent-hover); color: var(--accent-text); }
.button-secondary { background: var(--surface); color: var(--accent); border-color: var(--border); }
.button-secondary:hover { background: var(--accent-soft); color: var(--accent); }
.form-stack { display: grid; gap: 10px; }
.device-tools .card > form + form { margin-block-start: 10px; }
.coordinate-grid, .page-order { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px; }
.page-order { grid-template-columns: minmax(0, 1fr); }
.page-order label { display: grid; grid-template-columns: 3rem minmax(0, 1fr); gap: 7px; align-items: center; }
.page-order select { margin: 0; }
details { border-top: 1px solid var(--border); margin-block-start: 16px; padding-block-start: 12px; }
details > :not(summary) { margin-block-start: 12px; }
summary { font-size: .875rem; font-weight: 650; cursor: pointer; color: var(--accent); }
.notice {
  padding: 11px 14px;
  border-radius: 8px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: .875rem;
}
.notice-warning { background: var(--warning-soft); color: var(--warning); }
.page-header + .notice { margin-block-end: 18px; }
.market-card { margin-block-start: 20px; }
.market-card > .notice { margin-block-end: 12px; }
.market-table { overflow-x: auto; border: 1px solid var(--border); border-radius: 9px; }
.market-table table { width: 100%; border-collapse: collapse; white-space: nowrap; font-size: .875rem; font-variant-numeric: tabular-nums; }
.market-table :is(th, td) {
  padding: 10px 12px;
  text-align: left;
  border-bottom: 1px solid var(--border);
}
.market-table thead { background: var(--sidebar); color: var(--muted); }
.market-table tr:last-child :is(th, td) { border-bottom: none; }
.market-table thead tr:last-child th { border-bottom: 1px solid var(--border); }
.market-stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 190px), 1fr));
  gap: 10px;
  margin-block-end: 16px;
}
.stat { background: var(--sidebar); border: 1px solid var(--border); border-radius: 9px; padding: 12px; }
.stat dt { color: var(--muted); font-size: .8125rem; font-weight: 650; }
.stat dd { font-size: 1.125rem; font-weight: 700; font-variant-numeric: tabular-nums; margin-block-start: 3px; }
.stat dd.stat-note { color: var(--muted); font-size: .8125rem; font-weight: 400; }
.stat small { color: var(--muted); font-size: .75rem; font-weight: 550; }
.market-status { display: inline-block; padding: 2px 7px; border-radius: 5px; font-size: .75rem; }
.market-status[data-status="ready"] { background: var(--accent-soft); color: var(--accent); }
.market-status[data-status="stale"] { background: var(--warning-soft); color: var(--warning); }
.market-notes { display: grid; gap: 7px; margin-block-start: 13px; }
.market-notes p + p { margin: 0; }
.device-list { list-style: none; padding: 0; margin: 0; display: grid; gap: 10px; }
.device-list a {
  display: flex; gap: 12px; align-items: center; justify-content: space-between;
  text-decoration: none; font-weight: 700;
}
.device-list a:hover { border-color: var(--control); }
.info-card { max-width: 40rem; }
.info-card .button { margin-block-start: 14px; }
@media (max-width: 1080px) {
  .studio-shell { grid-template-columns: 184px minmax(0, 1fr); }
  .studio-sidebar { padding-inline: 10px; }
  .device-workspace { grid-template-columns: minmax(0, 1fr); }
  .device-tools { grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; }
}
@media (max-width: 760px) {
  .studio-shell { display: block; }
  .studio-sidebar {
    height: auto;
    position: static;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 8px;
    padding: 10px 14px;
    border-right: 0;
    border-bottom: 1px solid var(--border);
  }
  .studio-brand { margin-inline: 0; min-height: 36px; }
  .studio-nav { grid-row: 2; grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 4px; }
  .studio-nav a, .studio-about { min-height: 36px; font-size: .8125rem; padding: 6px 8px; }
  .studio-nav .nav-icon { display: none; }
  .studio-about { grid-column: 2; grid-row: 1; margin: 0; border: 0; padding-inline: 0; }
  .studio-main { padding: 22px 14px; }
}
@media (max-width: 540px) {
  .device-tools { grid-template-columns: minmax(0, 1fr); }
  .card { padding: 16px; }
  .frame-card { padding: 0; }
  .frame-card > .section-header, .frame-caption { padding: 14px; }
}
`;
