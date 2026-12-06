// Run: npx electron tools/make-icons.mjs  → build/icon.png (512), build/tray-ink.png, build/tray-paper.png (32)
// Renders the brand SVGs with Electron's own Chromium; no image library needed.
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(ROOT, 'build');
fs.mkdirSync(out, { recursive: true });

async function render(svgFile, size, dest) {
  const svg = fs.readFileSync(path.join(ROOT, 'assets', 'brand', svgFile), 'utf8');
  const w = new BrowserWindow({ width: size, height: size, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } });
  const html = `<html><body style="margin:0;background:transparent"><img src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}" style="width:${size}px;height:${size}px;display:block"></body></html>`;
  await w.loadURL('data:text/html;base64,' + Buffer.from(html).toString('base64'));
  await new Promise((r) => setTimeout(r, 300));
  const img = await w.webContents.capturePage({ x: 0, y: 0, width: size, height: size });
  fs.writeFileSync(path.join(out, dest), img.resize({ width: size, height: size }).toPNG());
  w.destroy();
}

app.disableHardwareAcceleration();
app.on('window-all-closed', () => {}); // keep running between renders
app.whenReady().then(async () => {
  await render('icon.svg', 512, 'icon.png');
  await render('mark-ink.svg', 32, 'tray-ink.png');
  await render('mark-paper.svg', 32, 'tray-paper.png');
  console.log('icons written to build/');
  app.quit();
});
