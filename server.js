// Tippspiel Bundesliga – kleiner Node-Server ohne Abhängigkeiten.
//
// Login: Cloudflare Access (E-Mail + Einmalcode). Die App prüft das signierte
// Cloudflare-Token und lässt nur E-Mail-Adressen hinein, die in der App
// freigeschaltet sind (Verwaltung im Profil unter „Mitspieler“).
//
// Spieldaten: OpenLigaDB (frei, ohne Schlüssel). Eigene Daten: DATA_DIR/data.json.

"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || "/data";
const PUBLIC = path.join(__dirname, "public");
const DATA = path.join(DATA_DIR, "data.json");
const CACHE_FILE = path.join(DATA_DIR, "cache.json");
const TZ = process.env.TZ || "Europe/Berlin";
const APP_NAME = (process.env.APP_NAME || "Tipprunde Wengefeld").trim();
const LEAGUE = (process.env.LEAGUE || "bl1").trim();
const OLDB = (process.env.OPENLIGADB_URL || "https://api.openligadb.de").replace(/\/+$/, "");
const POINTS = {
  exact: Number(process.env.POINTS_EXACT || 3),
  diff: Number(process.env.POINTS_DIFF || 2),
  tendency: Number(process.env.POINTS_TENDENCY || 1),
};
const AUTH_MODE = (process.env.AUTH_MODE || "cloudflare").trim();
const CF_TEAM = (process.env.CF_TEAM_DOMAIN || "").trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
const CF_AUD = (process.env.CF_AUD || "").trim();
const CF_CERTS_URL = (process.env.CF_CERTS_URL || (CF_TEAM ? `https://${CF_TEAM}/cdn-cgi/access/certs` : "")).trim();
const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);

function seasonNow() {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit" }).format(new Date()).split("-");
  const y = Number(p[0]), m = Number(p[1]);
  return m >= 7 ? y : y - 1;
}
const SEASON = Number(process.env.SEASON || seasonNow());

// ---------- Speicher ----------
const readJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return fb; } };
const writeJson = (f, v) => { const t = f + ".tmp"; fs.writeFileSync(t, JSON.stringify(v)); fs.renameSync(t, f); };
const SEED_BONUS = [
  { question: "Wer wird Deutscher Meister?", kind: "team", points: 10 },
  { question: "Wer wird Zweiter?", kind: "team", points: 6 },
  { question: "Wer wird Dritter?", kind: "team", points: 4 },
  { question: "Wer wird Letzter (Platz 18)?", kind: "team", points: 5 },
  { question: "Wer wird Torschützenkönig?", kind: "text", points: 6 },
];
function load() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const d = readJson(DATA, null) || {};
  const db = { players: d.players || {}, tips: d.tips || {}, bonus: d.bonus || null, bonusTips: d.bonusTips || {} };
  if (!db.bonus) db.bonus = SEED_BONUS.map((b) => ({ id: crypto.randomUUID().slice(0, 8), deadline: null, answer: null, ...b }));
  return db;
}
let db = load();
const save = () => writeJson(DATA, db);
save();

// ---------- Hilfen ----------
const str = (v, max) => String(v == null ? "" : v).trim().slice(0, max);
const int = (v, min, max) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : null; };
const isEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 120;
const norm = (s) => String(s || "").toLowerCase().replace(/ß/g, "ss").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const nameFromEmail = (e) => { const n = e.split("@")[0].split(/[._-]/)[0]; return n.charAt(0).toUpperCase() + n.slice(1); };

// ---------- Anmeldung ----------
const b64u = (s) => Buffer.from(String(s).replace(/-/g, "+").replace(/_/g, "/"), "base64");
let certs = { keys: [], t: 0 };
async function cfKeys(force) {
  if (!force && certs.keys.length && Date.now() - certs.t < 3600e3) return certs.keys;
  const r = await fetch(CF_CERTS_URL, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`Cloudflare-Schlüssel nicht abrufbar (${r.status})`);
  const j = await r.json();
  certs = { keys: j.keys || [], t: Date.now() };
  return certs.keys;
}
const tokenCache = new Map();
async function verifyCf(token) {
  const hit = tokenCache.get(token);
  if (hit && hit.exp > Date.now() / 1000) return hit.email;
  const [h, p, s] = token.split(".");
  if (!s) throw new Error("Token unvollständig");
  const header = JSON.parse(b64u(h).toString("utf8"));
  const payload = JSON.parse(b64u(p).toString("utf8"));
  if (header.alg !== "RS256") throw new Error("falscher Algorithmus");
  let jwk = (await cfKeys()).find((k) => k.kid === header.kid);
  if (!jwk) jwk = (await cfKeys(true)).find((k) => k.kid === header.kid);
  if (!jwk) throw new Error("unbekannter Schlüssel");
  const ok = crypto.verify("RSA-SHA256", Buffer.from(`${h}.${p}`), crypto.createPublicKey({ key: jwk, format: "jwk" }), b64u(s));
  if (!ok) throw new Error("Signatur ungültig");
  const now = Date.now() / 1000;
  if (!payload.exp || payload.exp < now) throw new Error("Token abgelaufen");
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(CF_AUD)) throw new Error("Token gehört zu einer anderen Anwendung");
  if (CF_TEAM && payload.iss !== `https://${CF_TEAM}`) throw new Error("falscher Aussteller");
  const email = String(payload.email || "").toLowerCase();
  if (!email) throw new Error("keine E-Mail im Token");
  if (tokenCache.size > 500) tokenCache.clear();
  tokenCache.set(token, { email, exp: payload.exp });
  return email;
}
const cookies = (req) => Object.fromEntries(String(req.headers.cookie || "").split(";").map((c) => c.trim().split("=")).filter((x) => x[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join("="))]));

async function emailOf(req) {
  if (AUTH_MODE === "dev") return (cookies(req).dev_email || ADMIN_EMAILS[0] || "test@example.com").toLowerCase();
  if (CF_TEAM && CF_AUD) {
    const token = req.headers["cf-access-jwt-assertion"] || cookies(req).CF_Authorization;
    if (!token) return null;
    return verifyCf(String(token));
  }
  // Ohne CF_TEAM_DOMAIN/CF_AUD: Kopfzeile von Cloudflare vertrauen (nur sicher, wenn die App ausschließlich über den Tunnel erreichbar ist)
  const h = req.headers["cf-access-authenticated-user-email"];
  return h ? String(h).toLowerCase() : null;
}
function playerFor(email) {
  if (!email) return null;
  if (!db.players[email] && ADMIN_EMAILS.includes(email)) {
    db.players[email] = { name: nameFromEmail(email), admin: true, joined: new Date().toISOString() };
    save();
  }
  const p = db.players[email];
  return p ? { email, ...p, admin: Boolean(p.admin || ADMIN_EMAILS.includes(email)) } : null;
}

// ---------- OpenLigaDB ----------
let matchCache = readJson(CACHE_FILE, { t: 0, season: SEASON, matches: [] });
if (matchCache.season !== SEASON) matchCache = { t: 0, season: SEASON, matches: [] };
let tableCache = { t: 0, rows: [] };
let loading = null;

async function getJson(url) {
  const r = await fetch(url, { headers: { accept: "application/json", "user-agent": "tippspiel-selfhosted/1.0" }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`OpenLigaDB antwortet ${r.status}`);
  return r.json();
}
const utc = (s) => (s ? (/[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? s : s + "Z") : null);
const team = (t) => ({ id: t.teamId, name: t.teamName, short: t.shortName || t.teamName, icon: t.teamIconUrl || "" });
function resultOf(m) {
  const res = (m.matchResults || []).slice().sort((a, b) => (b.resultOrderID || 0) - (a.resultOrderID || 0));
  const fin = res.find((r) => r.resultTypeID === 2) || (m.matchIsFinished ? res[0] : null);
  if (m.matchIsFinished && fin) return { h: fin.pointsTeam1, a: fin.pointsTeam2 };
  const goals = m.goals || [];
  if (goals.length) { const g = goals[goals.length - 1]; return { h: g.scoreTeam1, a: g.scoreTeam2 }; }
  if (res[0]) return { h: res[0].pointsTeam1, a: res[0].pointsTeam2 };
  return null;
}
function normalize(m) {
  return {
    id: String(m.matchID),
    md: m.group ? m.group.groupOrderID : 0,
    kickoff: new Date(utc(m.matchDateTimeUTC) || m.matchDateTime).toISOString(),
    home: team(m.team1),
    away: team(m.team2),
    finished: Boolean(m.matchIsFinished),
    result: resultOf(m),
  };
}
const hot = (ms) => ms.some((m) => !m.finished && Math.abs(Date.parse(m.kickoff) - Date.now()) < 3 * 3600e3);
async function matches(force) {
  const age = Date.now() - matchCache.t;
  const ttl = hot(matchCache.matches) ? 60e3 : 15 * 60e3;
  if (!force && matchCache.matches.length && age < ttl) return matchCache.matches;
  if (!loading) {
    loading = getJson(`${OLDB}/getmatchdata/${LEAGUE}/${SEASON}`)
      .then((list) => {
        matchCache = { t: Date.now(), season: SEASON, matches: (list || []).map(normalize).sort((a, b) => a.kickoff.localeCompare(b.kickoff)) };
        try { writeJson(CACHE_FILE, matchCache); } catch {}
        recompute();
      })
      .catch((e) => { console.error("OpenLigaDB:", e.message); if (!matchCache.matches.length) throw e; })
      .finally(() => { loading = null; });
  }
  if (!matchCache.matches.length) await loading; // beim allerersten Start warten
  return matchCache.matches;
}
async function table() {
  if (tableCache.rows.length && Date.now() - tableCache.t < (hot(matchCache.matches) ? 120e3 : 15 * 60e3)) return tableCache.rows;
  try {
    const rows = await getJson(`${OLDB}/getbltable/${LEAGUE}/${SEASON}`);
    tableCache = { t: Date.now(), rows: (rows || []).map((r, i) => ({
      pos: i + 1, id: r.teamInfoId, name: r.teamName, short: r.shortName || r.teamName, icon: r.teamIconUrl || "",
      played: r.matches, won: r.won, draw: r.draw, lost: r.lost, goals: r.goals, against: r.opponentGoals, diff: r.goalDiff, points: r.points,
    })) };
  } catch (e) { if (!tableCache.rows.length) throw e; }
  return tableCache.rows;
}
const started = (m) => Date.parse(m.kickoff) <= Date.now();
const isLive = (m) => started(m) && !m.finished && Date.now() - Date.parse(m.kickoff) < 150 * 60e3;
function currentMd(ms) {
  const open = ms.filter((m) => !m.finished);
  if (!open.length) return ms.length ? Math.max(...ms.map((m) => m.md)) : 1;
  const soon = open.filter((m) => Date.parse(m.kickoff) >= Date.now() - 3 * 3600e3);
  const pick = (soon.length ? soon : open)[0];
  // Ein Spieltag gilt bis zum letzten Spiel: läuft gerade noch einer, den nehmen
  return pick.md;
}
function teams(ms) {
  const map = new Map();
  for (const m of ms) for (const t of [m.home, m.away]) if (t.id) map.set(String(t.id), t.name);
  return [...map.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, "de"));
}

// ---------- Punkte ----------
function score(tip, r) {
  if (!tip || !r) return null;
  const [th, ta] = tip;
  if (th === r.h && ta === r.a) return { pts: POINTS.exact, kind: "exact" };
  if (th - ta === r.h - r.a) return { pts: POINTS.diff, kind: "diff" };
  if (Math.sign(th - ta) === Math.sign(r.h - r.a)) return { pts: POINTS.tendency, kind: "tendency" };
  return { pts: 0, kind: "none" };
}
function bonusCorrect(q, value) {
  if (q.answer == null || q.answer === "" || value == null) return false;
  const answers = String(q.answer).split("|").map((a) => (q.kind === "text" ? norm(a) : String(a).trim()));
  return answers.includes(q.kind === "text" ? norm(value) : String(value).trim());
}
let standings = null;
function recompute() { standings = null; }
function computeStandings() {
  if (standings) return standings;
  const ms = matchCache.matches;
  const rows = new Map();
  for (const [email, p] of Object.entries(db.players)) {
    rows.set(email, { email, name: p.name, points: 0, exact: 0, diff: 0, tendency: 0, tipped: 0, bonus: 0, byMd: {} });
  }
  for (const m of ms) {
    if (!m.finished || !m.result) continue;
    const tips = db.tips[m.id] || {};
    for (const [email, tip] of Object.entries(tips)) {
      const row = rows.get(email); if (!row) continue;
      const s = score(tip, m.result); if (!s) continue;
      row.points += s.pts; row.tipped++;
      if (s.kind !== "none") row[s.kind]++;
      row.byMd[m.md] = (row.byMd[m.md] || 0) + s.pts;
    }
  }
  for (const q of db.bonus) {
    if (q.answer == null || q.answer === "") continue;
    for (const [email, v] of Object.entries(db.bonusTips[q.id] || {})) {
      const row = rows.get(email);
      if (row && bonusCorrect(q, v)) { row.bonus += q.points; row.points += q.points; }
    }
  }
  const list = [...rows.values()].sort((a, b) => b.points - a.points || b.exact - a.exact || b.diff - a.diff || a.name.localeCompare(b.name, "de"));
  list.forEach((r, i) => { r.rank = i > 0 && list[i - 1].points === r.points && list[i - 1].exact === r.exact && list[i - 1].diff === r.diff ? list[i - 1].rank : i + 1; });
  const finishedMds = [...new Set(ms.filter((m) => m.finished).map((m) => m.md))];
  standings = { list, lastMd: finishedMds.length ? Math.max(...finishedMds) : null };
  return standings;
}

// ---------- HTTP ----------
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };
function send(res, code, body, type = "application/json; charset=utf-8", headers = {}) {
  res.writeHead(code, { "content-type": type, "cache-control": "no-store", ...headers });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", (c) => { size += c.length; if (size > 100000) { reject(new Error("zu groß")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}); } catch { reject(new Error("ungültiges JSON")); } });
    req.on("error", reject);
  });
}
function serveStatic(res, file) {
  const full = path.join(PUBLIC, file);
  if (!full.startsWith(PUBLIC + path.sep)) return send(res, 404, { error: "nicht gefunden" });
  fs.readFile(full, (err, buf) => {
    if (err) return send(res, 404, { error: "nicht gefunden" });
    res.writeHead(200, { "content-type": MIME[path.extname(full)] || "application/octet-stream", "cache-control": file.endsWith(".html") ? "no-cache" : "max-age=86400" });
    res.end(buf);
  });
}

function matchView(m, me) {
  const locked = started(m);
  const myTip = (db.tips[m.id] || {})[me.email] || null;
  const s = m.result && locked ? score(myTip, m.result) : null;
  const out = {
    id: m.id, md: m.md, kickoff: m.kickoff, home: m.home, away: m.away,
    finished: m.finished, live: isLive(m), locked, result: locked ? m.result : null,
    myTip, myPoints: s ? s.pts : null, myKind: s ? s.kind : null,
  };
  if (locked) {
    out.tips = Object.entries(db.tips[m.id] || {})
      .filter(([email]) => db.players[email])
      .map(([email, tip]) => { const sc = m.result ? score(tip, m.result) : null; return { name: db.players[email].name, me: email === me.email, tip, points: sc ? sc.pts : null }; })
      .sort((a, b) => (b.points ?? -1) - (a.points ?? -1) || a.name.localeCompare(b.name, "de"));
  }
  return out;
}

async function api(req, res, url, me) {
  const p = url.pathname, m = req.method;

  if (p === "/api/me" && m === "GET") {
    return send(res, 200, { email: me.email, name: me.name, admin: me.admin, appName: APP_NAME, points: POINTS, season: SEASON, logout: AUTH_MODE === "dev" ? null : "/cdn-cgi/access/logout" });
  }
  if (p === "/api/me" && m === "PUT") {
    const b = await readBody(req);
    const name = str(b.name, 24);
    if (!name) return send(res, 400, { error: "Bitte einen Namen eingeben" });
    db.players[me.email].name = name; save(); recompute();
    return send(res, 200, { ok: true, name });
  }

  if (p === "/api/matchday" && m === "GET") {
    const ms = await matches();
    const cur = currentMd(ms);
    const maxMd = ms.length ? Math.max(...ms.map((x) => x.md)) : 34;
    const md = int(url.searchParams.get("md"), 1, maxMd) || cur;
    const list = ms.filter((x) => x.md === md).map((x) => matchView(x, me));
    const open = list.filter((x) => !x.locked);
    const st = computeStandings();
    const mine = st.list.find((r) => r.email === me.email);
    return send(res, 200, {
      md, currentMd: cur, maxMd,
      nextDeadline: open.length ? open[0].kickoff : null,
      openCount: open.length, untipped: open.filter((x) => !x.myTip).length,
      mdPoints: list.reduce((s, x) => s + (x.myPoints || 0), 0),
      me: mine ? { rank: mine.rank, of: st.list.length, points: mine.points, last: st.lastMd ? mine.byMd[st.lastMd] || 0 : null, lastMd: st.lastMd } : null,
      matches: list,
    });
  }

  if (p === "/api/tips" && m === "PUT") {
    const b = await readBody(req);
    const ms = await matches();
    const match = ms.find((x) => x.id === String(b.matchId));
    if (!match) return send(res, 404, { error: "Spiel nicht gefunden" });
    if (started(match)) return send(res, 409, { error: "Das Spiel hat schon begonnen – Tipp gesperrt" });
    if (b.h === null && b.a === null) { if (db.tips[match.id]) delete db.tips[match.id][me.email]; save(); return send(res, 200, { ok: true, tip: null }); }
    const h = int(b.h, 0, 20), a = int(b.a, 0, 20);
    if (h === null || a === null) return send(res, 400, { error: "Ungültiger Tipp" });
    (db.tips[match.id] ||= {})[me.email] = [h, a];
    save();
    return send(res, 200, { ok: true, tip: [h, a] });
  }

  if (p === "/api/ranking" && m === "GET") {
    const ms = await matches();
    const st = computeStandings();
    const md = int(url.searchParams.get("md"), 1, 60) || st.lastMd || currentMd(ms);
    const live = new Map();
    for (const x of ms.filter((y) => y.md === md && started(y) && y.result)) {
      for (const [email, tip] of Object.entries(db.tips[x.id] || {})) { const s = score(tip, x.result); if (s) live.set(email, (live.get(email) || 0) + s.pts); }
    }
    const mdList = st.list.map((r) => ({ name: r.name, me: r.email === me.email, points: live.get(r.email) || 0 }))
      .sort((a, b) => b.points - a.points || a.name.localeCompare(b.name, "de"));
    mdList.forEach((r, i) => { r.rank = i > 0 && mdList[i - 1].points === r.points ? mdList[i - 1].rank : i + 1; });
    return send(res, 200, {
      md, lastMd: st.lastMd,
      overall: st.list.map((r) => ({ rank: r.rank, name: r.name, me: r.email === me.email, points: r.points, exact: r.exact, diff: r.diff, tendency: r.tendency, bonus: r.bonus, lastMd: st.lastMd ? r.byMd[st.lastMd] || 0 : 0 })),
      matchday: mdList,
    });
  }

  if (p === "/api/table" && m === "GET") return send(res, 200, { season: SEASON, rows: await table() });

  if (p === "/api/bonus" && m === "GET") {
    const ms = await matches();
    const now = Date.now();
    const tm = teams(ms);
    const teamName = (id) => (tm.find((t) => t.id === String(id)) || {}).name || id;
    return send(res, 200, {
      teams: tm,
      questions: db.bonus.map((q) => {
        const locked = Boolean(q.deadline && Date.parse(q.deadline) <= now) || (q.answer != null && q.answer !== "");
        const mine = (db.bonusTips[q.id] || {})[me.email] ?? null;
        const label = (v) => (q.kind === "team" ? teamName(v) : v);
        return {
          id: q.id, question: q.question, kind: q.kind, points: q.points, deadline: q.deadline, locked,
          answer: q.answer != null && q.answer !== "" ? String(q.answer).split("|").map(label).join(" / ") : null,
          answerRaw: me.admin ? q.answer : undefined,
          mine, mineLabel: mine != null ? label(mine) : null, correct: mine != null ? bonusCorrect(q, mine) : null,
          all: locked ? Object.entries(db.bonusTips[q.id] || {}).filter(([e]) => db.players[e])
            .map(([e, v]) => ({ name: db.players[e].name, me: e === me.email, value: label(v), correct: bonusCorrect(q, v) }))
            .sort((a, b) => a.name.localeCompare(b.name, "de")) : null,
        };
      }),
    });
  }
  let mm;
  if ((mm = p.match(/^\/api\/bonus\/([a-z0-9-]+)$/)) && m === "PUT") {
    const q = db.bonus.find((x) => x.id === mm[1]);
    if (!q) return send(res, 404, { error: "Frage nicht gefunden" });
    if ((q.deadline && Date.parse(q.deadline) <= Date.now()) || (q.answer != null && q.answer !== "")) return send(res, 409, { error: "Die Frage ist bereits geschlossen" });
    const b = await readBody(req);
    const v = str(b.value, 60);
    if (q.kind === "team" && v && !teams(await matches()).some((t) => t.id === v)) return send(res, 400, { error: "Unbekannte Mannschaft" });
    db.bonusTips[q.id] ||= {};
    if (v) db.bonusTips[q.id][me.email] = v; else delete db.bonusTips[q.id][me.email];
    save();
    return send(res, 200, { ok: true });
  }

  // ---------- Verwaltung ----------
  if (p.startsWith("/api/admin/")) {
    if (!me.admin) return send(res, 403, { error: "Nur für Admins" });

    if (p === "/api/admin/players" && m === "GET") {
      const st = computeStandings();
      return send(res, 200, Object.entries(db.players).map(([email, pl]) => ({
        email, name: pl.name, admin: Boolean(pl.admin || ADMIN_EMAILS.includes(email)), fixedAdmin: ADMIN_EMAILS.includes(email),
        points: (st.list.find((r) => r.email === email) || {}).points || 0,
      })).sort((a, b) => a.name.localeCompare(b.name, "de")));
    }
    if (p === "/api/admin/players" && m === "POST") {
      const b = await readBody(req);
      const emails = String(b.email || "").split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean);
      if (!emails.length || !emails.every(isEmail)) return send(res, 400, { error: "Bitte gültige E-Mail-Adresse(n) eingeben" });
      for (const email of emails) {
        if (!db.players[email]) db.players[email] = { name: (emails.length === 1 && str(b.name, 24)) || nameFromEmail(email), admin: false, joined: new Date().toISOString() };
      }
      save(); recompute();
      return send(res, 200, { ok: true, added: emails.length });
    }
    if ((mm = p.match(/^\/api\/admin\/players\/(.+)$/))) {
      const email = decodeURIComponent(mm[1]).toLowerCase();
      const pl = db.players[email];
      if (!pl) return send(res, 404, { error: "Mitspieler nicht gefunden" });
      if (m === "PUT") {
        const b = await readBody(req);
        if (b.name !== undefined) pl.name = str(b.name, 24) || pl.name;
        if (b.admin !== undefined) pl.admin = Boolean(b.admin);
        save(); recompute();
        return send(res, 200, { ok: true });
      }
      if (m === "DELETE") {
        if (email === me.email) return send(res, 400, { error: "Du kannst dich nicht selbst entfernen" });
        delete db.players[email];
        for (const t of Object.values(db.tips)) delete t[email];
        for (const t of Object.values(db.bonusTips)) delete t[email];
        save(); recompute();
        return send(res, 200, { ok: true });
      }
    }

    const cleanQ = (b, q = {}) => {
      if (b.question !== undefined) q.question = str(b.question, 120);
      if (b.kind !== undefined) q.kind = b.kind === "text" ? "text" : "team";
      if (b.points !== undefined) q.points = int(Number(b.points), 0, 50) ?? q.points ?? 5;
      if (b.deadline !== undefined) q.deadline = b.deadline && !Number.isNaN(Date.parse(b.deadline)) ? new Date(b.deadline).toISOString() : null;
      if (b.answer !== undefined) q.answer = str(b.answer, 200) || null;
      return q;
    };
    if (p === "/api/admin/bonus" && m === "POST") {
      const q = cleanQ(await readBody(req), { id: crypto.randomUUID().slice(0, 8), kind: "team", points: 5, deadline: null, answer: null });
      if (!q.question) return send(res, 400, { error: "Bitte eine Frage eingeben" });
      db.bonus.push(q); save(); recompute();
      return send(res, 200, q);
    }
    if ((mm = p.match(/^\/api\/admin\/bonus\/([a-z0-9-]+)$/))) {
      const q = db.bonus.find((x) => x.id === mm[1]);
      if (!q) return send(res, 404, { error: "Frage nicht gefunden" });
      if (m === "PUT") { cleanQ(await readBody(req), q); save(); recompute(); return send(res, 200, q); }
      if (m === "DELETE") { db.bonus = db.bonus.filter((x) => x !== q); delete db.bonusTips[q.id]; save(); recompute(); return send(res, 200, { ok: true }); }
    }
    if (p === "/api/admin/refresh" && m === "POST") {
      await matches(true); tableCache.t = 0;
      return send(res, 200, { ok: true, matches: matchCache.matches.length });
    }
  }

  return send(res, 404, { error: "nicht gefunden" });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  try {
    if (url.pathname === "/healthz") return send(res, 200, "ok", "text/plain");
    if (AUTH_MODE === "dev" && url.searchParams.get("as")) {
      return send(res, 302, "", "text/plain", { location: "/", "set-cookie": `dev_email=${encodeURIComponent(url.searchParams.get("as"))}; Path=/; SameSite=Lax` });
    }
    if (!url.pathname.startsWith("/api/")) {
      if (req.method !== "GET") return send(res, 405, { error: "nicht erlaubt" });
      if (url.pathname === "/" || url.pathname === "/index.html") return serveStatic(res, "index.html");
      return serveStatic(res, url.pathname.replace(/^\/+/, ""));
    }
    let email;
    try { email = await emailOf(req); } catch (e) { return send(res, 401, { error: `Anmeldung ungültig: ${e.message}`, reason: "auth" }); }
    if (!email) return send(res, 401, { error: "Nicht angemeldet", reason: "auth" });
    const me = playerFor(email);
    if (!me) return send(res, 403, { error: "Noch nicht freigeschaltet", reason: "notallowed", email, appName: APP_NAME, logout: AUTH_MODE === "dev" ? null : "/cdn-cgi/access/logout" });
    return await api(req, res, url, me);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 502, { error: e.message });
  }
});

server.listen(PORT, () => {
  console.log(`Tippspiel läuft auf Port ${PORT} · Saison ${SEASON}/${String(SEASON + 1).slice(2)} · Anmeldung: ${AUTH_MODE === "dev" ? "TESTMODUS" : CF_TEAM && CF_AUD ? `Cloudflare Access (${CF_TEAM})` : "Cloudflare-Kopfzeile (CF_TEAM_DOMAIN/CF_AUD fehlen)"}`);
  if (!ADMIN_EMAILS.length) console.log("Hinweis: ADMIN_EMAILS ist leer – niemand kann Mitspieler freischalten.");
  matches().catch((e) => console.error("Erster Abruf fehlgeschlagen:", e.message));
});
