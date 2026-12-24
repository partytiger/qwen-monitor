// Screenshot-Script für das Qwen-Monitor-Handbuch.
// Aufruf nur via: safe-admin run --group logins --only U=...,P=... -- node scripts/screenshot.mjs
import { createRequire } from "node:module";
const require = createRequire("/Users/raumkommander/node_modules/");
const puppeteer = require("puppeteer-core");

const BASE = "https://qwen.raumkommander.at";
const OUT = process.argv[2] || "/tmp/qwen-shot";

const browser = await puppeteer.launch({
  executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
  args: ["--no-sandbox", "--window-size=1600,1100"],
});
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1600, height: 1100, deviceScaleFactor: 2 });

  // 1) Login-Seite
  await page.goto(`${BASE}/login`, { waitUntil: "networkidle2", timeout: 30000 });
  await new Promise(r => setTimeout(r, 1200));
  await page.screenshot({ path: `${OUT}/login.png` });

  // 2) Login ausführen (Werte nur aus Env)
  await page.type('input[name="username"]', process.env.U);
  await page.type('input[name="password"]', process.env.P);
  await Promise.all([
    page.waitForNavigation({ waitUntil: "networkidle2", timeout: 30000 }),
    page.click('button[type="submit"]'),
  ]);

  // 3) Dashboard mit Daten warten (Poll alle 3 s) und Screenshot
  await new Promise(r => setTimeout(r, 7000));
  await page.screenshot({ path: `${OUT}/dashboard.png`, fullPage: true });

  console.log("OK: Screenshots in " + OUT);
} finally {
  await browser.close();
}