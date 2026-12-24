#!/usr/bin/env bash
# Test des qwen-logproxies auf der GX10 (läuft auf der GX10 selbst).
set -u
echo "--- health durchgereicht:"
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8002/health

echo "--- nicht stream (chat/completions):"
curl -s http://127.0.0.1:8002/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"qwen4","messages":[{"role":"user","content":"Sag nur: PROXY_TEST_OK"}],"max_tokens":20,"temperature":0}' | head -c 400
echo

echo "--- stream (chat/completions):"
curl -sN --max-time 90 http://127.0.0.1:8002/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"qwen4","messages":[{"role":"user","content":"Zaehle 1 bis 3, nur die Zahlen."}],"max_tokens":60,"stream":true}' | head -c 300
echo

echo "--- anthropic (v1/messages, nicht stream):"
curl -s http://127.0.0.1:8002/v1/messages \
  -H 'Content-Type: application/json' \
  -H 'anthropic-version: 2023-06-01' \
  -d '{"model":"qwen4","max_tokens":20,"messages":[{"role":"user","content":"Sag nur: ANTHROPIC_TEST_OK"}]}' | head -c 400
echo

echo "--- log:"
wc -l ~/qwen-logproxy/conversations.jsonl 2>/dev/null || echo "kein Log!"
tail -n 4 ~/qwen-logproxy/conversations.jsonl 2>/dev/null | cut -c1-400