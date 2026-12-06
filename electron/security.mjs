// Pure helpers (no Electron import) so tests can check them directly.
import path from 'node:path';

export const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join('; ');

// Links the UI may open in the student's browser (guides, key sign-ups).
export const EXTERNAL_HOSTS = new Set([
  'serper.dev', 'quickemailverification.com', 'hunter.io',
  'aistudio.google.com', 'console.groq.com', 'openrouter.ai', 'ollama.com',
  'myaccount.google.com', 'support.google.com', 'www.overleaf.com', 'github.com',
  'claude.com', 'docs.anthropic.com', 'www.stagiaires.ma', 'www.rekrute.com',
]);

export function isSafeExternal(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.username && !u.password && EXTERNAL_HOSTS.has(u.hostname);
  } catch { return false; }
}

const FONT_DIRS = {
  'eb-garamond-': 'node_modules/@fontsource/eb-garamond/files',
  'inter-': 'node_modules/@fontsource-variable/inter/files',
  'ibm-plex-mono-': 'node_modules/@fontsource/ibm-plex-mono/files',
};

// app://ui/<path> -> file under ui/ ; app://ui/fonts/<file> -> a Fontsource file ; app://ui/brand/<file> -> assets/brand
export function resolveAppPath(root, url) {
  if (url.protocol !== 'app:' || url.host !== 'ui') return null;
  let rel;
  try { rel = decodeURIComponent(url.pathname).replace(/^\/+/, ''); } catch { return null; }
  if (!rel || rel.includes('\0') || rel.split(/[\\/]/).includes('..')) return null;
  let base, sub;
  if (rel.startsWith('fonts/')) {
    const name = rel.slice(6);
    const prefix = Object.keys(FONT_DIRS).find((p) => name.startsWith(p));
    if (!prefix || !/^[a-z0-9-]+\.woff2$/.test(name)) return null;
    base = path.join(root, FONT_DIRS[prefix]); sub = name;
  } else if (rel.startsWith('brand/')) { base = path.join(root, 'assets', 'brand'); sub = rel.slice(6); }
  else { base = path.join(root, 'ui'); sub = rel; }
  const full = path.resolve(base, sub);
  return full.startsWith(path.resolve(base) + path.sep) ? full : null;
}
