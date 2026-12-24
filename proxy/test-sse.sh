#!/usr/bin/env bash
# Roh-SSE inspizieren: welche Delta-Felder liefert qwen4?
set -u
curl -sN --max-time 120 http://127.0.0.1:8002/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"qwen4","messages":[{"role":"user","content":"Sag nur: HALLO"}],"max_tokens":400,"stream":true}' > /tmp/sse-raw.txt
grep -o '"delta":{[^}]*}' /tmp/sse-raw.txt | sort -u | head -n 12
echo "--- finish:"
grep -o '"finish_reason":"[a-z]*"' /tmp/sse-raw.txt | tail -n 1