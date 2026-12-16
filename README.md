# Tippspiel Bundesliga

Bundesliga-Tipprunde fürs Handy: Spiele tippen (bis zum Anpfiff), Live-Ergebnisse, Rangliste (gesamt und pro Spieltag),
Bundesliga-Tabelle und Zusatzfragen (Meister, Vizemeister, Torschützenkönig …).

- Punkte: exaktes Ergebnis **3**, richtige Tordifferenz **2**, richtige Tendenz **1** (per `POINTS_*` änderbar)
- Nach dem Anpfiff sieht jeder die Tipps der anderen
- Spieldaten: [OpenLigaDB](https://www.openligadb.de) (frei, ohne Schlüssel)
- Login: E-Mail-Adresse + Einmalcode per Mail über **Cloudflare Access**
- Wer mitspielen darf, legst du **in der App** fest: *Profil → Mitspieler → Freischalten*

## Wie die Anmeldung funktioniert

1. Jemand öffnet `https://tipp.wengefeld.de`.
2. Cloudflare fragt nach der E-Mail-Adresse und schickt einen Code (Cloudflare verschickt die Mails, du brauchst keinen Mailserver).
3. Nach dem Code leitet Cloudflare in die App weiter. Die App prüft die Anmeldung und lässt nur freigeschaltete Adressen hinein.
   Alle anderen sehen „Noch nicht freigeschaltet“.

Die Adressen aus `ADMIN_EMAILS` sind immer freigeschaltet und Admin. Weitere Admins kannst du in der App ernennen.

## Einrichtung (einmalig)

### 1. Domain zu Cloudflare
1. Kostenloses Konto bei cloudflare.com → **Domain hinzufügen** → `wengefeld.de` → Plan **Free**.
2. Cloudflare liest die bestehenden DNS-Einträge ein. **Prüfen, dass die iCloud-Mail-Einträge dabei sind:**
   MX `mx01.mail.icloud.com` und `mx02.mail.icloud.com`, TXT `apple-domain=…`, TXT `v=spf1 include:icloud.com ~all`,
   CNAME `sig1._domainkey` → `sig1.dkim.wengefeld.de.at.icloudmailadmin.com`. Fehlt etwas: in iCloud unter
   *Eigene E-Mail-Domain* die Werte nachsehen und eintragen.
3. Bei checkdomain die Nameserver auf die zwei von Cloudflare genannten umstellen. Das dauert meist unter einer Stunde.

### 2. Zero Trust
1. Im Cloudflare-Dashboard **Zero Trust** öffnen und einen Teamnamen wählen (z. B. `wengefeld`).
   Daraus ergibt sich `CF_TEAM_DOMAIN`, z. B. `wengefeld.cloudflareaccess.com`. Der Free-Plan reicht bis 50 Personen.
2. **Settings → Authentication**: „One-time PIN“ muss aktiv sein (Standard).

### 3. Tunnel
1. **Networks → Tunnels → Create a tunnel** → Cloudflared → Name `tippspiel`.
2. Den angezeigten **Token** kopieren (die lange Zeichenkette nach `--token`) → in Dockge bei `TUNNEL_TOKEN` einfügen.
3. **Public hostname**: Subdomain `tipp`, Domain `wengefeld.de`, Service **HTTP** `tippspiel:3000`.

### 4. Zugangsschutz
1. **Access → Applications → Add an application → Self-hosted**.
2. Name `Tippspiel`, Domain `tipp.wengefeld.de`, Session Duration z. B. **1 month** (dann muss sich niemand ständig neu anmelden).
3. Policy: Name `Mitspieler`, Action **Allow**, Include **Everyone**.
   (Die eigentliche Freigabe passiert in der App. Wer es doppelt will, trägt hier stattdessen die Adressen unter *Emails* ein.)
4. Nach dem Speichern im Reiter **Overview** den **Application Audience (AUD) Tag** kopieren → `CF_AUD` in Dockge.

### 5. Stack starten
Inhalt von [`compose.dockge.yaml`](compose.dockge.yaml) in Dockge als Stack `tippspiel` einfügen, die Platzhalter ersetzen, **Deployen**.
Dann `https://tipp.wengefeld.de` öffnen, mit deiner Adresse anmelden und unter *Profil → Mitspieler* die anderen freischalten.
Auf dem iPhone: Teilen → *Zum Home-Bildschirm*.

**Update:** Bei jedem Push auf `main` baut GitHub Actions `ghcr.io/awengefeld90/tippspiel:latest`. In Dockge **Aktualisieren → Deployen**.

## Testbetrieb im Tailscale-Netz

Vorlage: [`deploy/tailscale/compose.yaml`](deploy/tailscale/compose.yaml) und [`deploy/tailscale/.env.example`](deploy/tailscale/.env.example).
Ein Tailscale-Container meldet sich als eigenes Gerät `tippspiel` im Tailnet an und leitet HTTPS an die App weiter.
Die App ist dann unter `https://tippspiel.<dein-tailnet>.ts.net` erreichbar (im Heimnetz weiter über Port 8094).

1. Tailscale-Adminkonsole → **DNS**: *MagicDNS* und *HTTPS Certificates* aktivieren.
2. **Settings → Keys → Generate auth key…** (nicht wiederverwendbar, nicht „Ephemeral“) → Key in Dockge in die `.env` bei `TS_AUTHKEY`.
3. Stack deployen. In **Machines** beim Gerät `tippspiel` → *Disable key expiry*.

Läuft mit `AUTH_MODE=dev`, also ohne Login. Das ist nur in Ordnung, weil das Tailnet privat ist.

## Einstellungen (Umgebungsvariablen)

| Variable | Bedeutung | Standard |
|---|---|---|
| `ADMIN_EMAILS` | Admin-Adressen, mit Komma getrennt | – |
| `CF_TEAM_DOMAIN` | z. B. `wengefeld.cloudflareaccess.com` | – |
| `CF_AUD` | Application Audience Tag der Access-Anwendung | – |
| `APP_NAME` | Name oben in der App | `Tipprunde Wengefeld` |
| `SEASON` | Saison (Startjahr) | automatisch |
| `POINTS_EXACT` / `POINTS_DIFF` / `POINTS_TENDENCY` | Punkte | `3` / `2` / `1` |
| `AUTH_MODE` | `dev` = Testbetrieb ohne Cloudflare (Anmeldung über `?as=adresse`) – **nie öffentlich** | `cloudflare` |

Ohne `CF_TEAM_DOMAIN`/`CF_AUD` vertraut die App der Kopfzeile von Cloudflare. Das ist nur sicher, solange die App
keinen offenen Port hat (wie in der Compose-Datei).

## Daten

`data/data.json` im Stack-Ordner: Mitspieler, Tipps, Zusatzfragen. `data/cache.json`: zwischengespeicherte Spieldaten.
Zum Sichern reicht der Ordner `data`.

## Aufbau

- `server.js` – Node-Server ohne Abhängigkeiten (API, Login-Prüfung, Punkte)
- `public/index.html` – die App
