#!/usr/bin/env bash
# Qwen-Monitor Dashboard installieren (gate.mjs als systemd-Dienst).
# Voraussetzungen: Linux + systemd, Node >= 18. Keine weiteren Abhängigkeiten.
# Aufruf:  ./install.sh [--vllm-url URL] [--ssh-target USER@HOST] [--ssh-key DATEI]
#                       [--port PORT] [--dir VERZEICHNIS] [--dry-run]
# Das Passwort wird nie geloggt und nie im Klartext gespeichert – nur der scrypt-Hash.
set -euo pipefail

VLLM_URL=""
SSH_TARGET=""
SSH_KEY="$HOME/.ssh/id_ed25519"
PORT=8702
INSTALL_DIR="$HOME/qwen-monitor"
DRY_RUN=0

usage() { sed -n '2,8p' "$0"; exit 1; }
while [[ $# -gt 0 ]]; do
  case "$1" in
    --vllm-url)   VLLM_URL="$2"; shift 2 ;;
    --ssh-target) SSH_TARGET="$2"; shift 2 ;;
    --ssh-key)    SSH_KEY="$2"; shift 2 ;;
    --port)       PORT="$2"; shift 2 ;;
    --dir)        INSTALL_DIR="$2"; shift 2 ;;
    --dry-run)    DRY_RUN=1; shift ;;
    -h|--help)    usage ;;
    *) echo "Unbekannte Option: $1" >&2; usage ;;
  esac
done

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$HOME/.config/qwen-monitor/gate.env"

# --- Voraussetzungen ---
command -v node >/dev/null || { echo "Node fehlt (>= 18 noetig)." >&2; exit 1; }
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[[ "$NODE_MAJOR" -ge 18 ]] || { echo "Node >= 18 noetig (gefunden: $(node -v))." >&2; exit 1; }
for f in gate.mjs public/index.html public/app.js public/style.css qwen-monitor.service; do
  [[ -f "$SRC/$f" ]] || { echo "$SRC/$f fehlt – aus dem Repository-Ordner ausfuehren." >&2; exit 1; }
done
if [[ $DRY_RUN -eq 0 ]]; then
  command -v systemctl >/dev/null || { echo "systemd fehlt – --dry-run fuer einen trockenen Lauf." >&2; exit 1; }
fi

# --- Fragen (nicht interaktiv: Optionen mituebergeben) ---
if [[ -z "$VLLM_URL" ]]; then
  read -rp "vLLM-Basis-URL (z. B. http://127.0.0.1:8000 oder Tailscale-Endpunkt): " VLLM_URL
fi
if [[ -z "$SSH_TARGET" ]]; then
  read -rp "SSH-Ziel der GPU-Maschine fuer Systemwerte (USER@HOST): " SSH_TARGET
fi
read -rp "Login-Benutzer [admin]: " AUTH_USER
AUTH_USER="${AUTH_USER:-admin}"
while :; do
  read -rs -p "Login-Passwort: " AUTH_PASS; echo
  read -rs -p "Passwort wiederholen: " AUTH_PASS2; echo
  [[ "$AUTH_PASS" == "$AUTH_PASS2" && -n "$AUTH_PASS" ]] || { echo "Passwoerter ungleich oder leer – erneut."; continue; }
  break
done

# --- Konfigurationsdatei (nur Hash, Modus 600) ---
if [[ -e "$ENV_FILE" && $DRY_RUN -eq 0 ]]; then
  read -rp "Konfiguration existiert bereits ($ENV_FILE) – ueberschreiben? [j/N]: " OVERWRITE
  [[ "$OVERWRITE" == "j" || "$OVERWRITE" == "J" ]] || { echo "Abgebrochen."; exit 1; }
fi
NODE_BIN="$(command -v node)"
HASH_OUT="$(printf '%s\n%s\n' "$AUTH_USER" "$AUTH_PASS" | node -e '
const c = require("crypto");
const [u, p] = require("fs").readFileSync(0, "utf8").split("\n");
const s = c.randomBytes(16);
process.stdout.write(
  `AUTH_USER=${u}\n` +
  `AUTH_PASSWORD_HASH=scrypt:${s.toString("hex")}:${c.scryptSync(p, s, 64).toString("hex")}\n` +
  `AUTH_SECRET=${c.randomBytes(32).toString("hex")}\n`);
')"
unset AUTH_PASS AUTH_PASS2

render_env() {
  printf '%s\nPORT=%s\nVLLM_URL=%s\nASUS_SSH=%s\nASUS_KEY=%s\n' "$HASH_OUT" "$PORT" "$VLLM_URL" "$SSH_TARGET" "$SSH_KEY"
}

if [[ $DRY_RUN -eq 1 ]]; then
  echo "--- trockener Lauf, nichts geschrieben ---"
  render_env | sed -E 's/^(AUTH_PASSWORD_HASH|AUTH_SECRET)=.*/\1=<generiert>/'
  exit 0
fi

(umask 077; mkdir -p "$(dirname "$ENV_FILE")"; render_env > "$ENV_FILE")
mkdir -p "$INSTALL_DIR"
cp "$SRC/gate.mjs" "$INSTALL_DIR/gate.mjs"
cp -R "$SRC/public" "$INSTALL_DIR/"

# --- systemd-Dienst ---
UNIT_TMP="$(mktemp)"
sed -e "s|@USER@|$(id -un)|g" -e "s|@HOME@|$HOME|g" -e "s|@DIR@|$INSTALL_DIR|g" \
    -e "s|@NODE@|$NODE_BIN|g" "$SRC/qwen-monitor.service" > "$UNIT_TMP"
if [[ -w /etc/systemd/system ]]; then
  install -m 0644 "$UNIT_TMP" /etc/systemd/system/qwen-monitor.service
else
  sudo install -m 0644 "$UNIT_TMP" /etc/systemd/system/qwen-monitor.service
fi
rm -f "$UNIT_TMP"
sudo systemctl daemon-reload
sudo systemctl enable --now qwen-monitor.service

# --- Prüfung ---
sleep 2
systemctl is-active --quiet qwen-monitor.service && echo "Dienst: aktiv" || { echo "Dienst startet nicht – journalctl -u qwen-monitor" >&2; exit 1; }
curl -fsS "http://127.0.0.1:$PORT/healthz" >/dev/null && echo "healthz: OK (Port $PORT)"
echo "Fertig. Dashboard: http://127.0.0.1:$PORT (Login: $AUTH_USER)"