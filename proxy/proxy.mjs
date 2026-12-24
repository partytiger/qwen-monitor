// qwen-logproxy — Fail-Open-Log-Proxy vor vLLM auf dem ASUS GX10.
// Lauscht auf 127.0.0.1:8002, leitet alles an 127.0.0.1:8001 (vLLM) weiter.
// POSTs auf /v1/messages und /v1/chat/completions werden mit gekürzten
// Ein-/Ausgaben (je 400 Zeichen) in conversations.jsonl protokolliert.
// Grundregel: Bei JEDEM Fehler im Logging-Pfad wird der Traffic trotzdem
// durchgeleitet (fail-open) – der Proxy darf nie inference brechen.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const HOST = '127.0.0.1';
const PORT = 8002;
const UP = { host: '127.0.0.1', port: 8001 };
const LOGDIR = path.join(process.env.HOME || '/home/raumkommander', 'qwen-logproxy');
const LOGFILE = path.join(LOGDIR, 'conversations.jsonl');
const MAXLOG = 2 * 1024 * 1024;      // 2 MB pro Datei, dann Rotation
const EXCERPT = 400;                  // Zeichen pro Seite
const MAXBODY = 20 * 1024 * 1024;     // Request über 20 MB: nicht puffern
const CAP = 64 * 1024;                // Response-Capture-Limit

const LOG_ENDPOINTS = new Set(['/v1/messages', '/v1/chat/completions']);

function writeLog(entry) {
  try {
    let size = 0;
    try { size = fs.statSync(LOGFILE).size; } catch {}
    if (size > MAXLOG) {
      for (let i = 4; i >= 1; i--) {
        const from = `${LOGFILE}.${i}`;
        if (fs.existsSync(from)) fs.renameSync(from, `${LOGFILE}.${i + 1}`);
      }
      if (fs.existsSync(LOGFILE)) fs.renameSync(LOGFILE, `${LOGFILE}.1`);
    }
    fs.appendFileSync(LOGFILE, JSON.stringify(entry) + '\n');
  } catch { /* fail-open: Logging darf nie den Traffic brechen */ }
}

const clip = s => (typeof s === 'string' ? s : '').slice(0, EXCERPT);

// letzten User-Text aus einer Request-JSON extrahieren (Anthropic + OpenAI)
function extractInput(url, body) {
  try {
    const j = JSON.parse(body.toString('utf8'));
    const msgs = Array.isArray(j.messages) ? j.messages : [];
    let texts = [];
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m && m.role === 'user') {
        if (typeof m.content === 'string') texts = [m.content];
        else if (Array.isArray(m.content)) texts = m.content.filter(c => c && c.type === 'text').map(c => c.text);
        if (texts.length) break;
      }
    }
    // Anthropic: system NICHT mitschreiben, nur der eigentliche User-Input
    return { text: clip(texts.join('\n').trim()), model: j.model || null, stream: !!j.stream };
  } catch {
    return { text: '(Request nicht parsebar)', model: null, stream: false };
  }
}

// Text aus einer vollständigen (nicht-Stream) Response-JSON extrahieren
function extractOutputJson(j) {
  if (!j || typeof j !== 'object') return null;
  try {
    if (Array.isArray(j.content)) return j.content.filter(c => c && c.type === 'text').map(c => c.text).join('');
    if (j.choices && j.choices[0] && j.choices[0].message) return j.choices[0].message.content || null;
  } catch {}
  return null;
}

// Text-Deltas aus einer SSE-Zeile extrahieren (Anthropic + OpenAI, robust)
function sseDelta(line) {
  if (!line.startsWith('data:')) return null;
  const payload = line.slice(5).trim();
  if (!payload || payload === '[DONE]') return null;
  try {
    const j = JSON.parse(payload);
    // Anthropic: content_block_delta -> delta.text
    if (j.type === 'content_block_delta' && j.delta && typeof j.delta.text === 'string') return j.delta.text;
    // OpenAI: choices[0].delta.content
    const d = j.choices && j.choices[0] && j.choices[0].delta;
    if (d && typeof d.content === 'string') return d.content;
  } catch {}
  return null;
}

function handle(req, res) {
  const url = (req.url || '').split('?')[0];
  const loggable = req.method === 'POST' && LOG_ENDPOINTS.has(url);

  // Alles, was nicht geloggt wird: reines Pipe, kein Puffern.
  if (!loggable) {
    const up = http.request({ ...UP, method: req.method, path: req.url, headers: req.headers }, ures => {
      res.writeHead(ures.statusCode || 502, ures.headers);
      ures.pipe(res);
    });
    up.on('error', () => { if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' }); res.end('proxy-upstream-error'); });
    req.pipe(up);
    return;
  }

  // Request body puffern (für Extraktion), mit hartem Limit.
  const chunks = [];
  let size = 0;
  let tooBig = false;
  req.on('data', c => {
    size += c.length;
    if (size > MAXBODY) { tooBig = true; return; }
    chunks.push(c);
  });
  req.on('error', () => { /* fail-open */ });
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    const started = Date.now();
    let info = { text: '(ungelesen – Request zu groß)', model: null, stream: false };
    if (!tooBig) info = extractInput(url, body);

    const headers = { ...req.headers };
    headers.host = `${UP.host}:${UP.port}`;
    delete headers.connection;

    const up = http.request({ host: UP.host, port: UP.port, method: 'POST', path: req.url, headers }, ures => {
      const ct = String(ures.headers['content-type'] || '');
      const isSse = ct.includes('text/event-stream');
      res.writeHead(ures.statusCode || 502, ures.headers);

      let outText = '';
      let respBuf = null;
      if (!isSse) respBuf = Buffer.alloc(0);
      let sseBuf = ''; // unvollständige SSE-Zeile über Chunk-Grenzen hinweg
      let captured = 0;

      ures.on('data', c => {
        try {
          if (captured < CAP) {
            if (isSse) {
              // Chunk in vollständige Zeilen splitten; Rest aufheben.
              sseBuf += c.toString('utf8');
              let idx;
              while ((idx = sseBuf.indexOf('\n')) >= 0) {
                const line = sseBuf.slice(0, idx).replace(/\r$/, '');
                sseBuf = sseBuf.slice(idx + 1);
                if (outText.length < EXCERPT) {
                  const d = sseDelta(line);
                  if (d) outText += d;
                }
              }
              if (sseBuf.length > 64 * 1024) sseBuf = ''; // Sanity-Grenze
            } else {
              respBuf = Buffer.concat([respBuf, c]);
              captured += c.length;
            }
          }
        } catch { /* fail-open */ }
        res.write(c); // Traffic läuft IMMER durch
      });
      ures.on('end', () => {
        try {
          if (!isSse && respBuf && captured <= CAP && captured > 0) {
            const t = extractOutputJson(JSON.parse(respBuf.toString('utf8')));
            if (t) outText = t;
          }
        } catch { /* fail-open */ }
        writeLog({
          ts: new Date(started).toISOString(),
          endpoint: url,
          model: info.model,
          status: ures.statusCode || null,
          ms: Date.now() - started,
          inChars: tooBig ? null : body.length,
          input: info.text,
          outChars: outText.length,
          output: clip(outText),
        });
        res.end();
      });
      ures.on('error', () => { res.end(); });
    });

    up.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' });
      res.end('proxy-upstream-error'); // fail-open: klarer Fehler, kein Crash
    });
    if (tooBig) up.end(); else up.end(body);
  });
}

fs.mkdirSync(LOGDIR, { recursive: true });
http.createServer(handle).listen(PORT, HOST, () => {
  console.log(`qwen-logproxy lauscht auf ${HOST}:${PORT} -> vLLM ${UP.host}:${UP.port}`);
});