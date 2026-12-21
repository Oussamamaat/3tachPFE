import { app, BrowserWindow, ipcMain, protocol, session, shell, Tray, Menu, nativeImage, nativeTheme, Notification } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setDataDir, readJson } from '../engine/store.mjs';
import { createApi, dispatch } from '../engine/api.mjs';
import { closeBrowser } from '../engine/apply/browser.mjs';
import { log } from '../engine/audit.mjs';
import { refreshRules } from '../engine/apply/harvest.mjs';
import { getProfile } from '../engine/profile.mjs';
import { createSecrets } from './secrets.mjs';
import { startHelper } from '../server/helper.mjs';
import { writeHelperFiles } from '../mcp/setup.mjs';
import { exportData, wipeData } from '../engine/mydata.mjs';
import { runWorkerElectron } from './worker.mjs';
import { CSP, resolveAppPath, isSafeExternal } from './security.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEST = process.env.TACH_TEST === '1'; // security tests drive the app
// `3tachPFE.exe --mcp <helper.json>`: Claude Code starts the app's own exe as its MCP server (students have no Node).
// No window, no lock, its own scratch profile; it only relays tool calls to the running app over the helper API.
const MCP = process.argv.indexOf('--mcp');
if (MCP > 0) {
  app.setPath('userData', path.join(app.getPath('temp'), '3tachpfe-mcp'));
  app.disableHardwareAcceleration();
  const { runMcp } = await import('../mcp/server.mjs');
  // Electron's process.stdin closes at once on Windows; reading fd 0 directly works.
  runMcp({ helperFile: process.argv[MCP + 1], version: app.getVersion(), input: fs.createReadStream(null, { fd: 0 }) }).then(() => app.exit(0));
} else {
  if (process.env.TACH_DATA_DIR) app.setPath('userData', process.env.TACH_DATA_DIR);
  // A few static screens need no GPU. Chromium's GPU process crashed a laptop's graphics driver (bugcheck 0x10E,
  // hybrid Intel + NVIDIA with a virtual display adapter): software rendering keeps the app off the driver entirely.
  app.disableHardwareAcceleration();
}

if (MCP < 0 && !TEST && !app.requestSingleInstanceLock()) app.quit();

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
    if (method === 'helper') return toggleHelper(args?.on === undefined ? !!helper : !!args.on);
    if (method === 'askClaude') return askClaude();
    if (method === 'exportData') { const f = exportData(path.join(app.getPath('documents'), `3tachPFE-export-${new Date().toISOString().slice(0, 10)}.zip`)); shell.showItemInFolder(f); return { file: f }; }
    if (method === 'deleteData') return deleteData();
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

// "Demander à Claude": turn the helper on, then open Claude Code in the data folder (where .mcp.json and CLAUDE.md are).
function findClaude() {
  const r = spawnSync('where.exe', ['claude'], { encoding: 'utf8', windowsHide: true });
  const found = r.status === 0 && r.stdout.split(/\r?\n/).find((l) => /\.(exe|cmd)$/i.test(l.trim()));
  if (found) return found.trim();
  return [path.join(os.homedir(), '.local', 'bin', 'claude.exe'), path.join(process.env.APPDATA || '', 'npm', 'claude.cmd')].find((p) => fs.existsSync(p)) || null;
}
async function askClaude() {
  const claude = findClaude();
  if (!claude) return { missing: true };
  await toggleHelper(true);
  const cwd = app.getPath('userData');
  const wt = spawnSync('where.exe', ['wt'], { windowsHide: true }).status === 0;
  // --mcp-config: the app's tools load without a separate approval; --strict-mcp-config: only them in this session,
  // none of the student's other MCP servers.
  const args = [claude, '--mcp-config', path.join(cwd, '.mcp.json'), '--strict-mcp-config'];
  const p = wt ? spawn('wt.exe', ['-d', cwd, ...args], { detached: true, stdio: 'ignore' })
    : spawn('cmd.exe', ['/c', 'start', '"3tachPFE"', '/D', cwd, ...args], { detached: true, stdio: 'ignore', windowsHide: true });
  p.on('error', (e) => log('warn', 'claude launch failed', { e: e.message }));
  p.unref();
  log('info', 'claude opened', { terminal: wt ? 'wt' : 'cmd' });
  return { ok: true };
}

// "Supprimer mes données": close everything that holds files, erase the folder, start again on the welcome screen.
async function deleteData() {
  await toggleHelper(false);
  await closeBrowser();
  await session.defaultSession.clearStorageData().catch(() => {});
  await session.defaultSession.clearCache().catch(() => {});
  wipeData(); // nothing is logged after this: a log line would recreate the folder
  app.isQuitting = true;
  if (!TEST) app.relaunch();
  app.exit(0);
}

async function toggleHelper(on) {
  if (on && !helper) {
    helper = await startHelper(api);
    // Claude Code started in the data folder finds the app's tools, rules and permissions there.
    const helperFile = path.join(app.getPath('userData'), 'helper.json');
    writeHelperFiles(app.getPath('userData'), app.isPackaged
      ? { command: process.execPath, args: ['--mcp', helperFile] }
      : { command: process.execPath, args: [ROOT, '--mcp', helperFile] });
  }
  if (!on && helper) { await helper.close(); helper = null; }
  return { on: !!helper };
}

app.whenReady().then(async () => {
  if (MCP > 0) return;
  setDataDir(app.getPath('userData'));
  const secrets = createSecrets();
  try { refreshRules(getProfile()); } catch (e) { log('warn', 'offers not re-sorted', { msg: e.message }); } // once after an update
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
      updater.autoUpdater.checkForUpdatesAndNotify().catch((e) => log('warn', 'update check failed', { e: String(e.message).split('\n')[0].slice(0, 160) }));
    } catch (e) { log('warn', 'updater unavailable', { e: e.message }); }
  }
});

app.on('before-quit', async () => { app.isQuitting = true; closeBrowser(); if (helper) await helper.close(); });
app.on('second-instance', () => { win?.show(); win?.focus(); });
app.on('window-all-closed', () => { if (!tray) app.quit(); });
