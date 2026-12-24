// Handbuch-HTML -> PDF (Headless Chrome, analog REAKTIVE-Pipeline).
// Aufruf: node scripts/print-pdf.mjs <outdir>
import puppeteer from '/Users/raumkommander/node_modules/puppeteer-core/lib/esm/puppeteer/puppeteer-core.js';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const outdir = process.argv[2] || process.cwd();
const here = path.dirname(fileURLToPath(import.meta.url));
const src = pathToFileURL(path.join(here, '..', 'manual', 'handbuch.html')).href;

const browser = await puppeteer.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: 'new',
  args: ['--no-sandbox', '--force-color-profile=srgb'],
});
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 794, height: 1123 }); // A4 @96dpi
  await page.goto(src, { waitUntil: 'networkidle0', timeout: 30000 });
  await page.pdf({
    path: path.join(outdir, 'handbuch-qwen-monitor.pdf'),
    format: 'A4',
    printBackground: true,
    margin: { top: 0, right: 0, bottom: 0, left: 0 },
  });
  console.log('OK: PDF', path.join(outdir, 'handbuch-qwen-monitor.pdf'));
} finally {
  await browser.close();
}