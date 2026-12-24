#!/usr/bin/env bash
set -u
curl -sN --max-time 120 http://127.0.0.1:8002/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"qwen4","messages":[{"role":"user","content":"Sag nur: LOG_TEST_OK"}],"max_tokens":400,"stream":true}' > /dev/null
sleep 1
tail -n 1 ~/qwen-logproxy/conversations.jsonl | cut -c1-500