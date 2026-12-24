// qwen-monitor: Cyberpunk-Konsole für Qwen 4.0 auf dem ASUS GX10 (qwen.raumkommander.at).
// Läuft auf odesseus (127.0.0.1:8702). Eigenes Login-Tor (Haus-Standard: scrypt-Hash,
// signiertes Cookie, Strafprotokoll), Sammler holt Daten per HTTPS (vLLM) und SSH (GX10).
// Startet nicht ohne vollständige Konfiguration (fail closed). Keine Abhängigkeiten.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scryptSync, timingSafeEqual, createHmac, randomBytes } from 'node:crypto';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const env = process.env;

// --- Konfiguration (fail closed) ---
for (const key of ['AUTH_USER', 'AUTH_PASSWORD_HASH', 'AUTH_SECRET']) {
  if (!env[key]) { console.error(`${key} fehlt – Tor startet nicht.`); process.exit(1); }
}
if (env.AUTH_SECRET.length < 32) { console.error('AUTH_SECRET zu kurz (mind. 32 Zeichen).'); process.exit(1); }
const [scheme, saltHex, hashHex] = String(env.AUTH_PASSWORD_HASH).split(':');
if (scheme !== 'scrypt' || !saltHex || hashHex?.length !== 128) { console.error('AUTH_PASSWORD_HASH ungültig.'); process.exit(1); }

const PORT = Number(env.PORT ?? 8702);
const VLLM = env.VLLM_URL ?? 'https://asus.tailbabd30.ts.net';
const SSH_TARGET = env.ASUS_SSH ?? 'raumkommander@100.70.101.67';
const SSH_KEY = env.ASUS_KEY ?? path.join(os.homedir(), '.ssh', 'qwen_monitor_ed25519');
const COOKIE = 'qwen_monitor';
const TTL = 12 * 3600;

// --- Statische Dateien (einmal gelesen, Pfad-Traversal ausgeschlossen) ---
const STATIC = {};
for (const file of ['index.html', 'app.js', 'style.css']) {
  try { STATIC['/' + file] = fs.readFileSync(path.join(ROOT, 'public', file)); }
  catch (error) { console.error(`public/${file} fehlt – Tor startet nicht.`); process.exit(1); }
}

const log = (event, extra = {}) => console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...extra }));

// --- Sitzung (signiertes Cookie; Passwortwechsel macht alte Sitzungen ungültig) ---
const sign = expiry => createHmac('sha256', env.AUTH_SECRET).update(`v1.${expiry}|${hashHex}`).digest('hex');
const cookies = req => Object.fromEntries((req.headers.cookie ?? '').split(';').map(p => p.trim().split('=')).filter(([n]) => n).map(([n, ...r]) => [n, r.join('=')]));
function hasSession(req) {
  const [version, expiry, mac] = (cookies(req)[COOKIE] ?? '').split('.');
  if (version !== 'v1' || !(Number(expiry) > Date.now() / 1000) || !mac) return false;
  const good = sign(expiry);
  return mac.length === good.length && timingSafeEqual(Buffer.from(mac), Buffer.from(good));
}
function passwordOk(password) {
  const actual = scryptSync(password, Buffer.from(saltHex, 'hex'), 64);
  return timingSafeEqual(actual, Buffer.from(hashHex, 'hex'));
}
const secure = req => (req.headers['x-forwarded-proto'] === 'https' || req.headers['cf-visitor']?.includes('https') ? '; Secure' : '');
const sessionCookie = req => {
  const expiry = Math.floor(Date.now() / 1000) + TTL;
  return `${COOKIE}=v1.${expiry}.${sign(expiry)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${TTL}${secure(req)}`;
};
const clearCookie = req => `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure(req)}`;

// --- Strafprotokoll: 5 Fehlversuche je IP je 15 min, Staffelsperre 15 min/1 h/6 h/24 h;
//     20 gesamt je 15 min → Lockdown 15 min; jeder Fehlversuch +1,5 s Verzögerung. ---
const WINDOW = 15 * 60 * 1000;
const STAFFEL = [15, 60, 360, 1440].map(m => m * 60 * 1000);
const failures = new Map();
let globalFailures = { count: 0, since: Date.now() };
let globalLockoutUntil = 0;
const clientIp = req => String(req.headers['cf-connecting-ip'] ?? req.socket.remoteAddress ?? '?');
function blockedUntil(req) {
  const now = Date.now();
  if (now < globalLockoutUntil) return { until: globalLockoutUntil, reason: 'global_lockdown' };
  if (now - globalFailures.since > WINDOW) globalFailures = { count: 0, since: now };
  const entry = failures.get(clientIp(req));
  if (!entry) return null;
  if (now - entry.since > WINDOW) { failures.delete(clientIp(req)); return null; }
  if (entry.count >= 5) {
    const level = Math.min(Math.floor((entry.count - 5) / 5), STAFFEL.length - 1);
    const until = entry.lastAt + STAFFEL[level];
    return now < until ? { until, reason: 'lockout' } : null;
  }
  if (globalFailures.count >= 20) return { until: now + WINDOW, reason: 'global_lockdown' };
  return null;
}
function recordFailure(ip) {
  const now = Date.now();
  if (now - globalFailures.since > WINDOW) globalFailures = { count: 0, since: now };
  const entry = failures.get(ip) ?? { count: 0, since: now, lastAt: now };
  entry.count++; entry.lastAt = now;
  failures.set(ip, entry);
  globalFailures.count++;
  if (entry.count === 5 || entry.count % 5 === 0) {
    const level = Math.min(Math.floor((entry.count - 5) / 5), STAFFEL.length - 1);
    log('lockout', { ip, minutes: STAFFEL[level] / 60000 });
  }
  if (globalFailures.count >= 20) {
    globalLockoutUntil = now + WINDOW;
    log('global_lockdown', { minutes: WINDOW / 60000 });
  }
}

// --- Sammler: vLLM-Metriken über HTTPS ---
function metric(text, name) {
  const re = new RegExp(`^${name}(?:\\{[^}]*\\})?\\s+([\\d.eE+-]+)`, 'm');
  const m = text.match(re);
  return m ? Number(m[1]) : null;
}
let prevCounters = null;
async function pollVllm() {
  const out = { ok: false, at: Date.now() };
  try {
    const [metricsRes, modelsRes, healthRes] = await Promise.all([
      fetch(`${VLLM}/metrics`, { signal: AbortSignal.timeout(6000) }),
      fetch(`${VLLM}/v1/models`, { signal: AbortSignal.timeout(6000) }),
      fetch(`${VLLM}/health`, { signal: AbortSignal.timeout(6000) }).catch(() => null),
    ]);
    const text = await metricsRes.text();
    let models = [];
    try { models = (await modelsRes.json()).data ?? []; } catch { /* ignorieren */ }
    const now = Date.now();
    const promptTotal = metric(text, 'vllm:prompt_tokens_total');
    const genTotal = metric(text, 'vllm:generation_tokens_total');
    let genTps = null, promptTps = null;
    if (prevCounters && prevCounters.genTotal != null && genTotal != null && genTotal >= prevCounters.genTotal) {
      const dt = (now - prevCounters.at) / 1000;
      if (dt > 0) {
        genTps = (genTotal - prevCounters.genTotal) / dt;
        promptTps = promptTotal != null && prevCounters.promptTotal != null ? (promptTotal - prevCounters.promptTotal) / dt : null;
      }
    }
    if (genTotal != null && promptTotal != null) prevCounters = { at: now, genTotal, promptTotal };
    out.ok = metricsRes.ok;
    out.model = models[0]?.id ?? null;
    out.maxModelLen = models[0]?.max_model_len ?? null;
    out.healthy = healthRes ? healthRes.ok : null;
    out.running = metric(text, 'vllm:num_requests_running');
    out.waiting = metric(text, 'vllm:num_requests_waiting');
    out.kvUsage = metric(text, 'vllm:gpu_cache_usage_perc');
    out.genTps = genTps; out.promptTps = promptTps;
  } catch (error) { out.error = String(error.message ?? error); }
  return out;
}

// --- Sammler: Systemdaten des GX10 über SSH (ein gebündelter Aufruf) ---
const REMOTE = `
C=$(docker ps --format '{{.Names}} {{.Ports}}' | awk '$2 ~ /8001/ {print $1; exit}')
echo "=META="; echo "$C"
echo "=MEM="; free -m
echo "=LOAD="; cat /proc/loadavg; uptime -p 2>/dev/null || true
echo "=GPU="; nvidia-smi --query-gpu=utilization.gpu,temperature.gpu --format=csv,noheader,nounits 2>/dev/null || echo NA
echo "=TS="; tailscale status 2>/dev/null
echo "=PS="; docker ps --format '{{.Names}}|{{.Status}}' 2>/dev/null
echo "=LOGS="; [ -n "$C" ] && docker logs --since 3m --timestamps "$C" 2>&1 | grep -aE '"(GET|POST) ' | tail -12
echo "=CONV="; tail -n 25 ~/qwen-logproxy/conversations.jsonl 2>/dev/null
`;
function parseSections(text) {
  const sections = {};
  let current = null;
  for (const line of text.split('\n')) {
    const head = line.match(/^=([A-Z]+)=$/);
    if (head) { current = head[1]; sections[current] = []; continue; }
    if (current) sections[current].push(line);
  }
  return sections;
}
async function pollSsh() {
  const out = { ok: false, at: Date.now() };
  await new Promise(resolve => {
    execFile('ssh', ['-i', SSH_KEY, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', 'StrictHostKeyChecking=yes', SSH_TARGET, REMOTE],
      { timeout: 15000, maxBuffer: 2 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) { out.error = String(stderr || error.message).slice(0, 200); resolve(); return; }
        try {
          const s = parseSections(stdout);
          const mem = (s.MEM ?? []).find(l => /Speicher|Mem/.test(l))?.trim().split(/\s+/);
          if (mem && mem.length >= 7) {
            out.mem = { totalMb: Number(mem[1]), usedMb: Number(mem[2]), freeMb: Number(mem[3]), availableMb: Number(mem[6]) };
          }
          const load = (s.LOAD ?? [])[0]?.trim().split(/\s+/);
          if (load?.length >= 3) out.loadavg = [Number(load[0]), Number(load[1]), Number(load[2])];
          out.uptimePretty = (s.LOAD ?? []).find(l => l && !l.includes(' ')) || (s.LOAD ?? [])[1]?.trim() || null;
          const gpu = (s.GPU ?? [])[0]?.split(',').map(x => Number(x.trim()));
          if (gpu?.length >= 2 && !Number.isNaN(gpu[0])) out.gpu = { utilPct: gpu[0], tempC: gpu[1] };
          out.container = (s.META ?? [])[0]?.trim() || null;
          out.services = (s.PS ?? []).filter(Boolean).map(l => { const [name, status] = l.split('|'); return { name, status }; });
          out.clients = (s.TS ?? []).map(l => l.trim()).filter(Boolean).map(l => {
            const parts = l.split(/\s+/);
            const os_ = parts[3] ?? '?';
            const rest = parts.slice(4).join(' ');
            return {
              name: parts[1] ?? '?', ip: parts[0] ?? '?', os: os_,
              active: /^active/.test(rest), online: !/^offline/.test(rest),
              detail: rest.replace(/tx \S+ rx \S+/, '').trim().slice(0, 60),
            };
          });
          out.requests = (s.LOGS ?? []).map(l => {
            const m = l.match(/^(\S+)\s+\S+\s+-\s+"(\S+)\s+(\S+)[^"]*"\s+(\d{3})/);
            return m ? { at: m[1], method: m[2], path: m[3], status: Number(m[4]) } : { at: null, raw: l.slice(0, 140) };
          }).reverse();
          out.conversations = (s.CONV ?? []).filter(Boolean).flatMap(l => {
            try { const j = JSON.parse(l); return [j]; } catch { return []; }
          }).reverse();
          out.ok = true;
        } catch (error) { out.error = `Parse-Fehler: ${error.message}`; }
        resolve();
      });
  });
  return out;
}

// --- Zustand + Verlauf (Ringpuffer, ~30 min bei 5-s-Takt) ---
const HISTORY_MAX = 360;
const history = [];
let vllm = { ok: false };
let sys = { ok: false };
let lastSshAt = 0;

async function tick() {
  vllm = await pollVllm();
  if (Date.now() - lastSshAt > 10000) { lastSshAt = Date.now(); sys = await pollSsh(); }
  if (vllm.ok || sys.ok) {
    history.push({
      t: Date.now(),
      ramFreeGb: sys.mem ? +(sys.mem.availableMb / 1024).toFixed(2) : null,
      running: vllm.running, waiting: vllm.waiting,
      genTps: vllm.genTps != null ? +vllm.genTps.toFixed(1) : null,
      kvPct: vllm.kvUsage != null ? +(vllm.kvUsage * 100).toFixed(1) : null,
    });
    while (history.length > HISTORY_MAX) history.shift();
  }
}
setInterval(() => tick().catch(e => log('tick_error', { error: String(e.message ?? e) })), 5000).unref();
tick().catch(() => {});

// --- Anmeldeseite ---
const loginPage = message => `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>QWEN 4.0 · Zugang</title><style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#05070d;color:#dce7f2;font:14px "JetBrains Mono","SF Mono",Consolas,monospace}
body::before{content:"";position:fixed;inset:0;background:repeating-linear-gradient(0deg,rgba(0,229,255,.02) 0 1px,transparent 1px 3px);pointer-events:none}
.card{position:relative;background:#0b111c;border:1px solid rgba(189,150,72,.35);padding:40px 38px;width:min(360px,88vw);box-shadow:0 0 60px rgba(0,157,179,.08)}
.card::before,.card::after{content:"";position:absolute;width:14px;height:14px;border-color:#bd9648;border-style:solid}
.card::before{top:-1px;left:-1px;border-width:2px 0 0 2px}
.card::after{bottom:-1px;right:-1px;border-width:0 2px 2px 0}
p.eyebrow{color:#009db3;font-size:10px;letter-spacing:3px;margin:0 0 8px}
h1{margin:0 0 26px;font:600 22px "Space Grotesk",system-ui,sans-serif;letter-spacing:1px}
h1 b{color:#bd9648;font-weight:600}
label{display:block;font-size:11px;color:#7d8ba1;margin:0 0 6px}
input{width:100%;box-sizing:border-box;background:#05070d;border:1px solid rgba(0,157,179,.3);color:#dce7f2;padding:12px 13px;font:inherit;margin-bottom:14px;border-radius:0}
input:focus{outline:1px solid #009db3}
button{width:100%;background:linear-gradient(135deg,#bd9648,#8a6a2f);border:0;color:#05070d;font:600 13px "Space Grotesk",system-ui,sans-serif;letter-spacing:2px;padding:13px;cursor:pointer}
.err{color:#ff4d6d;font-size:12px;margin:0 0 12px}</style></head><body>
<form class="card" method="post" action="/login"><p class="eyebrow">ASUS GX10 · QWEN 4.0</p><h1>Operations<b>konsole</b></h1>
${message ? `<p class="err">${message}</p>` : ''}
<label for="u">Benutzer</label><input id="u" name="username" autocomplete="username" required>
<label for="p">Passwort</label><input id="p" type="password" name="password" autocomplete="current-password" autofocus required>
<button type="submit">VERBINDUNG HERSTELLEN</button></form></body></html>`;

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY',
};
const sendPage = (res, status, message = '') => {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    ...SECURITY_HEADERS,
  });
  res.end(loginPage(message.replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]))));
};
const sendJson = (res, status, value, headers = {}) => {
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...headers });
  res.end(JSON.stringify(value));
};

function readBody(req, limit = 8192) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('zu groß')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
const originOk = req => {
  const origin = req.headers.origin;
  if (!origin) return true; // Formulare ohne Origin (alter Browser): Cookie + Referrer greifen
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const route = url.pathname;

  if (route === '/healthz') return sendJson(res, 200, { ok: true });

  if (route === '/login' && req.method === 'GET') return sendPage(res, 200);

  if (route === '/login' && req.method === 'POST') {
    if (!originOk(req)) return sendJson(res, 403, { error: 'origin' });
    const blocked = blockedUntil(req);
    if (blocked) {
      log('blocked_attempt', { ip: clientIp(req), reason: blocked.reason });
      return sendPage(res, 429, `Zugang derzeit gesperrt bis ${new Date(blocked.until).toLocaleTimeString('de-AT')}.`);
    }
    let body;
    try { body = Object.fromEntries(new URLSearchParams(await readBody(req))); }
    catch { return sendPage(res, 400, 'Ungültige Anfrage.'); }
    // Jeder Fehlversuch kostet 1,5 s (Strafprotokoll).
    const ip = clientIp(req);
    const userOk = typeof body.username === 'string' && body.username === env.AUTH_USER;
    const passOk = typeof body.password === 'string' && body.password.length <= 200 && passwordOk(body.password);
    if (userOk && passOk) {
      failures.delete(ip);
      log('login_ok', { ip });
      res.writeHead(302, { 'Set-Cookie': sessionCookie(req), Location: '/' });
      return res.end();
    }
    recordFailure(ip);
    log('login_fail', { ip, userOk });
    await new Promise(r => setTimeout(r, 1500));
    const still = blockedUntil(req);
    return sendPage(res, still ? 429 : 401, still
      ? `Zu viele Fehlversuche – gesperrt bis ${new Date(still.until).toLocaleTimeString('de-AT')}.`
      : 'Zugang verweigert.');
  }

  if (route === '/logout' && req.method === 'POST') {
    if (!originOk(req)) return sendJson(res, 403, { error: 'origin' });
    log('logout', { ip: clientIp(req) });
    res.writeHead(302, { 'Set-Cookie': clearCookie(req), Location: '/login' });
    return res.end();
  }

  if (!hasSession(req)) {
    if (route.startsWith('/api/')) return sendJson(res, 401, { error: 'nicht angemeldet' });
    res.writeHead(302, { Location: '/login' });
    return res.end();
  }

  if (route === '/api/status') {
    return sendJson(res, 200, {
      vllm, sys, history,
      serverTime: Date.now(),
      config: { vllmUrl: VLLM, sshTarget: 'GX10 (Tailnet)' },
    });
  }

  if (route === '/handbuch.pdf') {
    try {
      const buf = fs.readFileSync(path.join(ROOT, 'manual', 'handbuch-qwen-monitor.pdf'));
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'attachment; filename="qwen-monitor-handbuch.pdf"',
        'Content-Length': buf.length,
        'Cache-Control': 'no-store',
        ...SECURITY_HEADERS,
      });
      return res.end(buf);
    } catch {
      res.writeHead(404, SECURITY_HEADERS);
      return res.end('Handbuch nicht verfügbar.');
    }
  }

  const file = route === '/' ? '/index.html' : route;

  if (STATIC[file]) {
    const type = file.endsWith('.html') ? 'text/html' : file.endsWith('.js') ? 'text/javascript' : 'text/css';
    res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-cache', ...SECURITY_HEADERS });
    return res.end(STATIC[file]);
  }

  res.writeHead(404, SECURITY_HEADERS);
  res.end('404');
});

server.listen(PORT, '127.0.0.1', () => log('start', { port: PORT }));