// Tippspiel – Node-Server fürs Docker-Image (Testbetrieb zu Hause).
// Die eigentliche App steckt in app.mjs. Hier nur: HTTP-Server, Dateien
// aus public/ ausliefern und Daten in DATA_DIR/data.json speichern.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.mjs";

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || "/data";
const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), "public");
const DATA = path.join(DATA_DIR, "data.json");
const CACHE_FILE = path.join(DATA_DIR, "cache.json");

// ---------- Speicher: JSON-Dateien ----------
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
const writeJson = (f, v) => { const t = f + ".tmp"; fs.writeFileSync(t, JSON.stringify(v)); fs.renameSync(t, f); };
fs.mkdirSync(DATA_DIR, { recursive: true });
const store = {
  load: () => readJson(DATA),
  save: (d) => writeJson(DATA, d),
  loadCache: () => readJson(CACHE_FILE),
  saveCache: (c) => writeJson(CACHE_FILE, c),
};

// ---------- Statische Dateien ----------
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };
async function assets(req, url) {
  const file = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname).replace(/^\/+/, "");
  const full = path.join(PUBLIC, file);
  const notFound = () => new Response(JSON.stringify({ error: "nicht gefunden" }), { status: 404, headers: { "content-type": "application/json; charset=utf-8" } });
  if (!full.startsWith(PUBLIC + path.sep)) return notFound();
  try {
    const buf = await fs.promises.readFile(full);
    return new Response(buf, { headers: { "content-type": MIME[path.extname(full)] || "application/octet-stream", "cache-control": file.endsWith(".html") ? "no-cache" : "max-age=86400" } });
  } catch { return notFound(); }
}

const app = createApp({ env: process.env, platform: "node", store, assets });

// ---------- Node-HTTP ↔ Web-Request/Response ----------
function readRaw(req, limit = 5e6) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", (c) => { size += c.length; if (size > limit) { reject(new Error("zu groß")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}
const server = http.createServer(async (req, res) => {
  try {
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (v != null) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
    const hasBody = !["GET", "HEAD"].includes(req.method);
    const request = new Request(new URL(req.url, `http://${req.headers.host || "localhost"}`), { method: req.method, headers, body: hasBody ? await readRaw(req) : undefined });
    const response = await app.fetch(request);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(req.method === "HEAD" ? undefined : Buffer.from(await response.arrayBuffer()));
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.writeHead(500, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: e.message }));
  }
});

server.listen(PORT, () => {
  console.log(`Tippspiel läuft auf Port ${PORT} · ${app.describe()}`);
  if (!app.adminCount) console.log("Hinweis: ADMIN_EMAILS ist leer – niemand kann Mitspieler freischalten.");
  app.warm().catch((e) => console.error("Erster Abruf fehlgeschlagen:", e.message));
});
