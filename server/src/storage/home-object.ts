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
    return row ? JSON.parse(row.json) : emptyHome();
  }

  private save(home: Home) {
    this.ctx.storage.sql.exec(
      "INSERT INTO snapshot (id, json) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json",
      JSON.stringify(home),
    );
  }

  updateLocation(update: LocationUpdate) {
    const home = this.load();
    const result = renewLocation(home, update);
    if (result === "updated") this.save(home);
    return result;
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
