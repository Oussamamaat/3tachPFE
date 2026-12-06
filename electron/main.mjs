import { app, BrowserWindow, ipcMain, protocol, session, shell, Tray, Menu, nativeImage, nativeTheme, Notification } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setDataDir, readJson } from '../engine/store.mjs';
import { createApi, dispatch } from '../engine/api.mjs';
import { closeBrowser } from '../engine/apply/browser.mjs';
import { log } from '../engine/audit.mjs';
import { createSecrets } from './secrets.mjs';
import { startHelper } from '../server/helper.mjs';
import { runWorkerElectron } from './worker.mjs';
import { CSP, resolveAppPath, isSafeExternal } from './security.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEST = process.env.TACH_TEST === '1'; // security tests drive the app
if (process.env.TACH_DATA_DIR) app.setPath('userData', process.env.TACH_DATA_DIR);

if (!TEST && !app.requestSingleInstanceLock()) app.quit();

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

let win, tray, api, helper = null;

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };

function serveApp(req) {
  const file = resolveAppPath(ROOT, new URL(req.url));
  if (!file || !fs.existsSync(file)) return new Response('not found', { status: 404 });
  return new Response(fs.readFileSync(file), {
    headers: {
      'content-type': MIME[path.extname(file)] || 'application/octet-stream',
      'content-security-policy': CSP,
      'x-content-type-options': 'nosniff',
    },
  });
}

function hardenSessions() {
  const s = session.defaultSession;
  s.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  s.setPermissionCheckHandler(() => false);
  // Renderer may only load app:// and devtools; it never talks to the internet itself.
  s.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(app|devtools|chrome-extension):/.test(d.url) && !d.url.startsWith('data:') }));
}

app.on('web-contents-created', (_e, wc) => {
  wc.setWindowOpenHandler(({ url }) => { if (isSafeExternal(url)) shell.openExternal(url); return { action: 'deny' }; });
  wc.on('will-navigate', (e, url) => { if (!url.startsWith('app://ui/')) e.preventDefault(); });
  wc.on('will-redirect', (e, url) => { if (!url.startsWith('app://ui/')) e.preventDefault(); });
  wc.on('will-attach-webview', (e) => e.preventDefault());
  if (app.isPackaged) wc.on('devtools-opened', () => wc.closeDevTools());
});

function overlayColors() {
  return nativeTheme.shouldUseDarkColors
    ? { color: '#1B1A17', symbolColor: '#BDB4A3', height: 36 }
    : { color: '#F6F1E7', symbolColor: '#57524A', height: 36 };
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 1024, minHeight: 680,
    title: '3tachPFE',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1B1A17' : '#F6F1E7',
    icon: path.join(ROOT, 'build', 'icon.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: overlayColors(),
    show: false,
    webPreferences: {
      preload: path.join(ROOT, 'electron', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  win.once('ready-to-show', () => { if (!TEST) win.show(); });
  win.on('close', (e) => { if (!app.isQuitting && tray) { e.preventDefault(); win.hide(); } });
  win.loadURL('app://ui/index.html' + (process.env.TACH_ROUTE ? `#${process.env.TACH_ROUTE}` : ''));
  if (process.env.TACH_PROBE && !app.isPackaged) import('./probe.mjs').then((p) => p.runProbe(win, process.env.TACH_PROBE));
  // Dev only: TACH_SHOT=file.png captures the window and quits (used by the screen checks).
  if (process.env.TACH_SHOT && !app.isPackaged) win.webContents.once('did-finish-load', () => setTimeout(async () => {
    if (process.env.TACH_EVAL) { await win.webContents.executeJavaScript(fs.readFileSync(process.env.TACH_EVAL, 'utf8')).catch((e) => console.error(e)); await new Promise((r) => setTimeout(r, 1500)); }
    fs.writeFileSync(process.env.TACH_SHOT, (await win.webContents.capturePage()).toPNG());
    app.isQuitting = true; app.quit();
  }, 1500));
}

function createTray() {
  const icon = nativeImage.createFromPath(path.join(ROOT, 'build', nativeTheme.shouldUseDarkColors ? 'tray-paper.png' : 'tray-ink.png'));
  if (icon.isEmpty()) return;
  tray = new Tray(icon);
  tray.setToolTip('3tachPFE');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Ouvrir 3tachPFE', click: () => { win.show(); win.focus(); } },
    { type: 'separator' },
    { label: 'Quitter', click: () => { app.isQuitting = true; app.quit(); } },
  ]));
  tray.on('click', () => { win.show(); win.focus(); });
}

function setupIpc(secrets) {
  // Only our own page can call the engine.
  const fromApp = (e) => e.senderFrame?.url?.startsWith('app://ui/');
  ipcMain.handle('api', async (e, msg) => {
    if (!fromApp(e)) throw new Error('forbidden');
    const { method, args } = msg || {};
    if (method === 'helper') return toggleHelper(!!args?.on);
    return dispatch(api, method, args, 'ui');
  });
  ipcMain.handle('open-external', (e, url) => {
    if (!fromApp(e) || !isSafeExternal(url)) return false;
    shell.openExternal(url); return true;
  });
  ipcMain.on('notify', (e, { title, body }) => {
    if (fromApp(e) && Notification.isSupported()) new Notification({ title: String(title).slice(0, 80), body: String(body).slice(0, 200) }).show();
  });
}

async function toggleHelper(on) {
  if (on && !helper) helper = await startHelper(api);
  if (!on && helper) { await helper.close(); helper = null; }
  return { on: !!helper };
}

app.whenReady().then(async () => {
  setDataDir(app.getPath('userData'));
  const secrets = createSecrets();
  api = createApi({ secrets, hooks: {
    runWorker: runWorkerElectron,
    // The engine already checked the offer URL against the egress allowlist; https only here too.
    openExternal: (url) => { if (/^https:\/\//.test(url)) shell.openExternal(url); },
    showFolder: (d) => { shell.openPath(d); },
    // A form waits for the student (CAPTCHA, sign-in, missing answer): tell them even if the window is in the tray.
    notify: (title, why) => { if (Notification.isSupported()) new Notification({ title: String(title).slice(0, 80), body: ({ captcha: 'Un captcha vous attend dans Edge.', 'sign-in': 'Connectez-vous dans la fenêtre Edge.', missing: 'Quelques réponses manquent.', 'no-form': 'Formulaire introuvable : à vous.' })[why] || 'Une candidature vous attend.' }).show(); },
  } });
  // Background work while the app runs (or sits in the tray): read the inbox, send what the gates allow.
  if (!TEST && !process.env.TACH_SHOT) {
    const tick = () => dispatch(api, 'autoRun', {}, 'ui').then((r) => {
      // A reply is the moment that matters: tell the student even when the window is hidden in the tray.
      const from = r?.watch?.repliedFrom || [];
      if (from.length && Notification.isSupported()) {
        const fr = (readJson('prefs.json', {}).lang || 'fr') === 'fr';
        const n = new Notification({ title: fr ? 'Nouvelle réponse' : 'New reply', body: String(from.slice(0, 3).join(', ')).slice(0, 180) });
        n.on('click', () => { win.show(); win.focus(); win.loadURL('app://ui/index.html#suivi'); });
        n.show();
      }
    }).catch(() => {});
    setTimeout(tick, 60_000);
    setInterval(tick, 10 * 60_000);
  }
  hardenSessions();
  protocol.handle('app', serveApp);
  setupIpc(secrets);
  createWindow();
  createTray();
  nativeTheme.on('updated', () => win?.setTitleBarOverlay?.(overlayColors()));
  log('info', 'started', { version: app.getVersion() });

  if (app.isPackaged && !TEST) {
    try {
      const { default: updater } = await import('electron-updater');
      updater.autoUpdater.checkForUpdatesAndNotify().catch((e) => log('warn', 'update check failed', { e: e.message }));
    } catch (e) { log('warn', 'updater unavailable', { e: e.message }); }
  }
});

app.on('before-quit', async () => { app.isQuitting = true; closeBrowser(); if (helper) await helper.close(); });
app.on('second-instance', () => { win?.show(); win?.focus(); });
app.on('window-all-closed', () => { if (!tray) app.quit(); });
