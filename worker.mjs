// Tippspiel – Cloudflare Worker (öffentlicher Betrieb).
//
// Statische Dateien (public/) liefert Cloudflare direkt aus.
// Alle Anfragen an /api/ landen in genau einem Durable Object „main“.
// Das hält die Daten (Mitspieler, Tipps, Zusatzfragen) und arbeitet sie
// nacheinander ab – genau wie der Node-Server mit seiner data.json.

import { DurableObject } from "cloudflare:workers";
import { createApp } from "./app.mjs";

export class Tippspiel extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const kv = ctx.storage;
    this.app = createApp({
      env,
      platform: "worker",
      store: {
        load: async () => (await kv.get("db")) ?? null,
        save: (d) => kv.put("db", d),
        loadCache: async () => (await kv.get("cache")) ?? null,
        saveCache: (c) => kv.put("cache", c),
      },
    });
  }
  fetch(request) {
    return this.app.fetch(request);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/") || url.pathname === "/healthz") {
      return env.TIPPSPIEL.get(env.TIPPSPIEL.idFromName("main")).fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};
