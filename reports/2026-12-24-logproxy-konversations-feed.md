# Qwen-Monitor: Log-Proxy + Konversations-Feed — Zusammenfassung

Stand: 24.12.2026, 23:20 Uhr · Projekt: qwen-monitor (qwen.raumkommander.at, ASUS GX10)

## Ausgangslage

Der Nutzer wollte sehen, **was der User eingibt und was das Modell antwortet**. vLLM selbst protokolliert keine Inhalte – einzige Möglichkeit war ein Log-Proxy vor vLLM. Der Nutzer hat den Weg ausdrücklich freigegeben: „Ja, mit Auszügen" – Fail-Open-Proxy, 400-Zeichen-Auszüge, Rotation auf der GX10, Feed im Dashboard. Zusätzlich bestand der Dauerauftrag: am Ende jeder Arbeit ein PDF-Handbuch im Cyberpunk-Stil. Vorher war in derselben Sitzung ein 404-nach-Login-Fix abgeschlossen worden (gate.mjs `/` → index.html).

## Entscheidungen

- **Log-Proxy auf der GX10** statt vLLM-Patch: Node-Skript ohne Abhängigkeiten, lauscht `127.0.0.1:8002`, leitet an vLLM `127.0.0.1:8001` weiter.
- **Fail-Open-Grundregel:** Jeder Fehler im Logging-Pfad (Parse, Capture, Rotation) lässt den Traffic durch; Upstream-Ausfall → sauberer 502, kein Crash.
- **Mitschnitt nur** POST `/v1/messages` und `/v1/chat/completions`: letzte User-Nachricht + Antworttext (JSON oder SSE-Deltas), je 400 Zeichen. Keine System-Prompts, keine vollständigen Verläufe.
- **Tailscale Serve umgehängt** von 8001 auf 8002 (nach erfolgreichem Direkttest des Proxies).

## Umsetzung

| Baustein | Detail |
|---|---|
| Proxy | `proxy/proxy.mjs` → GX10 `~/qwen-logproxy/proxy.mjs`, Dienst `qwen-logproxy.service` (systemd, Restart=always, PrivateTmp, ReadWritePaths nur Logdir) |
| Log | `~/qwen-logproxy/conversations.jsonl`, Rotation 2 MB (.1–.4) |
| SSE-Parsing | Zeilen-Splitting über Chunk-Grenzen; erkennt Anthropic-`content_block_delta` und OpenAI-`choices[0].delta.content` |
| Dashboard | gate.mjs: `=CONV=`-Sektion im REMOTE-Skript (`tail -n 25`), Parsing → `sys.conversations`; app.js: Panel „Letzte Konversationen" (Eingabe cyan / Ausgabe gold), style.css ergänzt |
| Handbuch | handbuch.html: Konversations-Panel, Datenquelle, Proxy-Betrieb + Rollback; PDF `manual/handbuch-qwen-monitor.pdf` (8 Seiten, Headless-Chrome via `scripts/print-pdf.mjs`) |

## Prüfungen (belegt)

- Proxy: `/health` 200 durchgereicht; Nicht-Stream-Request geloggt (Input korrekt); Stream-Request: Output `LOG_TEST_OK` im Log; ungültiger Request (400 von vLLM) fail-open durchgeleitet und geloggt; Dienst active, 8002 LISTEN.
- **SSE-Bug gefunden und behoben:** erste Version las Chunks als eine Zeile → Output leer; nach Zeilen-Splitting funktioniert Stream-Capture.
- Serve: `sudo tailscale serve --bg --https=443 http://127.0.0.1:8002`; von odesseus `/v1/models` und `/health` je 200.
- Dashboard End-to-End: Login 302 → `/api/status` 200 mit **25 Konversationen** (safe-admin-Credentials, nie im Klartext).
- Öffentlich: `/healthz` 200, `/login` 200, `/` 302→/login.
- Screenshot zeigt den Live-Feed – **einschließlich der eigenen Sitzung**: dieser Chat läuft selbst über den Proxy (fail-open im Live-Betrieb bewiesen).
- PDF: 8 Seiten, Stichproben (Seite 1/5/8) gesichtet; Überlappung auf Seite 8 gefunden und behoben, erneuert.

## Offene Punkte / Risiken

- Reasoning-Modelle: bei kleinem `max_tokens` besteht die Antwort nur aus Reasoning-Tokens – dann steht „(keine Textausgabe)" im Feed; das ist korrekt, aber unauffällig.
- Der Mitschnitt enthält Nutzerinhalte (gekürzt) auf der GX10; Dateiberechtigung des Home-Verzeichnisses schützt, das ist bewusst akzeptiert (freigegebene Funktion).
- Rollback jederzeit: `sudo tailscale serve --bg --https=443 http://127.0.0.1:8001` auf der GX10.

## Nachtrag: PDF-Button + GX10-Icon im Dashboard (24.12., später am Abend)

Zwei Nachträge auf Wunsch des Nutzers, beide deployed und geprüft:

- **PDF-Handbuch oben rechts**: Button „PDF-HANDBUCH" im Header rechts neben „Abmelden" (`public/index.html`, Stil `a.ghost` in `style.css`). Dahinter die Route `/handbuch.pdf` in `gate.mjs`: liest `manual/handbuch-qwen-monitor.pdf` pro Request, antwortet mit `application/pdf` + `Content-Disposition: attachment`, sitzt **hinter** der Sitzungsprüfung.
- **GX10-Icon**: der bisherige Gold-Diamant im Header wurde durch ein Inline-SVG ersetzt (Mini-PC-Form mit Lüftungsschlitzen in Cyan und Gold-LED, passender `drop-shadow`-Glow). Entscheidung nach Rückfrage: Branding-Icon ohne Link (verworfene Alternativen: Verweis auf GX10-Dienste, SSH-Hinweis-Icon).
- **Prüfungen**: `node --check` lokal + auf odesseus; Dienst neu gestartet (`active`, 8702 lauscht); `scripts/test-pdf.mjs`: Login 302, `/handbuch.pdf` 200 `application/pdf` (584.453 Bytes, `%PDF`-Magic), **ohne Login 302→/login**, Index enthält Button + SVG; Screenshot `manual/dashboard.png` zeigt Icon und Button; öffentlicher `/login` 200.
- Handbuch-HTML ergänzt (Seite 3), PDF neu gedruckt (584 KB) und auf odesseus deployed; Seite 3 visuell geprüft.
- Ungeprüft: Darstellung auf sehr schmalen Handyscreens (Button + Abmelden im Header) – responsive Header-Bruchtest steht aus.

## Nachtrag: GitHub-Publikation, README und Install-Skripte (25.12.)

- **Repo**: `partytiger/qwen-monitor`, auf Wunsch des Nutzers von PRIVATE auf **PUBLIC** umgestellt; Initial-Commit `cb0f4cb` (20 Dateien), Secret-Scan vorher (keine Passwörter/Token/Keys im Inhalt).
- **README.md**: Projektübersicht, ASCII-Architekturdiagramm, Sicherheit, Installations- und Betriebsteil; bewusst ohne interne IPs jenseits des öffentlichen Tailscale-Hostnamens.
- **install.sh** (Root): Dashboard-Installer – Node-Check, interaktive Passworteingabe (`read -rs`, nie geloggt), scrypt-Hash via stdin-Pipe, ENV-Datei `~/.config/qwen-monitor/gate.env` (umask 077), Unit-Templating (`@USER@/@HOME@/@DIR@/@NODE@`), systemctl enable --now, is-active-/healthz-Prüfung, `--dry-run` mit maskierten Secrets.
- **qwen-monitor.service** (Root): Unit-Vorlage mit Platzhaltern (aus der live installierten odesseus-Unit abgeleitet).
- **proxy/install-proxy.sh + templatisierte proxy/qwen-logproxy.service**: Log-Proxy-Installer für die GPU-Maschine; Ports bleiben in proxy.mjs fest (8002→8001), daher keine Port-Optionen.
- **Fehler gefunden und behoben**: (1) `\|`-Alternation im Maskierungs-sed war GNU-only → `sed -E` (macOS-BSD-sed gab sonst den Klartext-Hash im Dry-run aus); (2) install-proxy.sh-Zeile 4 war durch eine fremde CYODE-OCR-Einblendung ungültig (`bash -n`) → Datei neu geschrieben.
- **Prüfungen**: `bash -n` für beide Skripte OK; Dry-run-Test (`scripts/test-install-sh`): Exit 0, Hash/Secret als `<generiert>` maskiert; Proxy-Dry-run Exit 0; Remote via `gh api`: install.sh und proxy/install-proxy.sh Mode **100755** (pCloud vergibt kein +x, Execute-Bit per `git update-index --chmod=+x` gesetzt), alle 6 Dateien auf main (`ab52ea7`).
- **Ungeprüft**: echter Installationlauf mit systemd (nur Dry-run möglich, macOS hat kein systemctl); das Skript wurde nicht gegen eine frische Linux-Maschine getestet.

## Wissensbasis

MemexOS: `wiki/sources/REAKTIVE-Benutzerhandbuch-als-PDF-Cyberpunk.md` (PDF-Pipeline) verwendet. Diese Zusammenfassung wird mit `save_to_memex` gespeichert.
