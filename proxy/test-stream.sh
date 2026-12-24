#!/usr/bin/env bash
# Stream-Test nach SSE-Fix: Output muss im Log landen.
set -u
curl -sN --max-time 90 http://127.0.0.1:8002/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"qwen4","messages":[{"role":"user","content":"Zaehle 1 bis 3, nur die Zahlen."}],"max_tokens":60,"stream":true}' > /dev/null
sleep 1
echo "--- letzte Log-Zeile:"
tail -n 1 ~/qwen-logproxy/conversations.jsonl | cut -c1-500