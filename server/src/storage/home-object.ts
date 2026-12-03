import { DurableObject } from "cloudflare:workers";
import type { LocationUpdate } from "../location.ts";
import { defaultPageConfig, type PageConfig, type PageId } from "../pages.ts";
import {
  emptyHome,
  finishSources,
  locationLabel,
  renewLocation,
  reserveSources,
  type Home,
  type SourceUpdates,
} from "./home.ts";

export class HomeObject extends DurableObject<VistinkWorkerEnv> {
  constructor(ctx: DurableObjectState, env: VistinkWorkerEnv) {
    super(ctx, env);
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS snapshot (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL)",
    );
  }

  private load(): Home {
    const row = this.ctx.storage.sql
      .exec<{ json: string }>("SELECT json FROM snapshot WHERE id = 1")
      .toArray()[0];
    if (!row) return emptyHome();
    const home: Home & { sources: { fx?: unknown } } = JSON.parse(row.json);
    delete home.sources.fx;
    home.sources.geocode ??= emptyHome().sources.geocode;
    return home;
  }

  private save(home: Home) {
    this.ctx.storage.sql.exec(
      "INSERT INTO snapshot (id, json) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json",
      JSON.stringify(home),
    );
  }

  locationObservedAt(): number | null {
    return this.load().location?.observedAt ?? null;
  }

  displayLocation(now: number, geocode: boolean) {
    return locationLabel(this.load(), now, geocode);
  }

  updateLocation(update: LocationUpdate) {
    const home = this.load();
    const result = renewLocation(home, update);
    if (result === "updated") this.save(home);
    return result;
  }

  setManualLocation(update: LocationUpdate) {
    const home = this.load();
    renewLocation(home, {
      ...update,
      observedAt: Math.max(
        update.observedAt,
        (home.location?.observedAt ?? 0) + 1,
      ),
    });
    this.save(home);
  }

  frameRefreshGeneration(id: string, page: PageId = "home") {
    return this.ctx.storage.kv.get<string>(generationKey(id, page)) ?? null;
  }

  requestFrameRefresh(id: string, page: PageId = "home") {
    this.ctx.storage.kv.put(generationKey(id, page), crypto.randomUUID());
  }

  pageConfig(id: string): PageConfig {
    return (
      this.ctx.storage.kv.get<PageConfig>("pages:" + id) ?? defaultPageConfig
    );
  }

  updatePageConfig(id: string, config: PageConfig) {
    const previous = this.pageConfig(id);
    if (
      previous.homeOnSchedule === config.homeOnSchedule &&
      previous.order.every((page, position) => page === config.order[position])
    )
      return;
    this.ctx.storage.kv.put("pages:" + id, {
      ...config,
      command: previous.command,
    });
  }

  selectPage(id: string, page: PageId) {
    const previous = this.pageConfig(id);
    this.ctx.storage.kv.put("pages:" + id, {
      ...previous,
      command: { page, revision: crypto.randomUUID() },
    });
  }

  reserve(
    now: number,
    enabled: Parameters<typeof reserveSources>[2],
    cycrioIdentity: string | null,
  ) {
    const home = this.load();
    const { dirty, tickets } = reserveSources(
      home,
      now,
      enabled,
      cycrioIdentity,
    );
    if (dirty) this.save(home);
    return { home, tickets };
  }

  finish(now: number, updates: SourceUpdates) {
    const home = this.load();
    if (finishSources(home, now, updates)) this.save(home);
    return home;
  }
}

function generationKey(id: string, page: PageId) {
  return "frame-generation:" + id + (page === "home" ? "" : ":" + page);
}
