#!/usr/bin/env bash
# Qwen-Log-Proxy installieren (fail-open Mitschnitt von Ein-/Ausgabuern auf der GPU-Maschine).
# Der Proxy lauscht auf 127.0.0.1:8002 und leitet an vLLM auf 127.0.0.1:8001 weiter
# (beide fest in proxy.mjs gesetzt; fuer andere Ports ist proxy.mjs anzupassen).
# Voraussetzungen: Node >= 18, systemd. Laeuft direkt auf der Maschine mit vLLM.
# Aufruf:  ./install-proxy.sh [--dir ~/qwen-logproxy] [--dry-run]
set -euo pipefail

LISTEN_PORT=8002
INSTALL_DIR="$HOME/qwen-logproxy"
DRY_RUN=0

usage() { sed -n '2,7p' "$0"; exit 1; }
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir)     INSTALL_DIR="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage ;;
    *) echo "Unbekannte Option: $1" >&2; usage ;;
  esac
done

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
command -v node >/dev/null || { echo "Node fehlt." >&2; exit 1; }
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[[ "$NODE_MAJOR" -ge 18 ]] || { echo "Node >= 18 noetig." >&2; exit 1; }
[[ -f "$SRC/proxy.mjs" && -f "$SRC/qwen-logproxy.service" ]] || { echo "proxy.mjs / qwen-logproxy.service fehlen." >&2; exit 1; }
if [[ $DRY_RUN -eq 0 ]]; then
  command -v systemctl >/dev/null || { echo "systemd fehlt – --dry-run fuer einen trockenen Lauf." >&2; exit 1; }
fi

UNIT_TMP="$(mktemp)"
sed -e "s|@USER@|$(id -un)|g" -e "s|@HOME@|$HOME|g" -e "s|@DIR@|$INSTALL_DIR|g" \
    -e "s|@NODE@|$(command -v node)|g" "$SRC/qwen-logproxy.service" > "$UNIT_TMP"

if [[ $DRY_RUN -eq 1 ]]; then
  echo "--- trockener Lauf, nichts geschrieben ---"
  echo "Installationsverzeichnis: $INSTALL_DIR"
  echo "Lauscht auf: 127.0.0.1:$LISTEN_PORT -> vLLM 127.0.0.1:8001"
  exit 0
fi

mkdir -p "$INSTALL_DIR"
cp "$SRC/proxy.mjs" "$INSTALL_DIR/proxy.mjs"

if [[ -w /etc/systemd/system ]]; then
  install -m 0644 "$UNIT_TMP" /etc/systemd/system/qwen-logproxy.service
else
  sudo install -m 0644 "$UNIT_TMP" /etc/systemd/system/qwen-logproxy.service
fi
rm -f "$UNIT_TMP"
sudo systemctl daemon-reload
sudo systemctl enable --now qwen-logproxy.service

sleep 2
systemctl is-active --quiet qwen-logproxy.service && echo "Dienst: aktiv" || { echo "Dienst startet nicht – journalctl -u qwen-logproxy" >&2; exit 1; }
curl -fsS "http://127.0.0.1:$LISTEN_PORT/health" >/dev/null 2>&1 && echo "Proxy antwortet (health: OK)" || echo "Hinweis: /health antwortet noch nicht – vLLM-Container pruefen."
echo "Fertig. Proxy lauscht auf 127.0.0.1:$LISTEN_PORT, Mitschnitt: $INSTALL_DIR/conversations.jsonl"
echo "Tailscale-Nutzer: sudo tailscale serve --bg --https=443 http://127.0.0.1:$LISTEN_PORT"