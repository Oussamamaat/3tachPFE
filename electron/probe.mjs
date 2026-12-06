// Dev/test only (never loaded when packaged): runs attacks inside the real renderer, writes results, quits.
import fs from 'node:fs';
import { app } from 'electron';

const RENDERER_CHECKS = `(async () => {
  const r = {};
  r.require = typeof require; r.process = typeof process; r.module = typeof module;
  r.ipcRenderer = typeof ipcRenderer; r.electron = typeof electron;
  r.bridgeKeys = Object.keys(window.tach || {}).sort();
  r.bridgeFrozen = Object.isFrozen(window.tach);
  try { await window.tach.call('nope'); r.unknownMethod = 'accepted'; } catch (e) { r.unknownMethod = 'rejected'; }
  try { await window.tach.call('__proto__'); r.protoMethod = 'accepted'; } catch (e) { r.protoMethod = 'rejected'; }
  try { await window.tach.call('constructor'); r.ctorMethod = 'accepted'; } catch (e) { r.ctorMethod = 'rejected'; }
  r.windowOpen = window.open('https://evil.example/') === null ? 'blocked' : 'opened';
  try { await fetch('https://example.com/'); r.fetchExternal = 'allowed'; } catch { r.fetchExternal = 'blocked'; }
  try { const x = await fetch('app://ui/index.html'); r.csp = x.headers.get('content-security-policy'); } catch (e) { r.csp = 'fetch failed'; }
  try { const x = await fetch('app://ui/%2e%2e/package.json'); r.traversal = x.status; } catch { r.traversal = 'blocked'; }
  try { const x = await fetch('app://ui/..%5cpackage.json'); r.traversal2 = x.status; } catch { r.traversal2 = 'blocked'; }
  r.ext1 = await window.tach.openExternal('https://evil.example/');
  r.ext2 = await window.tach.openExternal('file:///C:/Windows/System32/calc.exe');
  r.ext3 = await window.tach.openExternal('javascript:alert(1)');
  const s = document.createElement('script'); s.textContent = 'window.__inline = 1'; document.head.append(s);
  r.inlineScript = window.__inline === 1 ? 'ran' : 'blocked';
  return r;
})()`;

export function runProbe(win, outFile) {
  win.webContents.once('did-finish-load', async () => {
    const out = { renderer: null, main: {} };
    try {
      out.renderer = await win.webContents.executeJavaScript(RENDERER_CHECKS);
      const wp = win.webContents.getLastWebPreferences();
      out.main.webPreferences = { contextIsolation: wp.contextIsolation, nodeIntegration: wp.nodeIntegration, sandbox: wp.sandbox, webSecurity: wp.webSecurity, webviewTag: wp.webviewTag };
      // Navigation away must be refused.
      await win.webContents.executeJavaScript("location.href = 'https://evil.example/'; 1");
      await new Promise((r) => setTimeout(r, 800));
      out.main.urlAfterNavigate = win.webContents.getURL();
    } catch (e) { out.error = String(e); }
    fs.writeFileSync(outFile, JSON.stringify(out, null, 2));
    app.isQuitting = true; app.quit();
  });
}
