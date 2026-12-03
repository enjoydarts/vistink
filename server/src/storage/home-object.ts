import { DurableObject } from "cloudflare:workers";
import type { LocationUpdate } from "../location.ts";
import {
  emptyHome,
  finishSources,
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
    const home: Home = JSON.parse(row.json);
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

  frameRefreshGeneration(id: string) {
    return this.ctx.storage.kv.get<string>("frame-generation:" + id) ?? null;
  }

  requestFrameRefresh(id: string) {
    this.ctx.storage.kv.put("frame-generation:" + id, crypto.randomUUID());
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
