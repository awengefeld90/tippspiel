# Tippspiel Bundesliga

Bundesliga-Tipprunde fürs Handy: Spiele tippen (bis zum Anpfiff), Live-Ergebnisse, Rangliste (gesamt und pro Spieltag),
Bundesliga-Tabelle und Zusatzfragen (Meister, Vizemeister, Torschützenkönig …).

- Punkte: exaktes Ergebnis **3**, richtige Tordifferenz **2**, richtige Tendenz **1** (per `POINTS_*` änderbar)
- Nach dem Anpfiff sieht jeder die Tipps der anderen
- Spieldaten: [OpenLigaDB](https://www.openligadb.de) (frei, ohne Schlüssel)
- Login: E-Mail-Adresse + Einmalcode per Mail über **Cloudflare Access**
- Wer mitspielen darf, legst du **in der App** fest: *Profil → Mitspieler → Freischalten*

## So kommt eine Änderung online

| Schritt | Was passiert | Wo |
|---|---|---|
| 1. Änderung auf einem Test-Branch | GitHub Actions baut das Image `ghcr.io/awengefeld90/tippspiel:test` (zusätzlich mit der Commit-Nummer als Tag) | GitHub → ghcr |
| 2. Testen | In Dockge **Aktualisieren → Deployen**. Im Profil unten steht „Test · Version abc1234“ | zu Hause / Tailnet |
| 3. „Klappt, bitte mergen“ | Merge nach `main`: Image `:latest` wird als Sicherung gebaut, und die App geht als **Cloudflare Worker** online | Cloudflare |

Auf `main` landet nichts ohne Freigabe. Alle Images bleiben in ghcr, also kann man jederzeit eine ältere Version starten
(in Dockge `IMAGE_TAG=<Commit-Nummer>`).

Derselbe Code läuft an beiden Orten: `app.mjs` ist die App, `server.mjs` startet sie im Docker-Image (Daten in `data/data.json`),
`worker.mjs` startet sie bei Cloudflare (Daten in einem *Durable Object*, das ist ein kleiner Speicher bei Cloudflare, im Free-Plan enthalten).

## Wie die Anmeldung funktioniert

1. Jemand öffnet `https://tipp.wengefeld.de`.
2. Cloudflare fragt nach der E-Mail-Adresse und schickt einen Code (Cloudflare verschickt die Mails, du brauchst keinen Mailserver).
3. Nach dem Code leitet Cloudflare in die App weiter. Die App prüft die Anmeldung und lässt nur freigeschaltete Adressen hinein.
   Alle anderen sehen „Noch nicht freigeschaltet“.

Die Adressen aus `ADMIN_EMAILS` sind immer freigeschaltet und Admin. Weitere Admins kannst du in der App ernennen.

## Cloudflare einrichten (einmalig)

### 1. Konto und Domain
1. Kostenloses Konto bei cloudflare.com.
2. **Domain hinzufügen** → `wengefeld.de` → Plan **Free**. Cloudflare liest die bestehenden DNS-Einträge ein.
   **Prüfen, dass die iCloud-Mail-Einträge dabei sind:** MX `mx01.mail.icloud.com` und `mx02.mail.icloud.com`, TXT `apple-domain=…`,
   TXT `v=spf1 include:icloud.com ~all`, CNAME `sig1._domainkey` → `sig1.dkim.wengefeld.de.at.icloudmailadmin.com`.
   Fehlt etwas: in iCloud unter *Eigene E-Mail-Domain* nachsehen und eintragen.
3. Bei checkdomain die Nameserver auf die zwei von Cloudflare genannten umstellen. Das dauert meist unter einer Stunde.

### 2. Schlüssel für GitHub
1. **Account ID**: Im Cloudflare-Dashboard links **Workers & Pages** öffnen. Rechts steht *Account ID* → kopieren.
2. **API-Token**: Oben rechts auf das Personen-Symbol → **Profile → API Tokens → Create Token** →
   Vorlage **Edit Cloudflare Workers** → *Use template*. Bei *Account Resources* dein Konto wählen, bei *Zone Resources*
   „All zones“ (oder nur `wengefeld.de`) → **Continue to summary → Create Token** → Token kopieren (wird nur einmal angezeigt).
3. Auf GitHub im Repo **Settings → Secrets and variables → Actions**:
   - Reiter **Secrets** → *New repository secret*: `CLOUDFLARE_API_TOKEN` (das Token) und `CLOUDFLARE_ACCOUNT_ID` (die Account ID).
   - Reiter **Variables** → *New repository variable*: `ADMIN_EMAILS` (deine Adresse) und `DOMAIN` = `tipp.wengefeld.de`.

### 3. Erster Deploy
GitHub → **Actions → Bauen und veröffentlichen → Run workflow** (Branch `main`). Nach etwa zwei Minuten ist der Worker
unter `tipp.wengefeld.de` erreichbar. Ohne Login zeigt die App noch „Nicht angemeldet“. Das ist richtig so.

### 4. Zero Trust und Zugangsschutz
1. Im Dashboard **Zero Trust** öffnen und einen Teamnamen wählen (z. B. `wengefeld`). Daraus ergibt sich
   `wengefeld.cloudflareaccess.com`. Der Free-Plan reicht bis 50 Personen. Unter **Settings → Authentication** muss „One-time PIN“ aktiv sein.
2. **Access → Applications → Add an application → Self-hosted**. Name `Tippspiel`, Domain `tipp.wengefeld.de`,
   Session Duration **1 month**. Policy: Name `Mitspieler`, Action **Allow**, Include **Everyone**.
3. Im Reiter **Overview** den **Application Audience (AUD) Tag** kopieren.
4. Auf GitHub zwei weitere Variablen anlegen: `CF_TEAM_DOMAIN` = `wengefeld.cloudflareaccess.com` und `CF_AUD` = der AUD-Tag.
5. Noch einmal **Run workflow**. Jetzt `https://tipp.wengefeld.de` öffnen, mit deiner Adresse anmelden und unter
   *Profil → Mitspieler* die anderen freischalten. Auf dem iPhone: Teilen → *Zum Home-Bildschirm*.

Danach geht jeder Merge nach `main` automatisch online.

## Testbetrieb im Tailscale-Netz

Vorlage: [`deploy/tailscale/compose.yaml`](deploy/tailscale/compose.yaml) und [`deploy/tailscale/.env.example`](deploy/tailscale/.env.example).
Ein Tailscale-Container meldet sich als eigenes Gerät `tippspiel` im Tailnet an und leitet HTTPS an die App weiter.
Die App ist dann unter `https://tippspiel.<dein-tailnet>.ts.net` erreichbar (im Heimnetz weiter über Port 8094).
Die Vorlage nimmt das Image `:test`, also immer den neuesten Test-Stand.

1. Tailscale-Adminkonsole → **DNS**: *MagicDNS* und *HTTPS Certificates* aktivieren.
2. **Settings → Keys → Generate auth key…** (nicht wiederverwendbar, nicht „Ephemeral“) → Key in Dockge in die `.env` bei `TS_AUTHKEY`.
3. Stack deployen. In **Machines** beim Gerät `tippspiel` → *Disable key expiry*.

Läuft mit `AUTH_MODE=dev`, also ohne Login (Wechsel in andere Mitspieler mit `?as=adresse`). Das ist nur in Ordnung, weil das
Tailnet privat ist. Im Cloudflare Worker ist dieser Testmodus fest abgeschaltet.

## Einstellungen

Im Docker-Image als Umgebungsvariablen, beim Worker als GitHub-Variablen (*Settings → Secrets and variables → Actions → Variables*).

| Variable | Bedeutung | Standard |
|---|---|---|
| `ADMIN_EMAILS` | Admin-Adressen, mit Komma getrennt | – |
| `CF_TEAM_DOMAIN` | z. B. `wengefeld.cloudflareaccess.com` | – |
| `CF_AUD` | Application Audience Tag der Access-Anwendung | – |
| `DOMAIN` | nur Worker: eigene Adresse, z. B. `tipp.wengefeld.de` (sonst `tippspiel.<konto>.workers.dev`) | – |
| `APP_NAME` | Name oben in der App | `Tipprunde Wengefeld` |
| `SEASON` | nur Docker: Saison (Startjahr) | automatisch |
| `POINTS_EXACT` / `POINTS_DIFF` / `POINTS_TENDENCY` | nur Docker: Punkte | `3` / `2` / `1` |
| `AUTH_MODE` | nur Docker: `dev` = Testbetrieb ohne Login – **nie öffentlich** | `cloudflare` |

Im Docker-Image ohne `CF_TEAM_DOMAIN`/`CF_AUD` vertraut die App der Kopfzeile von Cloudflare (nur sicher ohne offenen Port).
Der Worker lässt ohne diese beiden Werte niemanden hinein.

## Daten und Sicherung

- **Docker:** `data/data.json` im Stack-Ordner (Mitspieler, Tipps, Zusatzfragen), `data/cache.json` (Spieldaten).
- **Cloudflare:** im Durable Object des Workers.
- **Sicherung:** Admins können unter *Profil → Sicherung* alle Daten als Datei herunterladen und wieder einspielen,
  z. B. um Tipps aus dem Test zu Cloudflare mitzunehmen.

## Aufbau

- `app.mjs` – die App: API, Login-Prüfung, OpenLigaDB, Punkte (ohne Abhängigkeiten, nur Web-Standards)
- `server.mjs` – startet die App mit Node im Docker-Image
- `worker.mjs` + `wrangler.toml` – startet die App als Cloudflare Worker
- `public/index.html` – die Oberfläche
- `.github/workflows/bauen-und-veroeffentlichen.yml` – Image bauen, Worker deployen
