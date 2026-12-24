// QWEN 4.0 Operationskonsole – Frontend. Holt /api/status alle 3 s,
// rendert KPIs, Sparklines (mit Crosshair-Tooltip), Client- und Anfragen-Listen.
'use strict';

const $ = id => document.getElementById(id);
const fmt = (v, digits = 1) => v == null ? '–' : v.toLocaleString('de-AT', { maximumFractionDigits: digits });
const fmtTime = iso => { try { return new Date(iso).toLocaleTimeString('de-AT'); } catch { return iso ?? '–'; } };

const PALETTE = { cyan: '#009db3', cyanBright: '#00e5ff', magenta: '#e0266b', gold: '#bd9648', muted: '#7d8ba1', grid: 'rgba(125,139,161,0.12)' };

// --- Sparkline mit Crosshair + Tooltip ---
function sparkline(container, points, color, unit, labelId) {
  const wrap = container;
  wrap.innerHTML = '';
  if (!points.length) { wrap.innerHTML = '<p class="hint">Noch keine Messwerte…</p>'; return; }
  const W = wrap.clientWidth || 400, H = wrap.clientHeight || 120, P = 6;
  const values = points.map(p => p.v).filter(v => v != null);
  if (!values.length) { wrap.innerHTML = '<p class="hint">Messwert steht aus…</p>'; return; }
  const min = Math.min(...values), max = Math.max(...values);
  const span = (max - min) || 1;
  const x = i => P + (i / Math.max(points.length - 1, 1)) * (W - 2 * P);
  const y = v => H - P - ((v - min) / span) * (H - 2 * P);

  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('preserveAspectRatio', 'none');

  // dezilgtes Raster (drei Linien)
  for (const f of [0.25, 0.5, 0.75]) {
    const line = document.createElementNS(ns, 'line');
    line.setAttribute('x1', P); line.setAttribute('x2', W - P);
    line.setAttribute('y1', P + f * (H - 2 * P)); line.setAttribute('y2', P + f * (H - 2 * P));
    line.setAttribute('stroke', PALETTE.grid); line.setAttribute('stroke-width', '1');
    svg.appendChild(line);
  }

  // Fläche + Linie (2 px, data-ends rund)
  const pts = points.map((p, i) => p.v == null ? null : [x(i), y(p.v)]).filter(Boolean);
  if (pts.length > 1) {
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('');
    const area = document.createElementNS(ns, 'path');
    area.setAttribute('d', `${d}L${pts[pts.length - 1][0]},${H - P}L${pts[0][0]},${H - P}Z`);
    area.setAttribute('fill', color); area.setAttribute('opacity', '0.08');
    svg.appendChild(area);
    const line = document.createElementNS(ns, 'path');
    line.setAttribute('d', d);
    line.setAttribute('fill', 'none'); line.setAttribute('stroke', color);
    line.setAttribute('stroke-width', '2'); line.setAttribute('stroke-linecap', 'round'); line.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(line);
    const last = pts[pts.length - 1];
    const dot = document.createElementNS(ns, 'circle');
    dot.setAttribute('cx', last[0]); dot.setAttribute('cy', last[1]); dot.setAttribute('r', '3');
    dot.setAttribute('fill', color); dot.setAttribute('stroke', '#05070d'); dot.setAttribute('stroke-width', '2');
    svg.appendChild(dot);
  }

  // Crosshair + Tooltip
  const cross = document.createElementNS(ns, 'line');
  cross.setAttribute('y1', P); cross.setAttribute('y2', H - P);
  cross.setAttribute('stroke', PALETTE.muted); cross.setAttribute('stroke-width', '1');
  cross.setAttribute('stroke-dasharray', '3 3'); cross.setAttribute('visibility', 'hidden');
  svg.appendChild(cross);
  const tip = $('tooltip');

  svg.addEventListener('mousemove', ev => {
    const rect = svg.getBoundingClientRect();
    const fx = (ev.clientX - rect.left) / rect.width * W;
    let best = 0, bestDist = Infinity;
    pts.forEach((p, i) => { const d = Math.abs(p[0] - fx); if (d < bestDist) { bestDist = d; best = i; } });
    const p = pts[best], src = points.filter(q => q.v != null)[best];
    cross.setAttribute('x1', p[0]); cross.setAttribute('x2', p[0]);
    cross.setAttribute('visibility', 'visible');
    tip.hidden = false;
    tip.textContent = `${fmt(src.v, 1)} ${unit} · ${fmtTime(src.t)}`;
    tip.style.left = `${Math.min(ev.clientX + 14, innerWidth - 170)}px`;
    tip.style.top = `${ev.clientY - 10}px`;
  });
  svg.addEventListener('mouseleave', () => { cross.setAttribute('visibility', 'hidden'); tip.hidden = true; });

  wrap.appendChild(svg);
  const last = [...points].reverse().find(p => p.v != null);
  if (labelId && last) $(labelId).textContent = `${fmt(last.v, 1)} ${unit}`;
}

// --- Listen ---
function renderClients(clients) {
  const ul = $('clients');
  const sorted = [...(clients ?? [])].sort((a, b) => (b.active - a.active) || a.name.localeCompare(b.name));
  ul.innerHTML = '';
  for (const c of sorted) {
    const li = document.createElement('li');
    const dot = document.createElement('span');
    dot.className = `dot ${c.active ? 'on' : c.online ? '' : 'off'}`;
    const name = document.createElement('span'); name.className = 'c-name'; name.textContent = c.name;
    const ip = document.createElement('span'); ip.className = 'c-ip'; ip.textContent = c.ip;
    const os = document.createElement('span'); os.className = 'c-os'; os.textContent = c.os;
    const detail = document.createElement('span'); detail.className = 'c-detail'; detail.textContent = c.active ? 'aktiv' : c.online ? (c.detail || 'verbunden') : 'offline';
    li.append(dot, name, ip, os, detail);
    ul.appendChild(li);
  }
  const active = sorted.filter(c => c.active).length;
  $('clients-hint').textContent = `${active} aktiv · ${sorted.length} im Tailnet`;
}

function renderRequests(requests) {
  const ul = $('requests');
  ul.innerHTML = '';
  for (const r of (requests ?? [])) {
    const li = document.createElement('li');
    const t = document.createElement('span'); t.className = 't'; t.textContent = r.at ? fmtTime(r.at) : '–';
    const m = document.createElement('span'); m.className = 'm'; m.textContent = r.method ?? '·';
    const p = document.createElement('span'); p.className = 'p'; p.textContent = r.path ?? r.raw ?? '';
    const s = document.createElement('span');
    if (r.status != null) {
      s.className = `s ${r.status < 300 ? 'ok' : r.status < 400 ? 'warn' : 'err'}`;
      s.textContent = String(r.status);
    }
    li.append(t, m, p, s);
    ul.appendChild(li);
  }
  if (!(requests ?? []).length) ul.innerHTML = '<li class="hint">Keine Aufrufe in den letzten 3 Minuten.</li>';
}

function renderConversations(convs) {
  const ul = $('conversations');
  ul.innerHTML = '';
  for (const c of (convs ?? [])) {
    const li = document.createElement('li');
    li.className = 'conv';
    const head = document.createElement('div');
    head.className = 'conv-head';
    const t = document.createElement('span'); t.className = 't'; t.textContent = fmtTime(c.ts);
    const ep = document.createElement('span'); ep.className = 'ep'; ep.textContent = c.endpoint ?? '';
    const st = document.createElement('span');
    st.className = `s ${c.status != null ? (c.status < 300 ? 'ok' : c.status < 400 ? 'warn' : 'err') : ''}`;
    st.textContent = c.status != null ? `${c.status} · ${c.ms ?? '–'} ms` : '–';
    head.append(t, ep, st);
    const mk = (label, text, cls) => {
      const row = document.createElement('div');
      row.className = `conv-io ${cls}`;
      const lab = document.createElement('span'); lab.className = 'io-label'; lab.textContent = label;
      const val = document.createElement('span'); val.className = 'io-text'; val.textContent = text;
      row.append(lab, val);
      return row;
    };
    li.append(
      head,
      mk('EINGABE', c.input || '–', 'in'),
      mk('AUSGABE', c.output || (c.outChars === 0 ? '(keine Textausgabe)' : '–'), 'out'),
    );
    ul.appendChild(li);
  }
  if (!(convs ?? []).length) ul.innerHTML = '<li class="hint">Noch keine Konversationen aufgezeichnet. Sobald eine Anfrage über den Serve-Endpunkt läuft, erscheint sie hier.</li>';
  $('conv-hint').textContent = `${(convs ?? []).length} Einträge · Auszüge je 400 Zeichen`;
}

// --- Haupt-Render ---
let lastData = null;
function render(data) {
  lastData = data;
  const { vllm, sys, history } = data;

  // Live-Ampel
  const live = $('live');
  const online = vllm.ok;
  live.className = `pill ${online ? 'live' : 'down'}`;
  $('live-text').textContent = online ? 'LIVE' : 'OFFLINE';
  $('model-name').textContent = vllm.model ?? 'Modell unbekannt';

  // RAM
  if (sys.mem) {
    $('ram-free').textContent = fmt(sys.mem.availableMb / 1024, 1);
    $('ram-sub').textContent = `von ${fmt(sys.mem.totalMb / 1024, 0)} GB · verfügbar`;
    $('ram-fill').style.width = `${Math.min(100, (sys.mem.availableMb / sys.mem.totalMb) * 100).toFixed(1)}%`;
  }

  // KPIs
  $('kpi-running').textContent = vllm.running ?? '–';
  $('kpi-waiting').textContent = vllm.waiting != null && vllm.waiting > 0 ? ` +${vllm.waiting}` : '';
  $('kpi-waiting-hint').textContent = `wartend ${vllm.waiting ?? '–'}`;
  $('kpi-gen').textContent = vllm.genTps != null ? fmt(vllm.genTps, 1) : '–';
  $('kpi-prompt-hint').textContent = vllm.promptTps != null ? `Eingabe ${fmt(vllm.promptTps, 0)} tok/s` : 'Eingabe – tok/s';
  $('kpi-kv').textContent = vllm.kvUsage != null ? fmt(vllm.kvUsage * 100, 1) : '–';
  $('kpi-gpu').textContent = sys.gpu ? fmt(sys.gpu.utilPct, 0) : '–';
  $('kpi-temp-hint').textContent = sys.gpu ? `${fmt(sys.gpu.tempC, 0)} °C` : '– °C';

  // Charts
  sparkline($('chart-gen'), history.map(h => ({ t: h.t, v: h.genTps })), PALETTE.cyanBright, 'tok/s', 'lbl-gen');
  sparkline($('chart-ram'), history.map(h => ({ t: h.t, v: h.ramFreeGb })), PALETTE.magenta, 'GB', 'lbl-ram');

  // Listen + System
  renderClients(sys.clients);
  renderRequests(sys.requests);
  renderConversations(sys.conversations);
  $('sys-container').textContent = sys.container ?? '–';
  const svc = (sys.services ?? []).find(s => s.name === sys.container);
  $('sys-status').textContent = svc?.status ?? (sys.ok ? 'läuft' : '–');
  $('sys-load').textContent = sys.loadavg ? sys.loadavg.map(v => fmt(v, 2)).join(' / ') : '–';
  $('sys-ctx').textContent = vllm.maxModelLen ? `${vllm.maxModelLen.toLocaleString('de-AT')} Tokens` : '–';
  $('sys-collector').textContent = `${vllm.ok ? 'API ✓' : 'API ✗'} · ${sys.ok ? 'SSH ✓' : 'SSH ✗'}`;
  $('sys-age').textContent = sys.at ? `${Math.max(0, Math.round((Date.now() - sys.at) / 1000))} s` : '–';
  if (sys.error) $('req-hint').textContent = `SSH-Fehler: ${sys.error}`;
}

async function poll() {
  try {
    const res = await fetch('/api/status', { cache: 'no-store' });
    if (res.status === 401) { location.href = '/login'; return; }
    render(await res.json());
  } catch { /* beim nächsten Takt erneut */ }
}

setInterval(() => { $('clock').textContent = new Date().toLocaleTimeString('de-AT'); }, 1000);
$('clock').textContent = new Date().toLocaleTimeString('de-AT');
poll();
setInterval(poll, 3000);