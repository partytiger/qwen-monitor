// Screenshot des Dashboards (Header mit Icon + PDF-Button) via Port-Forward.
// Credentials kommen ausschließlich aus der safe-admin-Umgebung (U/P).
import puppeteer from '/Users/raumkommander/node_modules/puppeteer-core/lib/esm/puppeteer/puppeteer-core.js';
import { fileURLToPath } from 'node:url';

const base = 'http://127.0.0.1:18702';
const res = await fetch(`${base}/login`, {
  method: 'POST',
  redirect: 'manual',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: base },
  body: new URLSearchParams({ username: process.env.U, password: process.env.P }),
});
if (res.status !== 302) { console.error('Login fehlgeschlagen:', res.status); process.exit(1); }
const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
const [name, ...rest] = cookie.split('=');

const browser = await puppeteer.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: 'new',
});
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
await page.setCookie({ name, value: rest.join('='), url: base });
await page.goto(base + '/', { waitUntil: 'networkidle0', timeout: 30000 });
await new Promise(r => setTimeout(r, 3000)); // Poll-Daten abwarten
await page.screenshot({ path: fileURLToPath(new URL('../manual/dashboard.png', import.meta.url)) });
await browser.close();
console.log('screenshot gespeichert');