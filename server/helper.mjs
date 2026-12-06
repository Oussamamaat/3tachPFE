// Local API for the Claude helper (MCP). Exists only while the student turns the helper on.
// 127.0.0.1 only, random port, 256-bit token, Host/Origin checks, POST only, no CORS.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { dispatch } from '../engine/api.mjs';
import { writeJson, dir } from '../engine/store.mjs';
import { redact } from '../engine/redact.mjs';

const MAX_BODY = 1 << 20;

export function startHelper(api, { tokenFile = 'helper.json', host = '127.0.0.1' } = {}) {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenBuf = Buffer.from(token);

  const server = http.createServer((req, res) => {
    const send = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.end(JSON.stringify(body));
    };
    const { port } = server.address();
    // DNS rebinding / browser pages: exact Host, and no Origin at all (MCP server is not a browser).
    if (req.headers.host !== `127.0.0.1:${port}`) return send(403, { error: 'bad host' });
    if (req.headers.origin !== undefined || req.headers.referer !== undefined) return send(403, { error: 'browsers not allowed' });
    if (req.method !== 'POST') return send(405, { error: 'POST only' });
    const auth = Buffer.from(String(req.headers.authorization || '').replace(/^Bearer /, ''));
    if (auth.length !== tokenBuf.length || !crypto.timingSafeEqual(auth, tokenBuf)) return send(401, { error: 'unauthorized' });
    const m = /^\/api\/([A-Za-z]{1,40})$/.exec(req.url || '');
    if (!m) return send(404, { error: 'not found' });

    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { req.destroy(); } else chunks.push(c); });
    req.on('end', async () => {
      let args;
      try { args = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; } catch { return send(400, { error: 'bad json' }); }
      try { send(200, { result: JSON.parse(redact(JSON.stringify(await dispatch(api, m[1], args, 'claude')))) }); }
      catch (e) { send(400, { error: redact(e.message) }); }
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => {
      const { port } = server.address();
      writeJson(tokenFile, { url: `http://127.0.0.1:${port}`, token });
      resolve({
        port,
        close: () => new Promise((r) => { try { fs.rmSync(dir(tokenFile), { force: true }); } catch {} server.close(() => r()); server.closeAllConnections?.(); }),
      });
    });
  });
}
