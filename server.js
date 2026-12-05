// PayDar: a small self-hosted budget app. No dependencies: just Node 18+.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = parseInt(process.env.PORT || '8080', 10);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUBLIC = path.join(__dirname, 'public');
// where "Update tax rules" fetches the latest rules file from
const RULES_URL = process.env.RULES_URL || 'https://raw.githubusercontent.com/z354prance/paydar/main/public/tax-rules.json';
const RULES_FILE = path.join(DATA_DIR, 'tax-rules.json');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const SESSION_DAYS = parseInt(process.env.SESSION_DAYS || '90', 10);
// Secure cookies: on by default behind an HTTPS proxy (X-Forwarded-Proto: https); COOKIE_SECURE=1 forces it
const COOKIE_SECURE = process.env.COOKIE_SECURE === '1';

fs.mkdirSync(DATA_DIR, { recursive: true });

/* ---------- small file helpers ---------- */
const readJSON = (f, fallback) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fallback; } };
function writeJSON(f, obj) {
  // write to a temp file then rename, so a crash never leaves half a file
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = f + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj));
  fs.renameSync(tmp, f);
}

/* ---------- users and passwords ---------- */
let users = readJSON(USERS_FILE, { users: [] }).users;
const saveUsers = () => writeJSON(USERS_FILE, { users });
function hashPassword(pw, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return { salt, hash };
}
function checkPassword(u, pw) {
  const { hash } = hashPassword(pw, u.salt);
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(u.hash, 'hex'));
}
const findUser = name => users.find(u => u.name.toLowerCase() === String(name || '').trim().toLowerCase());
const publicUser = u => ({ id: u.id, name: u.name, admin: !!u.admin, created: u.created });
const userDir = id => path.join(DATA_DIR, 'users', id);
function validName(n) { return typeof n === 'string' && /^[\p{L}\p{N} ._@-]{1,40}$/u.test(n.trim()); }
function validPassword(p) { return typeof p === 'string' && p.length >= 8 && p.length <= 200; }
function createUser(name, password, admin) {
  const u = { id: crypto.randomBytes(8).toString('hex'), name: name.trim(), admin: !!admin, created: new Date().toISOString(), ...hashPassword(password) };
  users.push(u); saveUsers();
  fs.mkdirSync(userDir(u.id), { recursive: true });
  return u;
}

/* ---------- sessions (stored hashed, so a copy of the file can't be used to sign in) ---------- */
let sessions = readJSON(SESSIONS_FILE, {});
const tokenKey = t => crypto.createHash('sha256').update(t).digest('hex');
function newSession(uid) {
  const t = crypto.randomBytes(32).toString('hex');
  sessions[tokenKey(t)] = { uid, exp: Date.now() + SESSION_DAYS * 864e5 };
  writeJSON(SESSIONS_FILE, sessions);
  return t;
}
function sessionUser(req) {
  const m = /(?:^|;\s*)pd_session=([a-f0-9]{64})/.exec(req.headers.cookie || '');
  if (!m) return null;
  const s = sessions[tokenKey(m[1])];
  if (!s || s.exp < Date.now()) return null;
  return users.find(u => u.id === s.uid) || null;
}
function endSessions(pred) {
  for (const [k, s] of Object.entries(sessions)) if (pred(s)) delete sessions[k];
  writeJSON(SESSIONS_FILE, sessions);
}
// tidy expired sessions once a day
setInterval(() => endSessions(s => s.exp < Date.now()), 864e5).unref();
const isHttps = req => COOKIE_SECURE || req.headers['x-forwarded-proto'] === 'https';
const cookie = (req, t, maxAge) => `pd_session=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`;

/* ---------- too many wrong passwords: slow down that address ---------- */
const fails = new Map();
const ipOf = req => (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '?';
function blocked(req) {
  const f = fails.get(ipOf(req));
  return f && f.n >= 10 && Date.now() - f.t < 15 * 60e3;
}
function failed(req) {
  const k = ipOf(req), f = fails.get(k);
  fails.set(k, f && Date.now() - f.t < 15 * 60e3 ? { n: f.n + 1, t: Date.now() } : { n: 1, t: Date.now() });
}

/* ---------- first run ---------- */
// The first account needs a setup code from the server's log, so nobody else can claim the admin account first.
let SETUP_CODE = (process.env.SETUP_CODE || '').toUpperCase() || crypto.randomBytes(4).toString('hex').toUpperCase();
function firstRun() {
  if (users.length) return;
  const legacy = path.join(DATA_DIR, 'state.json');
  // older installs used APP_USER / APP_PASSWORD: turn them into the admin login
  if (process.env.APP_PASSWORD && validPassword(process.env.APP_PASSWORD)) {
    const u = createUser(validName(process.env.APP_USER || '') ? process.env.APP_USER : 'admin', process.env.APP_PASSWORD, true);
    console.log(`Created admin account "${u.name}" from APP_USER / APP_PASSWORD.`);
    adoptLegacy(u);
    return;
  }
  console.log(`\n  First run: open PayDar and create your account with setup code  ${SETUP_CODE}\n`);
  if (fs.existsSync(legacy)) console.log('  Your existing data will become that account\'s budget.\n');
}
// data from before accounts existed belongs to the first admin
function adoptLegacy(u) {
  const legacy = path.join(DATA_DIR, 'state.json');
  if (!fs.existsSync(legacy)) return;
  fs.mkdirSync(userDir(u.id), { recursive: true });
  fs.renameSync(legacy, path.join(userDir(u.id), 'state.json'));
  for (const f of fs.readdirSync(DATA_DIR)) if (/^backup-\d{4}-\d\d-\d\d\.json$/.test(f)) fs.renameSync(path.join(DATA_DIR, f), path.join(userDir(u.id), f));
  console.log(`Moved existing data to ${u.name}'s account.`);
}
firstRun();

/* ---------- each user's budget ---------- */
const EMPTY = { rev: 0, goal: 0, tx: [], bucket: [], bills: [] };
const states = new Map();
function loadState(uid) {
  if (!states.has(uid)) states.set(uid, readJSON(path.join(userDir(uid), 'state.json'), { ...EMPTY }));
  return states.get(uid);
}
function saveState(uid, st) {
  const f = path.join(userDir(uid), 'state.json');
  writeJSON(f, st);
  states.set(uid, st);
  // keep one backup per day
  const bak = path.join(userDir(uid), `backup-${new Date().toISOString().slice(0, 10)}.json`);
  if (!fs.existsSync(bak)) fs.copyFileSync(f, bak);
}
const valid = s => s && typeof s === 'object' && Array.isArray(s.tx) && Array.isArray(s.bucket) && Array.isArray(s.bills);

/* ---------- tax rules: shipped copy, plus newer ones fetched from the repo ---------- */
function currentRules() {
  const a = readJSON(path.join(PUBLIC, 'tax-rules.json'), null), b = readJSON(RULES_FILE, null);
  return b && (!a || String(b.version) > String(a.version)) ? b : a || {};
}
// SimpleFIN links must be https (plain http only for local testing with BANK_ALLOW_HTTP=1)
function okBankUrl(u) { try { const x = new URL(u); return x.protocol === 'https:' || (process.env.BANK_ALLOW_HTTP === '1' && x.protocol === 'http:'); } catch { return false; } }
async function bankGet(access, params) {
  const u = new URL(access.replace(/\/$/, '') + '/accounts');
  const auth = 'Basic ' + Buffer.from(decodeURIComponent(u.username) + ':' + decodeURIComponent(u.password)).toString('base64');
  u.username = ''; u.password = '';
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const r = await fetch(u, { headers: { Authorization: auth }, signal: AbortSignal.timeout(30000) });
  if (r.status === 403) throw new Error('SimpleFIN says this connection is no longer allowed. Reconnect it in Settings.');
  if (!r.ok) throw new Error('SimpleFIN answered ' + r.status);
  return r.json();
}
async function fetchRules() {
  const r = await fetch(RULES_URL, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  if (!j || typeof j !== 'object' || !j.years || !j.version) throw new Error('not a rules file');
  if (String(j.version) > String(currentRules().version || '')) writeJSON(RULES_FILE, j);
  return j;
}
// Each December, look for next year's rules (still missing in January? keep looking). Once a day
// until they arrive, then nothing until next December. RULES_AUTO=0 turns this off.
async function yearlyRulesCheck() {
  if (process.env.RULES_AUTO === '0') return;
  const now = new Date(), m = now.getMonth(), y = now.getFullYear();
  const want = m === 11 ? y + 1 : m === 0 ? y : null;
  if (!want || currentRules().years?.[want]) return;
  try {
    const j = await fetchRules();
    console.log(j.years?.[want] ? `Tax rules for ${want} downloaded (version ${j.version}).` : `Tax rules for ${want} aren't in the repo yet; will check again tomorrow.`);
  } catch (e) { console.log(`Couldn't check for ${want} tax rules: ${e.message}`); }
}
setTimeout(yearlyRulesCheck, 5000).unref();
setInterval(yearlyRulesCheck, 864e5).unref();

/* ---------- HTTP ---------- */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
const SECURITY = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' };
function send(res, code, body, type = 'application/json', extra = {}) {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', ...SECURITY, ...extra });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function readBody(req, limit = 5e6) {
  return new Promise((ok, bad) => {
    let body = '';
    req.on('data', c => { body += c; if (body.length > limit) { bad(new Error('too big')); req.destroy(); } });
    req.on('end', () => { try { ok(body ? JSON.parse(body) : {}); } catch { bad(new Error('bad json')); } });
    req.on('error', bad);
  });
}

async function api(req, res, url) {
  const p = url.pathname, m = req.method;
  // changes must come from the app itself: a custom header other sites can't send without asking first
  if (m !== 'GET' && req.headers['x-paydar'] !== '1') return send(res, 403, { error: 'missing app header' });

  /* sign-in */
  if (p === '/api/auth/status') {
    const u = sessionUser(req);
    return send(res, 200, { user: u ? publicUser(u) : null, needsSetup: !users.length });
  }
  if (p === '/api/auth/setup' && m === 'POST') {
    if (users.length) return send(res, 409, { error: 'Already set up. Sign in instead.' });
    if (blocked(req)) return send(res, 429, { error: 'Too many tries. Wait 15 minutes.' });
    const b = await readBody(req, 1e4);
    if (String(b.code || '').trim().toUpperCase() !== SETUP_CODE) { failed(req); return send(res, 403, { error: 'That setup code isn’t right. It’s in the server log.' }); }
    if (!validName(b.name)) return send(res, 400, { error: 'Pick a username (letters, numbers, spaces, . _ @ -).' });
    if (!validPassword(b.password)) return send(res, 400, { error: 'Use a password of at least 8 characters.' });
    const u = createUser(b.name, b.password, true);
    adoptLegacy(u);
    return send(res, 200, { user: publicUser(u) }, 'application/json', { 'Set-Cookie': cookie(req, newSession(u.id), SESSION_DAYS * 86400) });
  }
  if (p === '/api/auth/login' && m === 'POST') {
    if (blocked(req)) return send(res, 429, { error: 'Too many wrong passwords. Wait 15 minutes and try again.' });
    const b = await readBody(req, 1e4), u = findUser(b.name);
    // check a password even for unknown names, so timing doesn't reveal which names exist
    const ok = u ? checkPassword(u, String(b.password || '')) : (hashPassword(String(b.password || '')), false);
    if (!ok) { failed(req); return send(res, 401, { error: 'Wrong username or password.' }); }
    fails.delete(ipOf(req));
    return send(res, 200, { user: publicUser(u) }, 'application/json', { 'Set-Cookie': cookie(req, newSession(u.id), SESSION_DAYS * 86400) });
  }
  if (p === '/api/auth/logout' && m === 'POST') {
    const mm = /(?:^|;\s*)pd_session=([a-f0-9]{64})/.exec(req.headers.cookie || '');
    if (mm) { delete sessions[tokenKey(mm[1])]; writeJSON(SESSIONS_FILE, sessions); }
    return send(res, 200, { ok: true }, 'application/json', { 'Set-Cookie': cookie(req, '', 0) });
  }

  // everything below needs a signed-in user
  const me = sessionUser(req);
  if (!me) return send(res, 401, { error: 'Sign in first.' });

  if (p === '/api/auth/password' && m === 'POST') {
    const b = await readBody(req, 1e4);
    if (!checkPassword(me, String(b.current || ''))) { failed(req); return send(res, 403, { error: 'Your current password isn’t right.' }); }
    if (!validPassword(b.next)) return send(res, 400, { error: 'Use a new password of at least 8 characters.' });
    Object.assign(me, hashPassword(b.next)); saveUsers();
    // sign out everywhere else
    const mm = /(?:^|;\s*)pd_session=([a-f0-9]{64})/.exec(req.headers.cookie || ''), keep = mm && tokenKey(mm[1]);
    for (const [k, s] of Object.entries(sessions)) if (s.uid === me.id && k !== keep) delete sessions[k];
    writeJSON(SESSIONS_FILE, sessions);
    return send(res, 200, { ok: true });
  }

  /* people (admin only) */
  if (p === '/api/users') {
    if (!me.admin) return send(res, 403, { error: 'Only an admin can manage people.' });
    if (m === 'GET') return send(res, 200, { users: users.map(publicUser) });
    if (m === 'POST') {
      const b = await readBody(req, 1e4);
      if (!validName(b.name)) return send(res, 400, { error: 'Pick a username (letters, numbers, spaces, . _ @ -).' });
      if (findUser(b.name)) return send(res, 409, { error: 'That username is taken.' });
      if (!validPassword(b.password)) return send(res, 400, { error: 'Use a password of at least 8 characters.' });
      return send(res, 200, { user: publicUser(createUser(b.name, b.password, !!b.admin)) });
    }
  }
  const um = /^\/api\/users\/([a-f0-9]{16})(\/password)?$/.exec(p);
  if (um) {
    if (!me.admin) return send(res, 403, { error: 'Only an admin can manage people.' });
    const u = users.find(x => x.id === um[1]);
    if (!u) return send(res, 404, { error: 'No such person.' });
    if (um[2] && m === 'POST') {
      const b = await readBody(req, 1e4);
      if (!validPassword(b.password)) return send(res, 400, { error: 'Use a password of at least 8 characters.' });
      Object.assign(u, hashPassword(b.password)); saveUsers(); endSessions(s => s.uid === u.id);
      return send(res, 200, { ok: true });
    }
    if (!um[2] && m === 'DELETE') {
      if (u.id === me.id) return send(res, 400, { error: 'You can’t remove yourself.' });
      users = users.filter(x => x !== u); saveUsers(); endSessions(s => s.uid === u.id); states.delete(u.id);
      // keep their data, renamed, in case it was a mistake
      if (fs.existsSync(userDir(u.id))) fs.renameSync(userDir(u.id), userDir(u.id) + '.removed-' + Date.now());
      return send(res, 200, { ok: true });
    }
  }

  /* the budget */
  if (p === '/api/state') {
    const state = loadState(me.id);
    if (m === 'GET') return send(res, 200, state);
    if (m === 'PUT') {
      const next = await readBody(req);
      if (!valid(next)) return send(res, 400, { error: 'bad state' });
      // another device saved first: hand back the newer copy instead of overwriting it
      if (next.rev !== state.rev) return send(res, 409, state);
      next.rev = state.rev + 1;
      try { saveState(me.id, next); } catch { return send(res, 500, { error: 'could not write data' }); }
      return send(res, 200, { rev: next.rev });
    }
  }
  if (p === '/api/export') {
    return send(res, 200, JSON.stringify(loadState(me.id), null, 2), 'application/json',
      { 'Content-Disposition': `attachment; filename="paydar-${new Date().toISOString().slice(0, 10)}.json"` });
  }

  /* bank feed (SimpleFIN Bridge, read-only). The access link is a secret: it stays in this
     user's folder on the server and is never sent to the browser. */
  if (p.startsWith('/api/bank')) {
    const f = path.join(userDir(me.id), 'bank.json'), bank = readJSON(f, null);
    if (p === '/api/bank' && m === 'GET') return send(res, 200, { connected: !!bank, since: bank?.since || null, lastSync: bank?.lastSync || null });
    if (p === '/api/bank' && m === 'DELETE') { try { fs.unlinkSync(f); } catch {} return send(res, 200, { ok: true }); }
    if (p === '/api/bank/connect' && m === 'POST') {
      const b = await readBody(req, 1e4);
      let claim;
      try { claim = Buffer.from(String(b.token || '').trim(), 'base64').toString('utf8').trim(); new URL(claim); } catch { return send(res, 400, { error: 'That doesn’t look like a SimpleFIN setup token.' }); }
      if (!okBankUrl(claim)) return send(res, 400, { error: 'That doesn’t look like a SimpleFIN setup token.' });
      try {
        const r = await fetch(claim, { method: 'POST', headers: { 'Content-Length': '0' }, signal: AbortSignal.timeout(20000) });
        const access = (await r.text()).trim();
        if (!r.ok || !okBankUrl(access)) return send(res, 400, { error: r.status === 403 ? 'That setup token was already used. Make a new one in SimpleFIN Bridge.' : 'SimpleFIN didn’t accept that token.' });
        writeJSON(f, { access, since: new Date().toISOString() }); fs.chmodSync(f, 0o600);
        return send(res, 200, { ok: true });
      } catch (e) { return send(res, 502, { error: 'Couldn’t reach SimpleFIN: ' + e.message }); }
    }
    if (p === '/api/bank/accounts' && m === 'GET') {
      if (!bank) return send(res, 400, { error: 'Not connected' });
      const days = Math.min(90, Math.max(1, parseInt(url.searchParams.get('days') || '30', 10) || 30));
      try {
        const d = await bankGet(bank.access, { 'start-date': Math.floor(Date.now() / 1000) - days * 86400, version: '2' });
        bank.lastSync = new Date().toISOString(); writeJSON(f, bank);
        // only what the app needs; amounts in cents, dates as YYYY-MM-DD (local)
        const day = t => { const x = new Date(t * 1000); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
        const cents = v => Math.round(parseFloat(v) * 100);
        const orgs = Object.fromEntries((d.connections || []).map(c => [c.conn_id, c.name]));
        return send(res, 200, {
          errors: (d.errlist || []).map(e => e.msg).concat(d.errors || []).slice(0, 5),
          accounts: (d.accounts || []).map(a => ({ id: String(a.id), name: String(a.name || ''), org: a.org?.name || orgs[a.conn_id] || '',
            balance: cents(a.balance), balanceDate: a['balance-date'] ? day(a['balance-date']) : null,
            tx: (a.transactions || []).filter(t => !t.pending && t.posted).map(t => ({ id: String(t.id), date: day(t.transacted_at || t.posted), amt: cents(t.amount), desc: String(t.payee || t.description || '').trim() })) }))
        });
      } catch (e) { return send(res, 502, { error: e.message }); }
    }
  }

  /* tax rules (shared): the newer of the copy shipped with the app and one fetched with "Update tax rules" */
  if (p === '/api/tax-rules' && m === 'GET') return send(res, 200, currentRules());
  if (p === '/api/tax-rules/update' && m === 'POST') {
    try {
      await fetchRules();
      const c = currentRules();
      return send(res, 200, { ok: true, version: c.version, years: Object.keys(c.years || {}) });
    } catch (e) { return send(res, 502, { error: 'Could not get rules: ' + e.message }); }
  }
  return send(res, 404, { error: 'not found' });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname.startsWith('/api/')) {
    return api(req, res, url).catch(e => { if (!res.headersSent) send(res, e.message === 'bad json' ? 400 : 500, { error: e.message }); });
  }
  // the app's files hold no personal data; the app sends you to sign in when the API says so
  let file = path.normalize(path.join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname));
  if (!file.startsWith(PUBLIC)) return send(res, 403, 'no', 'text/plain');
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, 'not found', 'text/plain');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...SECURITY });
    res.end(buf);
  });
});

server.listen(PORT, () => {
  console.log(`PayDar running on http://localhost:${PORT}  (data: ${DATA_DIR})`);
  if (users.length) console.log(`${users.length} account${users.length > 1 ? 's' : ''}.`);
});
