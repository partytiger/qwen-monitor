# Qwen-Monitor · Operationskonsole

Live-Dashboard für ein lokales Qwen-4-35B-A3B (vLLM) auf einem ASUS Ascent GX10,
öffentlich erreichbar unter [qwen.raumkommander.at](https://qwen.raumkommander.at) –
hinter einem eigenen Login-Tor, Cyberpunk-Look, alles ohne Cloud-Abhängigkeit.

![Dashboard](manual/dashboard.png)

## Was das Dashboard zeigt

- **Kernwerte**: freier RAM, aktive Anfragen, Ausgabe tok/s, KV-Cache-Auslastung, GPU-Last/Temperatur
- **Verläufe**: Token-Durchsatz und verfügbarer RAM als Live-Charts
- **Clients im Tailnet**: welche Rechner den Endpoint erreichen
- **Letzte API-Aufrufe**: vLLM-Container-Log in Echtzeit
- **Letzte Konversationen**: über einen Log-Proxy aufgezeichnete Ein-/Ausgabe-Auszüge (je 400 Zeichen)
- **PDF-Handbuch**: dieses Handbuch als Download oben rechts im Dashboard

## Architektur

```
Browser ──HTTPS──> qwen.raumkommander.at (Cloudflare Tunnel, odesseus)
                        │
                        ▼
              gate.mjs (Login-Tor + Poller, odesseus :8702)
                        │  SSH (Tailscale)          HTTPS (Tailscale Serve)
                        ▼                            ▼
                   ASUS GX10-Systemwerte      qwen-logproxy :8002 ──> vLLM :8001
                                               (Mitschnitt der Ein-/Ausgaben)
```

- **`gate.mjs`** – Einzeldatei-Node-Server: Login-Tor (scrypt-Hash, Strafprotokoll
  mit wachsender Sperre, signierte HttpOnly-Cookies, Fail closed), holt vLLM-Metriken
  per HTTPS und Systemwerte der GX10 per SSH, serviert das Frontend und das PDF-Handbuch.
- **`proxy/proxy.mjs`** – Fail-open-Log-Proxy auf der GX10 vor vLLM: leitet Traffic
  unverändert weiter, schreibt nur die letzte User-Nachricht und die Antwort (je 400
  Zeichen, Rotation) nach `conversations.jsonl`. Logging-Fehler brechen nie den Verkehr.
- **`public/`** – Statisches Frontend (kein Framework, keine Build-Schritte): `index.html`,
  `app.js`, `style.css`.
- **`manual/`** – Benutzerhandbuch als HTML und gedrucktes PDF (`handbuch-qwen-monitor.pdf`).
- **`scripts/`** – Hilfsskripte: PDF-Druck (puppeteer-core + Headless Chrome),
  Screenshots, End-to-End-Tests.
- **`reports/`** – Arbeitsberichte (Ausgangslage, Entscheidungen, Prüfungen).

## Sicherheit

- Login-Tor **fail closed**: ohne Konfiguration startet der Server nicht.
- Nur scrypt-Hash + Salz auf dem Server, nie das Passwort; Session-Cookies signiert
  (HttpOnly, SameSite=Lax, Secure), Origin-Prüfung bei POST.
- Strafprotokoll: 5 Fehlversuche je IP in 15 min → wachsende Sperre, jeder Fehlversuch
  kostet 1,5 s, alles als JSON-Zeile protokolliert.
- Der Log-Proxy speichert bewusst nur gekürzte Auszüge, keine Systemeinstellungen
  oder vollständigen Verläufe.

## Installation (Linux + systemd, Node ≥ 18)

Zwei Schritte, jeweils auf der passenden Maschine:

**1. Dashboard (diese Maschine, z. B. odesseus):**

```bash
bash install.sh --vllm-url http://127.0.0.1:8001 \
                --ssh-target nutzer@gpu-rechner --ssh-key ~/.ssh/id_ed25519
```

Das Skript fragt Login-Benutzer und Passwort ab (das Passwort wird nie geloggt und
nie gespeichert – nur der scrypt-Hash), legt die Konfiguration unter
`~/.config/qwen-monitor/gate.env` (Modus 600) an, kopiert `gate.mjs` und `public/`
nach `~/qwen-monitor` und richtet den systemd-Dienst `qwen-monitor.service` ein
(Vorlage im Repository-Root). Optionen: `--port`, `--dir`, `--dry-run`
(zeigt die gerenderte Konfiguration, Secrets maskiert, schreibt nichts).

**2. Log-Proxy (auf der GPU-Maschine mit vLLM, optional):**

```bash
cd proxy && bash install-proxy.sh
```

Richtet `qwen-logproxy.service` ein (Vorlage `proxy/qwen-logproxy.service` mit
Platzhaltern). Der Proxy lauscht auf `127.0.0.1:8002` und leitet an vLLM
`127.0.0.1:8001` weiter; für die Anzeige im Dashboard muss `gate.mjs` dann
`VLLM_URL` auf den Tailscale-Endpunkt des Proxys zeigen.

Ohne Installer manuell: ENV-Datei mit `AUTH_USER`, `AUTH_PASSWORD_HASH`
(`scrypt:<salt>:<hash>`), `AUTH_SECRET`, `PORT`, `VLLM_URL`, `ASUS_SSH`, `ASUS_KEY`
anlegen (Modus 600), Pfade in den Unit-Vorlagen ersetzen, `node gate.mjs` starten.

## Betrieb

```bash
# Tests (Credentials nur über Umgebung, nie im Klartext)
node scripts/test-status.mjs   # Login + Status-API + Konversations-Feed
node scripts/test-pdf.mjs      # Login + PDF-Download + Anonymität
```

## Doku

Vollständiges Benutzerhandbuch (Cyberpunk-Stil, 8 Seiten): [`manual/handbuch-qwen-monitor.pdf`](manual/handbuch-qwen-monitor.pdf)