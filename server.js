// PayDar: a small self-hosted budget app. No dependencies: just Node 18+.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = parseInt(process.env.PORT || '8080', 10);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'state.json');
const PUBLIC = path.join(__dirname, 'public');
const USER = process.env.APP_USER || '';
const PASS = process.env.APP_PASSWORD || '';
// where "Update tax rules" fetches the latest rules file from
const RULES_URL = process.env.RULES_URL || 'https://raw.githubusercontent.com/z354prance/PayDar/main/public/tax-rules.json';
const RULES_FILE = path.join(DATA_DIR, 'tax-rules.json');

fs.mkdirSync(DATA_DIR, { recursive: true });

const EMPTY = { rev: 0, goal: 0, tx: [], bucket: [], bills: [] };
function load() {
  try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch { return { ...EMPTY }; }
}
function save(state) {
  // write to a temp file then rename, so a crash never leaves half a file
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, DATA_FILE);
  // keep one daily backup
  const day = new Date().toISOString().slice(0, 10);
  const bak = path.join(DATA_DIR, `backup-${day}.json`);
  if (!fs.existsSync(bak)) fs.copyFileSync(DATA_FILE, bak);
}
let state = load();

function safeEqual(a, b) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function authed(req) {
  if (!PASS) return true;
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return false;
  const [u, ...p] = Buffer.from(h.slice(6), 'base64').toString().split(':');
  return safeEqual(u, USER || u) && safeEqual(p.join(':'), PASS);
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };

function send(res, code, body, type = 'application/json') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function valid(s) {
  return s && typeof s === 'object' && Array.isArray(s.tx) && Array.isArray(s.bucket) && Array.isArray(s.bills);
}

const server = http.createServer((req, res) => {
  if (!authed(req)) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="PayDar"' });
    return res.end('Login required');
  }
  const url = new URL(req.url, 'http://x');

  if (url.pathname === '/api/state') {
    if (req.method === 'GET') return send(res, 200, state);
    if (req.method === 'PUT') {
      let body = '';
      req.on('data', c => { body += c; if (body.length > 5e6) req.destroy(); });
      req.on('end', () => {
        let next;
        try { next = JSON.parse(body); } catch { return send(res, 400, { error: 'bad json' }); }
        if (!valid(next)) return send(res, 400, { error: 'bad state' });
        // another device saved first: hand back the newer copy instead of overwriting it
        if (next.rev !== state.rev) return send(res, 409, state);
        next.rev = state.rev + 1;
        state = next;
        try { save(state); } catch (e) { return send(res, 500, { error: 'could not write data' }); }
        send(res, 200, { rev: state.rev });
      });
      return;
    }
    return send(res, 405, { error: 'method' });
  }

  // tax rules: the newer of the copy shipped with the app and one fetched with "Update tax rules"
  if (url.pathname === '/api/tax-rules' && req.method === 'GET') {
    const read = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
    const a = read(path.join(PUBLIC, 'tax-rules.json')), b = read(RULES_FILE);
    return send(res, 200, b && (!a || String(b.version) > String(a.version)) ? b : a || {});
  }
  if (url.pathname === '/api/tax-rules/update' && req.method === 'POST') {
    fetch(RULES_URL, { signal: AbortSignal.timeout(15000) })
      .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(j => {
        if (!j || typeof j !== 'object' || !j.years || !j.version) throw new Error('not a rules file');
        fs.writeFileSync(RULES_FILE, JSON.stringify(j, null, 1));
        send(res, 200, { ok: true, version: j.version, years: Object.keys(j.years) });
      })
      .catch(e => send(res, 502, { error: 'Could not get rules: ' + e.message }));
    return;
  }

  if (url.pathname === '/api/export') {
    res.writeHead(200, { 'Content-Type': 'application/json',
      'Content-Disposition': `attachment; filename="paydar-${new Date().toISOString().slice(0, 10)}.json"` });
    return res.end(JSON.stringify(state, null, 2));
  }

  // static files
  let file = path.normalize(path.join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname));
  if (!file.startsWith(PUBLIC)) return send(res, 403, 'no', 'text/plain');
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, 'not found', 'text/plain');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    res.end(buf);
  });
});

server.listen(PORT, () => {
  console.log(`PayDar running on http://localhost:${PORT}  (data: ${DATA_FILE})`);
  if (!PASS) console.log('Tip: set APP_PASSWORD to require a login.');
});
