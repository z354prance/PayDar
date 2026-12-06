'use strict';
{
const DEFAULT_CATS = [['Food','#e9734a'],['Coffee','#9a6a4b'],['Groceries','#3f9a59'],['Gas','#3f7fd1'],['Shopping','#b95ad6'],['Fun','#e0a020'],['Health','#d6456a'],['Bills','#6b6fd8'],['Other','#8a8a8a']].map(([name, color]) => ({ name, color }));
const PALETTE = ['#e9734a','#9a6a4b','#3f9a59','#3f7fd1','#b95ad6','#e0a020','#d6456a','#6b6fd8','#1f9e9a','#c0582f','#5b7d2a','#8a8a8a'];
const catColor = n => (S.cats || DEFAULT_CATS).find(c => c.name === n)?.color || '#8a8a8a';
const spendCats = () => (S.cats || DEFAULT_CATS).filter(c => c.name !== 'Bills').map(c => c.name);
const ACCT_TYPES = { checking: 'Checking', savings: 'Savings', cash: 'Cash', credit: 'Credit card', loan: 'Loan' };
const isDebt = a => a && (a.type === 'credit' || a.type === 'loan');
// spending can come out of checking, cash or a credit card; money can only go into checking, savings or cash
const canPayWith = a => !a.archived && (a.type === 'checking' || a.type === 'cash' || a.type === 'credit');
const canReceive = a => !a.archived && (a.type === 'checking' || a.type === 'savings' || a.type === 'cash');
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = c => (c < 0 ? '-' : '') + '$' + (Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const toC = v => { const n = parseFloat(String(v).replace(/[$,\s]/g, '')); return isFinite(n) && n > 0 ? Math.round(n * 100) : 0; };
const pad = n => String(n).padStart(2, '0');
const dstr = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const today = () => dstr(new Date());
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const roundUp = c => (100 - c % 100) % 100;          // to the next whole dollar
const short = d => new Date(d + 'T12:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
// each person's offline copy is kept separately on a shared device
let CACHE = 'paydar.cache.v1.' + (localStorage.getItem('paydar.user') || 'none');
// every call to the server: the app header, and back to sign-in when the session has ended
async function api(url, opts = {}) {
  const r = await fetch(url, { cache: 'no-store', ...opts, headers: { 'X-PayDar': '1', ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) } });
  if (r.status === 401) { location.replace('login.html'); throw new Error('signed out'); }
  return r;
}
let ME = null;

/* ---------- state + sync ---------- */
let S = { rev: 0, goal: 0, tx: [], bucket: [], bills: [] };
// Fill in anything an older copy of the data is missing (accounts, categories, settings).
function migrate(s) {
  if (!Array.isArray(s.accounts) || !s.accounts.length) s.accounts = [
    { id: 'chk', name: 'Checking', type: 'checking', start: 0, primary: true },
    { id: 'sav', name: 'Savings', type: 'savings', start: 0 }];
  if (!s.accounts.some(a => a.primary)) (s.accounts.find(a => a.type === 'checking') || s.accounts[0]).primary = true;
  if (!Array.isArray(s.cats) || !s.cats.length) s.cats = DEFAULT_CATS.map(c => ({ ...c }));
  if (s.cushion == null) s.cushion = 0;
  s.tx ||= []; s.bucket ||= []; s.bills ||= [];
  return s;
}
try { const c = JSON.parse(localStorage.getItem(CACHE) || (localStorage.getItem('paydar.user') ? null : localStorage.getItem('paydar.cache.v1')) || 'null'); if (c && Array.isArray(c.tx)) S = c; } catch {}
migrate(S);
let pending = [];          // actions not yet confirmed by the server (replayed on conflict)
let saving = false, undoSnap = null;

function setSync(t) { $('sync').textContent = t; const p = $('syncPill'); if (p) { p.classList.toggle('off', !!t); p.lastElementChild.textContent = t ? 'Offline' : 'Synced'; } }
function cache() { try { localStorage.setItem(CACHE, JSON.stringify(S)); } catch {} }

async function pull() {
  try {
    if (!ME) {
      const st = await (await api('api/auth/status')).json();
      if (!st.user) return location.replace('login.html');
      ME = st.user;
      // a different person signed in on this device: don't show the last person's cached budget
      if (localStorage.getItem('paydar.user') !== ME.id) { try { localStorage.setItem('paydar.user', ME.id); } catch {} CACHE = 'paydar.cache.v1.' + ME.id; pending = []; }
    }
    const r = await api('api/state');
    if (!r.ok) throw 0;
    const srv = await r.json();
    S = migrate(srv); pending.forEach(f => f(S)); cache(); render(); setSync('');
    if (ME) { renderMore(); document.body.classList.toggle('is-admin', !!ME.admin); }
    if (pending.length) push();
    runAutopay();
    bankAuto();
  } catch { setSync('Offline'); }
}
async function push() {
  if (saving || !pending.length) return;
  saving = true;
  const sent = pending.length;
  try {
    const r = await api('api/state', { method: 'PUT', body: JSON.stringify(S) });
    if (r.status === 409) {               // another device saved first: take theirs, redo ours on top
      const srv = await r.json(); S = migrate(srv); pending.forEach(f => f(S)); cache(); render();
      saving = false; return push();
    }
    if (!r.ok) throw 0;
    S.rev = (await r.json()).rev; pending.splice(0, sent); cache(); setSync('');
  } catch { setSync('Offline · will sync'); }
  saving = false;
  if (pending.length) setTimeout(push, 300);
}
// Every change goes through act(): it runs now, and again on top of fresh data if there was a conflict.
function act(fn, msg) {
  undoSnap = JSON.stringify({ goal: S.goal, tx: S.tx, bucket: S.bucket, bills: S.bills, accounts: S.accounts, cats: S.cats, cushion: S.cushion, debts: S.debts, tax: S.tax });
  fn(S); pending.push(fn); cache(); render(); push();
  if (msg) toast(msg);
}
$('undo').onclick = () => {
  if (!undoSnap) return;
  const snap = JSON.parse(undoSnap); undoSnap = null; $('toast').hidden = true;
  const fn = s => Object.assign(s, snap);
  fn(S); pending.push(fn); cache(); render(); push();
};
function toast(m) { $('toastTxt').textContent = m; $('toast').hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => $('toast').hidden = true, 5000); }

/* ---------- money math ---------- */
// Money moves between accounts. Every transaction is one or two (account, +/- cents) moves.
const primary = () => S.accounts.find(a => a.primary) || S.accounts[0];
const savingsAcct = () => S.accounts.find(a => a.type === 'savings') || primary();
function moves(x) {
  const p = primary().id, sv = savingsAcct().id;
  if (x.type === 'inc') return [[x.acct || p, x.amt]];
  if (x.type === 'exp') return [[x.acct || p, -x.amt]];
  if (x.type === 'xfer') return [[x.from, -x.amt], [x.to, x.amt]];
  if (x.type === 'save') return [[p, -x.amt], [sv, x.amt]];      // older data
  if (x.type === 'wd') return [[sv, -x.amt], [p, x.amt]];
  return [];
}
// Balance of each account. Cards and loans count what you owe as a negative.
function balances() {
  const b = {};
  for (const a of S.accounts) b[a.id] = isDebt(a) ? -(a.start || 0) : (a.start || 0);
  for (const x of S.tx) for (const [id, d] of moves(x)) if (id in b) b[id] += d;
  return b;
}
const owed = (a, b = balances()) => -(b[a.id] || 0);
function totals() {
  const b = balances(), bucket = S.bucket.reduce((a, x) => a + x.amt, 0);
  const sav = S.accounts.filter(a => a.type === 'savings').reduce((t, a) => t + b[a.id], 0);
  const debt = S.accounts.filter(isDebt).reduce((t, a) => t + Math.max(0, -b[a.id]), 0);
  return { bal: b[primary().id] - bucket, sav, bucket, debt, b };   // bucket money is held out of the balance
}
/* ---------- bills & paychecks ---------- */
// item: {id, kind:'bill'|'income', name, amt, freq, next:'YYYY-MM-DD', anchor:day, auto, done, history:[{due,date,amt,tx,skipped}]}
const FREQ_PER_MONTH = { week: 52 / 12, '2week': 26 / 12, month: 1, quarter: 1 / 3, year: 1 / 12 };
const FREQ = { once: 'One time', week: 'Weekly', '2week': 'Every 2 weeks', month: 'Monthly', quarter: 'Every 3 months', year: 'Yearly' };
const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
function advance(x, from) {
  const d = parse(from);
  if (x.freq === 'once') return null;
  if (x.freq === 'week') d.setDate(d.getDate() + 7);
  else if (x.freq === '2week') d.setDate(d.getDate() + 14);
  else {
    const k = x.freq === 'quarter' ? 3 : x.freq === 'year' ? 12 : 1;
    const y = d.getFullYear(), m = d.getMonth() + k, last = new Date(y, m + 1, 0).getDate();
    return dstr(new Date(y, m, Math.min(x.anchor || d.getDate(), last)));   // the 31st stays the 31st (or month end)
  }
  return dstr(d);
}
const daysFrom = s => Math.round((parse(s) - parse(today())) / 864e5);
const dueTxt = d => d < 0 ? `${-d} day${d < -1 ? 's' : ''} overdue` : d === 0 ? 'Due today' : d === 1 ? 'Tomorrow' : `In ${d} days`;
const items = () => (S.bills || []).filter(x => !x.done && x.next);

// Every bill and paycheck due in the next `days`, oldest first, with your balance after each one.
function timeline(days = 30) {
  const end = dstr(new Date(Date.now() + days * 864e5)), ev = [];
  for (const x of items()) {
    let due = x.next, n = 0;
    if (x.acct && x.acct !== primary().id) continue;          // only money moving through the main account
    while (due && due <= end && (!x.end || due <= x.end) && n++ < 60) { ev.push({ x, due }); due = advance(x, due); }
  }
  ev.sort((a, b) => a.due.localeCompare(b.due) || (a.x.kind === 'bill' ? -1 : 1));   // bills before pay on the same day
  let run = totals().bal, low = run, lowAt = today();
  for (const e of ev) {
    run += e.x.kind === 'income' ? e.x.amt : -e.x.amt;
    e.after = run; e.days = daysFrom(e.due);
    if (run < low) { low = run; lowAt = e.due; }
  }
  return { ev, low, lowAt, end: run };
}

// Safe to spend, the Neko way: the lowest your main balance gets from a day forward (next 60 days),
// counting every bill and paycheck. Spend more than this on that day and some bill comes up short.
const SAFE_DAYS = 60;
function safeFrom(day = today()) {
  const tl = timeline(daysFrom(day) + SAFE_DAYS);
  const before = tl.ev.filter(e => e.due < day), from = tl.ev.filter(e => e.due >= day && daysFrom(e.due) <= daysFrom(day) + SAFE_DAYS);
  let amt = before.length ? before[before.length - 1].after : totals().bal, at = day;
  for (const e of from) if (e.after < amt) { amt = e.after; at = e.due; }
  return { amt, at };
}
// When did the user last set this account's balance by hand? Bills due before then are already in it.
function balSetOn(id) {
  const a = S.accounts.find(z => z.id === id); if (!a) return '';
  return [a.setOn || '', ...(a.adj || []).map(j => j.date)].sort().pop() || '';
}

// Pay periods: only income marked "counts as a paycheck" starts a new period.
const isPay = x => x.kind === 'income' && x.paycheck !== false;
function periods() {
  const tl = timeline(120), t = today();
  const pays = [...new Set(tl.ev.filter(e => isPay(e.x) && e.due > t).map(e => e.due))].sort();
  if (!pays.length) return null;
  const out = [];
  for (let i = 0; i < pays.length; i++) {
    const start = i ? pays[i - 1] : null, end = pays[i];
    const ev = tl.ev.filter(e => e.due < end && (start === null || e.due >= start));
    const before = start === null ? [] : tl.ev.filter(e => e.due < start);
    const startBal = before.length ? before[before.length - 1].after : totals().bal;
    const bills = ev.filter(e => e.x.kind === 'bill');
    const payIn = ev.filter(e => isPay(e.x) && e.due === start).reduce((a, e) => a + e.x.amt, 0);
    out.push({ start, end, ev, startBal, payIn, billTotal: bills.reduce((a, e) => a + e.x.amt, 0),
      left: ev.length ? ev[ev.length - 1].after : startBal,
      other: ev.filter(e => e.x.kind === 'income' && !(isPay(e.x) && e.due === start)).reduce((a, e) => a + e.x.amt, 0), nextPay: tl.ev.filter(e => isPay(e.x) && e.due === end) });
  }
  return out;
}

// Record a payment (or paycheck) for the item's current due date, then move it to the next one.
function settle(s, id, due, amt, ids) {
  const x = s.bills.find(z => z.id === id);
  if (!x || x.next !== due) return;          // already handled on another device
  const from = x.acct || primary().id, base = { id: ids.tx, ts: Date.now(), amt, note: x.name, date: ids.date || today(), bill: id, due };
  // a bill linked to a card or loan is a payment: money moves from checking to that debt
  const tx = x.kind === 'income' ? { ...base, type: 'inc', cat: 'Income', acct: from }
    : x.debt && s.accounts.some(a => a.id === x.debt) ? { ...base, type: 'xfer', from, to: x.debt, cat: x.cat || 'Bills' }
    : { ...base, type: 'exp', cat: x.cat || 'Bills', acct: from };
  s.tx.push(tx);
  if (x.kind !== 'income' && roundUp(amt)) s.bucket.push({ id: ids.b, tx: ids.tx, amt: roundUp(amt) });
  x.history = (x.history || []).concat({ due, date: tx.date, amt, tx: ids.tx });
  x.next = advance(x, due); if (!x.next || (x.end && x.next > x.end)) x.done = true;
  if (tx.type === 'xfer') checkPaidOff(s, x.debt, tx.date);
}
// what's still owed on a card or loan, worked out from a state object
function owedIn(s, id) {
  const a = s.accounts.find(z => z.id === id); if (!a) return 0;
  let v = a.start || 0;
  for (const t of s.tx) if (t.type === 'xfer') { if (t.to === id) v -= t.amt; if (t.from === id) v += t.amt; }
    else if ((t.type === 'exp' || t.type === 'inc') && t.acct === id) v += t.type === 'exp' ? t.amt : -t.amt;
  return v;
}
// a loan or payment plan that reaches $0 is archived as paid off and its bill stops; cards stay open
function checkPaidOff(s, id, date) {
  const a = s.accounts.find(z => z.id === id);
  if (!a || a.type !== 'loan' || a.archived || a.needsBalance || owedIn(s, id) > 0) return;
  a.archived = true; a.paidOff = date || today();
  s.bills.forEach(b => { if (b.debt === id) b.done = true; });
}
// last payment date for a balance paid off at amt per payment (with interest if apr is set)
function payoffEnd(x, owedC, apr) {
  let left = owedC, d = x.next, n = 0, last = d;
  const r = apr ? apr / 1200 * (FREQ_PER_MONTH[x.freq] ? 1 / FREQ_PER_MONTH[x.freq] : 1) : 0;
  while (left > 0 && d && n++ < 600) { left = left * (1 + r) - x.amt; last = d; d = advance(x, d); }
  return left > 0 ? null : last;
}
function skip(s, id, due) {
  const x = s.bills.find(z => z.id === id);
  if (!x || x.next !== due) return;
  x.history = (x.history || []).concat({ due, date: today(), amt: 0, skipped: true });
  x.next = advance(x, due); if (!x.next) x.done = true;
}
// Autopay: anything switched to automatic that has come due gets recorded on its due date.
function runAutopay() {
  const t = today();
  if (!items().some(x => x.auto && x.next <= t)) return;
  act(s => {
    for (const x of s.bills) {
      let n = 0;
      while (x.auto && !x.done && x.next && x.next <= t && n++ < 60) settle(s, x.id, x.next, x.amt, { tx: uid(), b: uid(), date: x.next });
    }
  }, 'Autopay bills recorded');
}
/* ---------- learning: suggest past purchases as you type ---------- */
// Groups your past entries by name; remembers how often, the usual category and the usual account.
function learned(mode) {
  const type = mode === 'inc' ? 'inc' : 'exp', map = new Map();
  for (const x of S.tx) {
    if (x.type !== type || x.bill || !x.note) continue;
    const k = x.note.trim().toLowerCase();
    if (!k || (type === 'exp' && k === (x.cat || '').toLowerCase())) continue;   // skip unnamed entries
    let m = map.get(k);
    if (!m) map.set(k, m = { name: x.note.trim(), n: 0, last: '', cats: {}, accts: {} });
    m.n++; m.cats[x.cat] = (m.cats[x.cat] || 0) + 1;
    const ac = x.acct || primary().id; m.accts[ac] = (m.accts[ac] || 0) + 1;
    if (x.date >= m.last) { m.last = x.date; m.lastCat = x.cat; m.name = x.note.trim(); }
  }
  const top = o => Object.entries(o).sort((a, b) => b[1] - a[1])[0];
  return [...map.values()].map(m => {
    const [cat] = top(m.cats);
    // usual amount if it repeats, otherwise the most recent one
    return { name: m.name, n: m.n, last: m.last, acct: top(m.accts)[0], cat: m.cats[m.lastCat] >= m.cats[cat] ? m.lastCat : cat,
      score: m.n * 2 + Math.max(0, 30 - Math.abs(daysFrom(m.last))) / 10 };
  });
}
function suggest(mode, q) {
  const all = learned(mode), flat = t => t.toLowerCase().replace(/[^a-z0-9]/g, ''); q = q.toLowerCase();
  const fq = flat(q);
  const hit = m => { const n = m.name.toLowerCase(); return n.startsWith(q) || (fq && flat(n).startsWith(fq)) ? 2 : n.split(/[\s\-'&.]+/).some(w => w.startsWith(q)) ? 1 : 0; };
  return (q ? all.filter(hit).sort((a, b) => hit(b) - hit(a) || b.score - a.score) : all.sort((a, b) => b.score - a.score)).slice(0, 4);
}

/* ---------- render ---------- */
// How a transaction looks from the main (checking) account's point of view.
function txView(x) {
  const p = primary().id, mv = moves(x), mine = mv.find(m => m[0] === p);
  const acctName = id => S.accounts.find(a => a.id === id)?.name || '';
  if (x.type === 'exp') return { col: catColor(x.cat), label: (x.cat || '?')[0], sign: '−', where: x.acct && x.acct !== p ? acctName(x.acct) : '' };
  if (x.type === 'inc') return { col: '#148a63', label: '+', sign: '+', where: x.acct && x.acct !== p ? acctName(x.acct) : '' };
  const [from, to] = [mv[0][0], mv[1][0]];
  return { col: x.bill ? catColor(x.cat || 'Bills') : '#d8326e', label: x.bill ? (x.cat || 'B')[0] : '→', sign: mine ? (mine[1] > 0 ? '+' : '−') : '', where: `${acctName(from)} → ${acctName(to)}` };
}
function txRow(x, withDate) {
  const { col, sign, where } = txView(x);
  const ru = S.bucket.find(b => b.tx === x.id);
  const acctName = S.accounts.find(a => a.id === (x.acct || primary().id))?.name || '';
  const sub = x.type === 'xfer' ? where : [x.type === 'inc' ? 'Money in' : x.cat, acctName].filter(Boolean).join(' · ');
  return `<button class="row" data-tx="${esc(x.id)}"><span class="dot" style="background:${col}"></span>
    <span class="mid"><b>${esc(x.note || x.cat)}</b><span class="muted">${withDate ? esc(short(x.date)) + ' · ' : ''}${esc(sub)}${ru ? ' · +' + fmt(ru.amt) + ' rounded' : ''}${x.stub ? ' · stub' : ''}</span></span>
    <span class="amt money ${sign === '+' ? 'pos' : ''}">${sign}${fmt(x.amt)}</span></button>`;
}
// a bill on a date, with the balance after it
function evRow(e, withAfter = true) {
  const inc = e.x.kind === 'income';
  return `<button class="row ${inc ? 'inc' : ''}" data-bill="${esc(e.x.id)}">
    <span class="mid"><b>${esc(e.x.name)}${e.x.auto ? '<span class="tag">AUTO</span>' : ''}</b><span class="muted ${e.days < 0 ? 'late' : ''}">${esc(new Date(e.due + 'T12:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }))}${e.days < 0 ? ' · overdue' : ''}</span></span>
    <span style="text-align:right"><span class="amt money" style="display:block">${inc ? '+' : ''}${fmt(e.x.amt)}</span>${withAfter ? `<span class="after money ${e.after < 0 ? 'late' : ''}">→ ${fmt(e.after)}</span>` : ''}</span></button>`;
}
const longDay = d => new Date(d + 'T12:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const sorted = () => S.tx.slice().sort((a, b) => b.date.localeCompare(a.date) || (b.ts || 0) - (a.ts || 0));

let drawerOpen = false;
function render() {
  const T = totals(), b = balances();
  $('todayLbl').textContent = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
  $('bal').textContent = fmt(T.bal); $('balLbl').textContent = primary().name;
  const set = balSetOn(primary().id);
  $('balSet').textContent = set ? 'Set ' + longDay(set) : 'Tap to set from your bank';
  // round-ups card: always there; buttons only work with something in it
  $('bAmt').textContent = fmt(T.bucket);
  const yr = String(new Date().getFullYear()), savedYr = S.tx.filter(x => x.ru && x.date.startsWith(yr)).reduce((t, x) => t + x.amt, 0);
  $('bCount').textContent = savedYr ? `${fmt(savedYr)} saved this year` : S.bucket.length ? `from ${S.bucket.length} purchase${S.bucket.length === 1 ? '' : 's'}` : 'Purchases round up to the next dollar';
  const sv = S.accounts.find(a => a.type === 'savings' && !a.archived);
  $('ruSav').innerHTML = sv ? `Savings <b class="money">${fmt(b[sv.id]).replace(/\.00$/, '')}</b>` : '';
  $('move').disabled = $('cancel').disabled = !S.bucket.length;

  const tl = timeline(30), P = periods();
  const SF = safeFrom(), safe = SF.amt, cushion = S.cushion ?? 0;
  $('safe').textContent = fmt(safe); $('safe').style.color = safe < 0 ? 'var(--red)' : '';
  const tg = !items().length ? null : safe < 0 ? ['short', 'Short'] : safe < Math.max(cushion, 15000) ? ['tight', 'Tight'] : ['ok', '60-day cushion'];
  $('safeTag').className = 'stag ' + (tg ? tg[0] : ''); $('safeTag').textContent = tg ? tg[1] : '';
  const lowEv = tl.ev.concat(timeline(SAFE_DAYS).ev).find(e => e.due === SF.at && e.after === SF.amt);
  $('safeSub').innerHTML = !items().length ? 'Add your bills and paycheck so PayDar can plan ahead'
    : safe < 0 ? `You'll be short <b class="money">${fmt(-safe)}</b> on ${esc(longDay(SF.at))}${lowEv ? ', after ' + esc(lowEv.x.name) : ''}`
    : SF.at === today() ? 'Every bill in the next 60 days is covered'
    : `Lowest point <b class="money">${fmt(safe)}</b> on ${esc(longDay(SF.at))}${lowEv ? ', after ' + esc(lowEv.x.name) : ''}`;
  $('lowT').textContent = drawerOpen ? 'Hide ▴' : 'Chart ▾';
  $('lowBtn').setAttribute('aria-expanded', drawerOpen); $('lowBtn').hidden = !items().length;
  $('drawer').hidden = !drawerOpen || !items().length;
  if (drawerOpen && items().length) {
    const due = P ? P[0].billTotal : tl.ev.filter(e => e.x.kind === 'bill' && e.days <= 14).reduce((a, e) => a + e.x.amt, 0);
    const np = P?.[0]?.nextPay?.[0];
    const pts = [{ d: 'Now', v: T.bal }, ...timeline(21).ev.map(e => ({ d: short(e.due), v: e.after, due: e.due }))].slice(0, 8);
    const mx = Math.max(...pts.map(p => p.v), 1), mn = Math.min(0, ...pts.map(p => p.v));
    $('drawer').innerHTML = `<div class="dstats"><div><span>${P ? 'Due before payday' : 'Due, next 14 days'}</span><b class="money">${fmt(due)}</b></div>
      <div><span>Next paycheck</span><b class="money pos">${np ? '+' + fmt(np.x.amt) : 'None set'}</b></div><div><span>Low point</span><b>${esc(SF.at === today() ? 'Today' : short(SF.at))}</b></div></div>
      <div class="dlbl">Checking over the next 3 weeks</div>
      <div class="cbars">${pts.map(p => `<div class="${p.v < 0 ? 'neg' : p.due === SF.at && p.v === SF.amt ? 'lo' : ''}"><span class="v money">${fmt(p.v).replace(/\.\d\d$/, '')}</span><span class="t"><span class="f" style="height:${Math.max(6, Math.round((p.v - mn) / (mx - mn || 1) * 100))}%"></span></span><span class="d">${esc(p.d)}</span></div>`).join('')}</div>`;
  }
  renderAsk(tl);

  renderBills(tl);
  renderHist();
  renderMore();
  if (!$('v-settings').hidden) renderSettings();
  if (!$('v-debt').hidden) renderDebt();
  if (!$('v-tax').hidden) renderTax();
}
$('lowBtn').onclick = () => { drawerOpen = !drawerOpen; render(); };
// Bills past their due date that nobody marked: ask instead of guessing
function renderAsk(tl) {
  const t = today(), seen = new Set();
  const late = tl.ev.filter(e => e.due < t && e.due === e.x.next && !(e.x.snooze === t) && !seen.has(e.x.id) && seen.add(e.x.id)).slice(0, 3);
  $('ask').innerHTML = late.map(e => { const inc = e.x.kind === 'income';
    return `<div class="ask"><span class="ai" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 3"/></svg></span>
      <div><span class="ak">${inc ? 'DID IT COME IN?' : 'DID YOU PAY?'}</span><b>${esc(e.x.name)} · <span class="money">${fmt(e.x.amt)}</span></b><span class="muted">Due ${esc(longDay(e.due))}</span></div>
      <span class="ask-b"><button class="skp" data-ask="skip" data-id="${esc(e.x.id)}" data-due="${e.due}">Skip</button><button class="res" data-ask="resolve" data-id="${esc(e.x.id)}" data-due="${e.due}">Resolve</button></span></div>`; }).join('');
  $('ask').querySelectorAll('[data-ask]').forEach(b => b.onclick = () => {
    const x = S.bills.find(z => z.id === b.dataset.id), due = b.dataset.due; if (!x) return;
    if (b.dataset.ask === 'skip') return act(s => skip(s, x.id, due), `Skipped ${x.name} for ${short(due)}`);
    SHEETS.resolve(x.id, due);
  });
}
// mark a bill/paycheck paid for its due date; 'counted' = already in the balance, so move no money
function markPaid(x, due, counted, quiet) {
  const ids = { tx: uid(), b: uid(), date: due < today() ? due : today() };
  act(s => {
    if (counted) { const y = s.bills.find(z => z.id === x.id); if (!y || y.next !== due) return; y.history = (y.history || []).concat({ due, date: due, amt: y.amt, counted: true }); y.next = advance(y, due); if (!y.next || (y.end && y.next > y.end)) y.done = true; }
    else settle(s, x.id, due, x.amt, ids);
  }, quiet ? null : `${x.name} marked ${x.kind === 'income' ? 'received' : 'paid'}${counted ? ' (already in your balance)' : ''}`);
}

let billView = 'pay';
// a bill on a date inside a pay period card: tick to mark paid, tap the rest to open it
function bRow(e) {
  const inc = e.x.kind === 'income', late = e.days < 0;
  return `<div class="brow"><button class="tick" data-tick="${esc(e.x.id)}" data-due="${e.due}" aria-label="Mark ${esc(e.x.name)} ${inc ? 'received' : 'paid'}"><span></span></button>
    <button class="bmain" data-bill="${esc(e.x.id)}"><span class="mid"><b><span class="nm">${esc(e.x.name)}</span>${e.x.auto ? '<span class="atag">Autopay</span>' : ''}</b>
      <span class="muted ${late ? 'late' : ''}">${esc(longDay(e.due))}${late ? ' · overdue' : ' · ' + (FREQ[e.x.freq] || '').toLowerCase()}</span></span>
    <span class="r"><b class="money ${inc ? 'pos' : ''}">${inc ? '+' : '−'}${fmt(e.x.amt)}</b><small class="money ${e.after < 0 ? 'neg' : e.lo ? 'lo' : ''}">After ${fmt(e.after)}</small></span></button></div>`;
}
function renderBills(tl) {
  $('calBtn').setAttribute('aria-pressed', billView === 'cal'); $('bvPay').setAttribute('aria-pressed', billView !== 'cal');
  const empty = `<div class="pcard"><div class="pempty" style="border:0;text-align:center">No bills yet.<br><button class="link" data-sheet="bill">Add your first bill</button><br><button class="link" data-sheet="bill" data-mode="income">Add your paycheck</button></div></div>`;
  if (billView === 'cal') { $('billsFoot').innerHTML = ''; return renderCalendar(); }
  if (billView === 'all') {
    $('billsFoot').innerHTML = `<button class="link" data-bv="pay">‹ Back to pay periods</button>`;
    const all = (S.bills || []).filter(x => !x.done).sort((a, b) => a.kind.localeCompare(b.kind) || a.next.localeCompare(b.next));
    if (!all.length) { $('bills').innerHTML = empty; return; }
    const sec = (k, t) => { const l = all.filter(x => x.kind === k); return l.length ? `<div class="date">${t}</div><div class="list">` + l.map(x => `<button class="row ${k === 'income' ? 'inc' : ''}" data-bill="${esc(x.id)}">
        <span class="mid"><b>${esc(x.name)}${x.auto ? '<span class="tag">AUTO</span>' : ''}</b><span class="muted">${FREQ[x.freq]}${isPay(x) ? ' · paycheck' : ''} · next ${esc(short(x.next))}${x.end ? ' · ends ' + esc(short(x.end)) : ''}</span></span>
        <span class="amt money">${fmt(x.amt)}</span></button>`).join('') + '</div>' : ''; };
    $('bills').innerHTML = sec('bill', 'Bills') + sec('income', 'Income');
    return;
  }
  $('billsFoot').innerHTML = items().length ? `<button class="link" data-bv="all">All bills and income</button>` : '';
  if (!items().length) { $('bills').innerHTML = empty; return; }
  renderPay(tl);
}
// pay periods side by side: swipe on a phone, arrows on bigger screens
function renderPay(tl) {
  const P = periods(), SF = safeFrom();
  const mark = ev => ev.map(e => ({ ...e, lo: e.due === SF.at && e.after === SF.amt }));
  let cards = [];
  if (!P) {
    const ev = mark(tl.ev);
    cards.push(`<div class="pcard"><div class="ph"><span>Next 30 days</span><span class="r money ${tl.end < 0 ? 'late' : ''}">${fmt(tl.end)} left</span></div>
      ${ev.length ? ev.map(bRow).join('') : '<div class="pempty">Nothing due in the next 30 days</div>'}
      <div class="pempty">Add your paycheck and bills group by payday. <button class="link" data-sheet="bill" data-mode="income">Add paycheck</button></div></div>`);
  } else {
    P.slice(0, 8).forEach((p, i) => {
      const pay = p.ev.filter(e => isPay(e.x) && e.due === p.start);
      const rest = mark(p.ev.filter(e => !(isPay(e.x) && e.due === p.start)));
      const head = i === 0
        ? `<div class="ph"><span>Now <span class="muted" style="font-weight:600">→ ${esc(short(p.end))}</span></span><span class="r money ${p.left < 0 ? 'late' : p.left < Math.max(S.cushion ?? 0, 15000) ? 'lo' : ''}" style="${p.left >= 0 && p.left < Math.max(S.cushion ?? 0, 15000) ? 'color:var(--amber)' : ''}">${fmt(p.left)} left</span></div>`
        : pay.map(e => `<button class="ph pay" data-bill="${esc(e.x.id)}"><span class="ic2">$</span><span class="mid">${esc(e.x.name)} <span style="font-weight:600">${esc(longDay(p.start))} → ${esc(short(p.end))}</span><small class="money">Balance after <b>${fmt(e.after)}</b> · ends at <b>${fmt(p.left)}</b></small></span><span class="amt money">+${fmt(e.x.amt)}</span></button>`).join('')
          || `<div class="ph"><span>${esc(short(p.start))} → ${esc(short(p.end))}</span><span class="r money">${fmt(p.left)} left</span></div>`;
      cards.push(`<div class="pcard" data-pi="${i}">${head}${rest.length ? rest.map(bRow).join('') : '<div class="pempty">No bills this pay period</div>'}</div>`);
    });
  }
  // one after another: scroll down the page to see later paydays
  $('bills').innerHTML = `<div class="plist">${cards.join('')}</div>`;
}
$('calBtn').onclick = () => { billView = 'cal'; render(); };
$('bvPay').onclick = () => { billView = 'pay'; render(); };
document.querySelectorAll('[data-hv]').forEach(b => b.onclick = () => { histView = b.dataset.hv; renderHist(); });

function renderMore() {
  const b = balances(), live = S.accounts.filter(a => !a.archived);
  const cashL = live.filter(a => !isDebt(a)), debtL = live.filter(isDebt);
  const cash = cashL.reduce((t, a) => t + b[a.id], 0), debt = debtL.reduce((t, a) => t + Math.max(0, -b[a.id]), 0);
  $('netWorth').innerHTML = `<div class="have3"><div><span>You have</span><b class="money pos">${fmt(cash).replace(/\.\d\d$/, '')}</b></div><div><span>You owe</span><b class="money" style="color:var(--red)">${debtL.length && debtL.every(x => x.needsBalance) ? '—' : fmt(debt).replace(/\.\d\d$/, '')}</b></div><div><span>Net</span><b class="money">${fmt(cash - debt).replace(/\.\d\d$/, '')}</b></div></div>`;
  const until = d => new Date(d + 'T12:00').toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
  const sub = a => isDebt(a) ? [a.plan ? 'Pay in parts' : a.apr != null && a.apr !== '' ? a.apr + '%' : a.type === 'credit' ? 'Card' : 'Loan', a.min ? fmt(a.min).replace(/\.00$/, '') + '/mo' : '', a.end ? 'ends ' + until(a.end) : ''].filter(Boolean).join(' · ')
    : a.primary ? 'Main account' : a.type === 'checking' || ACCT_TYPES[a.type].toLowerCase() === a.name.trim().toLowerCase() ? '' : ACCT_TYPES[a.type];
  const row = a => { const v = isDebt(a) ? -b[a.id] : b[a.id];
    // loans and pay-in-parts plans: how much of the original is paid off
    const orig = a.type === 'loan' && !a.needsBalance ? Math.max(a.orig || 0, a.start || 0) : 0, pct = orig > 0 && v < orig ? Math.round((1 - Math.max(v, 0) / orig) * 100) : null;
    return `<button class="row ${pct != null ? 'rowp' : ''}" data-acct="${esc(a.id)}"><span class="rr" style="display:flex;justify-content:space-between;gap:12px;width:100%"><span class="mid"><b>${esc(a.name)}</b>${sub(a) ? `<span class="muted">${esc(sub(a))}</span>` : ''}</span>
      <span class="amt money ${!isDebt(a) && v < 0 ? 'late' : ''}">${isDebt(a) && a.needsBalance ? '<span class="late">Add balance</span>' : fmt(Math.max(isDebt(a) ? 0 : -Infinity, v))}</span></span>
      ${pct != null ? `<small>${pct}% paid off</small><span class="pbar"><i style="width:${pct}%"></i></span>` : ''}</button>`; };
  let html = `<div class="date">Cash</div><div class="list">${cashL.map(row).join('')}</div>`;
  if (debtL.length) html += `<div class="date">Cards and loans</div><div class="list">${debtL.map(row).join('')}</div>`;
  // paid-off loans fold into one row; tap to see them (history is kept)
  const done = S.accounts.filter(a => a.archived && a.paidOff);
  if (done.length) html += `<details class="paidoff"><summary>Paid off (${done.length})</summary><div class="list">${done.map(a => `<button class="row" data-acct="${esc(a.id)}"><span class="mid"><b>${esc(a.name)}</b><span class="muted">${a.plan ? 'Pay in parts' : 'Loan'} · paid off ${esc(short(a.paidOff))}</span></span><span class="amt money">$0</span></button>`).join('')}</div></details>`;
  const keepOpen = document.querySelector('.paidoff')?.open;
  $('accts').innerHTML = html;
  if (keepOpen && document.querySelector('.paidoff')) document.querySelector('.paidoff').open = true;
}

// Settings: one page, grouped
function renderSettings() {
  const chev = '<span class="chev" aria-hidden="true">›</span>';
  const row = (attr, label, val = '', cls = '') => `<button class="row ${cls}" ${attr}><span class="mid"><b>${label}</b></span>${val !== '' ? `<span class="val">${esc(val)}</span>` : ''}${attr ? chev : ''}</button>`;
  const grp = (t, rows) => `<div class="date">${t}</div><div class="list">${rows.join('')}</div>`;
  const st = S.tax?.state || '';
  $('settingsBody').innerHTML =
    (ME ? grp('You', [
      `<div class="row"><span class="mid"><b>${esc(ME.name)}</b></span><span class="val">${ME.admin ? 'Admin' : ''}</span></div>`,
      row('data-sheet="password"', 'Change password'),
      ...(ME.admin ? [row('data-sheet="people"', 'People', 'Add people')] : [])]) : '')
    + grp('App', [row('data-sheet="appearance"', 'Appearance', { auto: 'Automatic', light: 'Light', dark: 'Dark' }[window.PayDarTheme?.get() || 'auto'])])
    + grp('Budget', [
      row('data-tool="categories"', 'Categories', String(S.cats.length)),
      row('data-sheet="cushion"', 'Checking cushion', fmt(S.cushion ?? 0).replace(/\.00$/, '')),
      row('data-sheet="account" data-mode="' + esc(primary().id) + '"', 'Main account', primary().name)])
    + grp('Taxes', [
      row('data-sheet="taxstate"', 'State', st ? (STATE_NAMES?.[st] || st) : 'Pick'),
      row('data-tool="tax"', 'Tax estimate')])
    + grp('Data', [
      row('data-sheet="bank"', 'Bank feed', S.bank?.on ? 'Connected' : 'Off'),
      row('data-tool="import"', 'Import from Neko'),
      row('data-tool="backup"', 'Download backup'),
      row('data-tool="restore"', 'Restore from backup'),
      row('data-tool="startover"', 'Start over', '', 'red')])
    + `<button class="link signout" data-sheet="signout">Sign out</button>`;
}

let histView = 'list';
function renderHist() {
  document.querySelectorAll('[data-hv]').forEach(b => b.setAttribute('aria-pressed', b.dataset.hv === histView));
  $('q').hidden = histView !== 'list';
  if (histView === 'rep') return renderReports();
  const q = $('q').value.trim().toLowerCase();
  const list = sorted().filter(x => !q || (x.note + ' ' + x.cat).toLowerCase().includes(q));
  if (!list.length) { $('hist').innerHTML = '<div class="list"><div class="empty">No transactions.</div></div>'; return; }
  let html = '', day = '';
  for (const x of list.slice(0, 300)) {
    if (x.date !== day) { if (day) html += '</div>'; day = x.date; html += `<div class="date">${x.date === today() ? 'Today' : esc(new Date(x.date + 'T12:00').toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' }))}</div><div class="list">`; }
    html += txRow(x, !!q);   // searching: show each date on the row too
  }
  $('hist').innerHTML = html + '</div>';
}

$('q').oninput = renderHist;

/* ---------- tabs ---------- */
function tab(name) {
  const toBills = name === 'bills'; if (toBills) name = 'home';   // bills live on Home now
  for (const v of ['home', 'history', 'more', 'settings', 'debt', 'tax']) $('v-' + v).hidden = v !== name;
  if (toBills) setTimeout(() => $('billsHd').scrollIntoView({ block: 'start' }), 0);
  if (name === 'settings') renderSettings();
  if (name === 'debt') renderDebt();
  if (name === 'tax') (RULES ? Promise.resolve() : loadRules()).then(renderTax);
  const navName = { tax: 'debt' }[name] || name;
  document.querySelectorAll('nav [data-tab]').forEach(b => b.dataset.tab === navName ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  scrollTo(0, 0);
}

/* ---------- sheets ---------- */
function openSheet(html, focus) {
  $('toast').hidden = true;
  $('sheetBody').innerHTML = html; $('scrim').classList.add('on'); $('sheet').classList.add('on');
  if (focus) setTimeout(() => $(focus)?.focus(), 260);
}
function closeSheet() { $('scrim').classList.remove('on'); $('sheet').classList.remove('on'); document.activeElement?.blur(); }
$('scrim').onclick = closeSheet;
$('sheetX').onclick = closeSheet;
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); });

const SHEETS = {
  add(mode = 'exp') {
    let cat = spendCats()[0] || 'Other', picked = null, acct = primary().id;
    let payFrom = [];
    const listFor = m => S.accounts.filter(m === 'exp' ? canPayWith : canReceive);
    const dayTxt = d => d === today() ? 'Today' : longDay(d);
    const draw = () => {
      payFrom = listFor(mode);
      if (!payFrom.some(a => a.id === acct)) acct = primary().id;
      const exp = mode === 'exp', aName = () => S.accounts.find(a => a.id === acct)?.name || '';
      openSheet(`<h3>${exp ? 'New expense' : 'Money in'}</h3>
        <div class="seg"><button data-m="exp" aria-pressed="${exp}">Spent</button><button data-m="inc" aria-pressed="${!exp}">Money in</button></div>
        <div class="amtIn">$<input id="aAmt" inputmode="decimal" placeholder="0.00" aria-label="Amount" enterkeyhint="next"></div>
        <div class="hint" id="aHint"></div>
        <label class="l" for="aNote">${exp ? 'What was it?' : 'Where from?'}</label>
        <input class="field" id="aNote" placeholder="${exp ? 'e.g. Corner Grocery' : 'e.g. Paycheck'}" autocomplete="off" autocapitalize="words" enterkeyhint="done" style="margin-bottom:8px">
        <div class="sugs" id="aSug"></div>
        <div class="usual" id="aUsual"></div>
        <div class="frows">
          ${exp ? `<button class="frow" data-open="pCat"><span>Category</span><span class="v" id="vCat">${esc(cat)}</span></button>
          <div class="pick" id="pCat" hidden><div class="chips">${spendCats().map(c => `<button data-c="${esc(c)}" aria-pressed="${c === cat}">${esc(c)}</button>`).join('')}</div></div>` : ''}
          <button class="frow" ${payFrom.length > 1 ? 'data-open="pAcct"' : 'disabled'}><span>${exp ? 'Paid with' : 'Into'}</span><span class="${payFrom.length > 1 ? 'v' : ''}" id="vAcct">${esc(aName())}</span></button>
          <div class="pick" id="pAcct" hidden><div class="opts">${payFrom.map(a => `<button data-a="${esc(a.id)}" aria-pressed="${a.id === acct}">${esc(a.name)}</button>`).join('')}</div></div>
          <label class="frow" for="aDate"><span>Date</span><span><input id="aDate" type="date" value="${today()}" max="${today()}" aria-label="Date"></span></label>
        </div>
        <button class="go" id="aGo" disabled>${exp ? 'Add expense' : 'Add to balance'}</button>`, 'aAmt');
      const body = $('sheetBody');
      body.querySelectorAll('[data-open]').forEach(b => b.onclick = () => { const p = $(b.dataset.open), was = p.hidden; body.querySelectorAll('.pick').forEach(z => z.hidden = true); p.hidden = !was; });
      const hint = () => {
        const c = toC($('aAmt').value), r = roundUp(c);
        $('aGo').disabled = !c;
        $('aHint').textContent = !exp || !c ? '' : r ? `+${fmt(r)} to round-ups` : 'Even dollar, no round-up';
      };
      const setAcct = id => { acct = id; body.querySelectorAll('[data-a]').forEach(z => z.setAttribute('aria-pressed', z.dataset.a === id)); $('vAcct').textContent = aName(); };
      body.querySelectorAll('[data-a]').forEach(b => b.onclick = () => { setAcct(b.dataset.a); $('pAcct').hidden = true; });
      const setCat = c => { if (!exp || !spendCats().includes(c)) return; cat = c; body.querySelectorAll('[data-c]').forEach(z => z.setAttribute('aria-pressed', z.dataset.c === c)); $('vCat').textContent = c; };
      const usual = m => { $('aUsual').innerHTML = m ? `Usually ${exp ? `<b>${esc(m.cat)}</b> from ` : 'into '}<b>${esc(S.accounts.find(a => a.id === m.acct)?.name || aName())}</b>` : ''; };
      const pick = m => {
        picked = m; $('aNote').value = m.name; setCat(m.cat);
        if (m.acct && payFrom.some(a => a.id === m.acct)) setAcct(m.acct);
        usual(m); showSug();
        if (!toC($('aAmt').value)) $('aAmt').focus(); else $('aNote').blur();
      };
      const showSug = () => {
        const q = $('aNote').value.trim(), list = suggest(mode, q);
        const exact = list.find(m => m.name.toLowerCase() === q.toLowerCase());
        if (exact && picked !== exact) { setCat(exact.cat); if (exact.acct && payFrom.some(a => a.id === exact.acct)) setAcct(exact.acct); usual(exact); }
        else if (!exact && !picked) usual(null);
        $('aSug').innerHTML = (q && exact) ? '' : list.map((m, i) => `<button class="sg" data-i="${i}"><b>${esc(m.name)}</b><span class="muted">${[exp ? m.cat : '', S.accounts.find(a => a.id === m.acct)?.name || ''].filter(Boolean).map(esc).join(' · ')}</span></button>`).join('');
        $('aSug').querySelectorAll('[data-i]').forEach(b => b.onclick = () => pick(list[+b.dataset.i]));
      };
      $('aNote').oninput = () => { picked = null; showSug(); };
      $('aNote').onkeydown = e => { if (e.key !== 'Enter') return; e.preventDefault(); const l = suggest(mode, $('aNote').value.trim()); if ($('aNote').value.trim() && l[0] && !picked && l[0].name.toLowerCase() !== $('aNote').value.trim().toLowerCase()) pick(l[0]); else if (!$('aGo').disabled) $('aGo').click(); else $('aAmt').focus(); };
      $('aAmt').oninput = hint;
      $('aAmt').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('aNote').focus(); } };
      showSug();
      body.querySelectorAll('[data-m]').forEach(b => b.onclick = () => { const keep = $('aAmt').value; mode = b.dataset.m; draw(); $('aAmt').value = keep; $('aAmt').oninput(); });
      body.querySelectorAll('[data-c]').forEach(b => b.onclick = () => { setCat(b.dataset.c); $('pCat').hidden = true; });
      $('aDate').onchange = () => {};
      $('aGo').onclick = () => {
        const c = toC($('aAmt').value); if (!c) return;
        const note = $('aNote').value.trim(), id = uid(), bid = uid(), ts = Date.now();
        const d = /^\d{4}-\d\d-\d\d$/.test($('aDate').value) ? $('aDate').value : today();
        closeSheet();
        if (mode === 'inc') return act(s => { s.tx.push({ id, ts, type: 'inc', amt: c, cat: 'Income', note: note || 'Money in', date: d, acct }); }, `Added ${fmt(c)}`);
        const r = roundUp(c);
        act(s => {
          s.tx.push({ id, ts, type: 'exp', amt: c, cat, note: note || cat, date: d, acct });
          if (r) s.bucket.push({ id: bid, tx: id, amt: r });
        }, r ? `${fmt(c)} spent · ${fmt(r)} to round-ups` : `${fmt(c)} spent`);
      };
    };
    draw();
  },
  async bank() {
    openSheet('<h3>Bank feed</h3><p class="muted">Checking…</p>');
    let st; try { st = await (await api('api/bank')).json(); } catch { st = null; }
    if (!st) return openSheet('<h3>Bank feed</h3><p class="muted">You’re offline.</p>');
    if (!st.connected) {
      openSheet(`<h3>Connect your bank</h3>
        <p class="muted" style="margin:-6px 0 12px">PayDar can read your transactions through <b>SimpleFIN Bridge</b> (about $15 a year). It’s read-only: nothing can move money, and PayDar never sees your bank password.</p>
        <ol class="steps"><li>Go to <a href="https://bridge.simplefin.org" target="_blank" rel="noopener">bridge.simplefin.org</a>, sign up and connect your bank.</li><li>Choose <b>New connection</b> under Apps and copy the <b>setup token</b>.</li><li>Paste it here.</li></ol>
        <textarea class="field" id="bkT" rows="3" placeholder="Setup token" style="padding:12px;min-height:84px;resize:vertical"></textarea>
        <p class="late" id="bkE" style="font-size:14px;min-height:0"></p>
        <button class="go" id="bkGo">Connect</button>`, 'bkT');
      $('bkGo').onclick = async () => {
        const token = $('bkT').value.trim(); if (!token) return $('bkT').focus();
        $('bkGo').disabled = true; $('bkGo').textContent = 'Connecting…';
        try {
          const r = await api('api/bank/connect', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
          const j = await r.json(); if (!r.ok) throw new Error(j.error);
          act(s => { s.bank = { ...(s.bank || {}), on: true, map: s.bank?.map || {}, last: 0 }; }, null);
          SHEETS.bank();
        } catch (e) { $('bkE').textContent = e.message || 'Couldn’t connect'; $('bkGo').disabled = false; $('bkGo').textContent = 'Connect'; }
      };
      return;
    }
    if (!S.bank?.on) act(s => { s.bank = { ...(s.bank || {}), on: true, map: s.bank?.map || {} }; }, null);
    const d = bankInfo || await bankCheck(false);
    if (!d) return openSheet(`<h3>Bank feed</h3><p class="muted">Couldn’t reach SimpleFIN just now. Try again in a bit.</p><button class="go danger" id="bkOff">Disconnect</button>`), $('bkOff').onclick = bankOff;
    const opts = S.accounts.filter(a => !a.archived), map = S.bank?.map || {}, b = balances();
    const guess = a => map[a.id] || (opts.find(o => o.name.toLowerCase() === a.name.toLowerCase())?.id) || '';
    openSheet(`<h3>Bank feed</h3>
      <p class="muted" style="margin:-6px 0 12px">Connected${st.lastSync ? ' · checked ' + esc(new Date(st.lastSync).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })) : ''}. Pick which PayDar account each bank account is.</p>
      ${d.errors?.length ? `<p class="late" style="font-size:14px;margin:0 0 10px">${d.errors.map(esc).join('<br>')}</p>` : ''}
      <div class="list" style="margin-bottom:14px">${d.accounts.map(a => { const g = guess(a), pa = S.accounts.find(z => z.id === g), mine = pa ? (isDebt(pa) ? -owed(pa, b) : b[pa.id]) : null, off = pa && mine !== a.balance && !(isDebt(pa) && pa.needsBalance);
        return `<div class="row" style="flex-wrap:wrap"><span class="mid"><b>${esc(a.name)}</b><span class="muted">${esc(a.org)}${a.org ? ' · ' : ''}bank says ${fmt(a.balance)}</span></span>
        <select class="field" data-bk="${esc(a.id)}" style="width:auto;min-height:40px;margin:0">${['', ...opts.map(o => o.id), 'skip'].map(v => `<option value="${esc(v)}" ${v === g ? 'selected' : ''}>${v === '' ? 'Choose…' : v === 'skip' ? 'Don’t use' : esc(opts.find(o => o.id === v).name)}</option>`).join('')}</select>
        ${off ? `<button class="link" style="width:100%;text-align:left;min-height:32px;padding:0" data-fixto="${esc(pa.id)}" data-bal="${a.balance}">PayDar shows ${fmt(mine)}. Match the bank</button>` : ''}</div>`; }).join('')}</div>
      <button class="go" id="bkSave">Save and check now</button>
      <button class="go danger" id="bkOff">Disconnect</button>`);
    $('sheetBody').querySelectorAll('[data-fixto]').forEach(x => x.onclick = () => {
      const id = x.dataset.fixto, want = +x.dataset.bal;
      act(s => { const a = s.accounts.find(z => z.id === id), now = balances(), have = isDebt(a) ? now[id] : now[id]; a.setOn = today(); if (want === have) return; a.start = (a.start || 0) + (isDebt(a) ? have - want : want - have); a.needsBalance = false; a.adj = (a.adj || []).concat({ date: today(), from: isDebt(a) ? -have : have, to: isDebt(a) ? -want : want }).slice(-20); }, 'Balance matched to the bank');
      x.remove();
    });
    $('bkSave').onclick = async () => {
      const m = {}; $('sheetBody').querySelectorAll('[data-bk]').forEach(sel => { if (sel.value) m[sel.dataset.bk] = sel.value; });
      const names = Object.fromEntries(d.accounts.map(a => [a.id, (a.org ? a.org + ' · ' : '') + a.name]));
      closeSheet(); act(s => { s.bank = { ...(s.bank || {}), on: true, map: m, names }; }, null);
      await bankCheck(true); if (bankNew.length) SHEETS.bankReview();
    };
    $('bkOff').onclick = bankOff;
  },
  bankReview() {
    if (!bankNew.length) return toast('Nothing new from your bank');
    const keep = new Set(bankNew.map(t => t.id)), an = id => S.accounts.find(a => a.id === id)?.name || '';
    const label = t => t.kind === 'xfer' ? `${an(t.acct)} → ${an(t.to)}` : t.kind === 'bill' ? `Pays ${esc(S.bills.find(x => x.id === t.bill)?.name || 'a bill')}` : t.kind === 'inc' ? `Money in · ${esc(an(t.acct))}` : esc(an(t.acct));
    openSheet(`<h3>${bankNew.length} new from your bank</h3>
      <p class="muted" style="margin:-6px 0 12px">Untick anything you don’t want. Change a category with its menu.</p>
      <div class="list" style="margin-bottom:14px">${bankNew.map(t => `<div class="row bkrow">
        <input type="checkbox" checked data-keep="${esc(t.id)}" aria-label="Add ${esc(t.note)}">
        <span class="mid"><b>${esc(t.note)}</b><span class="muted">${esc(short(t.date))} · ${label(t)}</span>
          ${t.kind === 'exp' ? `<select class="catsel" data-cat="${esc(t.id)}">${spendCats().map(c => `<option ${c === t.cat ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>` : ''}</span>
        <span class="amt money ${t.amt > 0 ? 'pos' : ''}">${t.amt > 0 ? '+' : '−'}${fmt(Math.abs(t.amt))}</span></div>`).join('')}</div>
      <button class="go" id="bkAdd">Add ${bankNew.length}</button>
      <p class="muted" style="font-size:13px;text-align:center;margin-top:8px">Unticked ones won’t come back.</p>`);
    $('sheetBody').querySelectorAll('[data-keep]').forEach(c => c.onchange = () => { c.checked ? keep.add(c.dataset.keep) : keep.delete(c.dataset.keep); $('bkAdd').textContent = keep.size ? `Add ${keep.size}` : 'Hide these'; });
    $('sheetBody').querySelectorAll('[data-cat]').forEach(c => c.onchange = () => { const t = bankNew.find(z => z.id === c.dataset.cat); if (t) t.cat = c.value; });
    $('bkAdd').onclick = () => {
      const list = bankNew.slice(), n = keep.size; closeSheet();
      const ids = list.map(() => ({ tx: uid(), b: uid() }));
      act(s => {
        s.bank ||= {}; s.bank.ignored = (s.bank.ignored || []).concat(list.filter(t => !keep.has(t.id)).flatMap(t => [t.id, t.pair].filter(Boolean))).slice(-2000);
        list.forEach((t, i) => {
          if (!keep.has(t.id)) return;
          const ts = Date.now() + i, amt = Math.abs(t.amt), id = ids[i].tx;
          if (t.kind === 'bill') { const x = s.bills.find(z => z.id === t.bill); if (x && x.next === t.due) { settle(s, x.id, t.due, amt, { tx: id, b: ids[i].b, date: t.date }); const y = s.tx.find(z => z.id === id); if (y) y.bank = t.id; return; } }
          if (t.kind === 'xfer') return s.tx.push({ id, ts, type: 'xfer', from: t.acct, to: t.to, amt, cat: 'Transfer', note: t.note, date: t.date, bank: t.id, bank2: t.pair });
          if (t.kind === 'inc' || (t.kind === 'bill' && t.amt > 0)) return s.tx.push({ id, ts, type: 'inc', amt, cat: 'Income', note: t.note, date: t.date, acct: t.acct, bank: t.id });
          s.tx.push({ id, ts, type: 'exp', amt, cat: t.cat || 'Bills', note: t.note, date: t.date, acct: t.acct, bank: t.id });
          const r = roundUp(amt); if (r) s.bucket.push({ id: ids[i].b, tx: id, amt: r });
        });
        list.filter(t => t.kind === 'xfer' && keep.has(t.id)).forEach(t => checkPaidOff(s, t.to, t.date));
      }, n ? `Added ${n} from your bank` : 'Hidden');
      bankNew = []; renderBankBar();
    };
  },
  resolve(id, due) {
    const x = S.bills.find(z => z.id === id); if (!x) return;
    const inc = x.kind === 'income', acct = x.acct || primary().id, set = balSetOn(acct), an = S.accounts.find(a => a.id === acct)?.name || 'checking';
    openSheet(`<h3>${inc ? `When did ${esc(x.name)} come in?` : `When did you pay ${esc(x.name)}?`}</h3>
      <p class="muted" style="margin:-6px 0 14px">${fmt(x.amt)}, due ${esc(longDay(due))}. ${set ? `You last set your ${esc(an)} balance on ${esc(longDay(set))}.` : `You haven't set your ${esc(an)} balance by hand yet.`}</p>
      <div class="list">
        <button class="row" id="rsBefore"><span class="mid"><b>Before I set my balance</b><span class="muted">It's already in your balance. Records it without ${inc ? 'adding' : 'subtracting'} ${fmt(x.amt)} again.</span></span></button>
        <button class="row" id="rsAfter"><span class="mid"><b>${inc ? 'After that, or just now' : 'After that, or paying it now'}</b><span class="muted">Records it and ${inc ? 'adds' : 'takes'} ${fmt(x.amt)} ${inc ? 'to' : 'from'} ${esc(an)}.</span></span></button>
        <button class="row" id="rsNot"><span class="mid"><b>${inc ? "It hasn't come in yet" : "I haven't paid it yet"}</b><span class="muted">Asks again tomorrow.</span></span></button>
      </div>`);
    $('rsBefore').onclick = () => { closeSheet(); markPaid(x, due, true); };
    $('rsAfter').onclick = () => { closeSheet(); markPaid(x, due, false); };
    $('rsNot').onclick = () => { closeSheet(); act(s => { const y = s.bills.find(z => z.id === x.id); if (y) y.snooze = today(); }, 'Asking again tomorrow'); };
  },
  appearance() {
    const cur = window.PayDarTheme?.get() || 'auto';
    openSheet(`<h3>Appearance</h3>
      <div class="list">${[['auto', 'Automatic', 'Match your phone or computer'], ['light', 'Light', ''], ['dark', 'Dark', '']].map(([k, t, sub]) => `<button class="row" data-theme="${k}"><span class="mid"><b>${t}</b>${sub ? `<span class="muted">${sub}</span>` : ''}</span>${k === cur ? '<span class="pos" aria-label="Selected">✓</span>' : ''}</button>`).join('')}</div>
      <p class="muted" style="font-size:13px;margin-top:10px">Saved on this device.</p>`);
    $('sheetBody').querySelectorAll('[data-theme]').forEach(b => b.onclick = () => { window.PayDarTheme?.set(b.dataset.theme); closeSheet(); renderSettings(); });
  },
  savings() {
    const T = totals(), g = S.goal;
    openSheet(`<h3>Savings · ${fmt(T.sav)}</h3>
      ${g ? `<p class="muted" style="margin:-8px 0 14px">${Math.round(Math.min(100, T.sav / g * 100))}% of your ${fmt(g)} goal</p>` : ''}
      <label class="l" for="sAmt">Move back to balance</label><input class="field" id="sAmt" inputmode="decimal" placeholder="$0.00">
      <button class="go" id="sWd">Withdraw</button>
      <label class="l" for="sGoal" style="margin-top:18px">Savings goal</label><input class="field" id="sGoal" inputmode="decimal" placeholder="$500" value="${g ? g / 100 : ''}">
      <button class="go alt" id="sG">Save goal</button>`);
    $('sWd').onclick = () => {
      const c = toC($('sAmt').value); if (!c || c > T.sav) { $('sAmt').focus(); return; }
      closeSheet(); const id = uid(), d = today(), ts = Date.now();
      const from = savingsAcct().id, to = primary().id;
      act(s => { s.tx.push({ id, ts, type: 'xfer', from, to, amt: c, cat: 'Savings', note: 'From savings', date: d }); }, `${fmt(c)} back to balance`);
    };
    $('sG').onclick = () => { const c = toC($('sGoal').value); closeSheet(); act(s => { s.goal = c; }, 'Goal saved'); };
  },
  bill(id, startKind) {
    if (id === 'income') { startKind = 'income'; id = null; }
    const b = S.bills.find(x => x.id === id);
    let kind = b?.kind || (startKind === 'income' ? 'income' : 'bill'), freq = b?.freq || (kind === 'income' ? '2week' : 'month'), auto = !!b?.auto, pay = b ? b.paycheck !== false : true;
    const la = b?.debt && S.accounts.find(a => a.id === b.debt);
    // what the bill pays off: nothing, a loan (has interest), or a pay-in-parts plan like Klarna (no interest)
    let drawn = false;
    let pays = la ? (la.type === 'credit' ? 'card' : la.plan ? 'plan' : 'loan') : 'none';
    const draw = () => {
      const v = k => $(k) ? $(k).value : null;
      const keep = { n: v('bN') ?? b?.name ?? '', a: v('bA') ?? (b ? b.amt / 100 : ''), d: v('bD') ?? b?.next ?? today(),
        o: v('bO') ?? (la && !la.needsBalance ? (owed(la) / 100).toFixed(2) : ''), r: v('bR') ?? (la?.apr ?? ''), e: v('bE') ?? (b?.end || la?.end || '') };
      const debtBox = pays === 'loan' || pays === 'plan' ? `
        <label class="l" for="bO">${pays === 'plan' ? 'Amount left to pay' : 'Amount owed right now'}</label><input class="field" id="bO" inputmode="decimal" value="${esc(keep.o)}" placeholder="$0.00">
        <div style="display:grid;grid-template-columns:${pays === 'loan' ? '1fr 1fr' : '1fr'};gap:10px">
          ${pays === 'loan' ? `<div><label class="l" for="bR">APR %</label><input class="field" id="bR" inputmode="decimal" value="${esc(keep.r)}" placeholder="7.5"></div>` : ''}
          <div><label class="l" for="bE">Last payment</label><input class="field" id="bE" type="date" value="${esc(keep.e)}"></div></div>
        <p class="muted" style="font-size:13px;margin:-4px 0 12px">Leave the last payment blank and PayDar works it out. It's added to your loans, and moves to Paid off when it reaches $0.</p>`
        : pays === 'card' ? `<p class="muted" style="font-size:13px;margin:-4px 0 12px">Pays your ${esc(la.name)} card.</p>` : '';
      openSheet(`<h3>${b ? 'Edit' : 'New'} ${kind === 'income' ? 'income' : 'bill'}</h3>
        ${b ? '' : `<div class="seg"><button data-k="bill" aria-pressed="${kind === 'bill'}">Bill</button><button data-k="income" aria-pressed="${kind === 'income'}">Income</button></div>`}
        <label class="l" for="bN">Name</label><input class="field" id="bN" value="${esc(keep.n)}" placeholder="${kind === 'income' ? 'Paycheck' : 'Phone'}" autocomplete="off">
        <label class="l" for="bA">${kind === 'income' ? 'Usual amount' : 'Amount (your best guess if it changes)'}</label><input class="field" id="bA" inputmode="decimal" value="${esc(keep.a)}" placeholder="$0.00">
        <label class="l" for="bD">${b ? 'Next due' : 'Next due date'}</label><input class="field" id="bD" type="date" value="${esc(keep.d)}">
        <label class="l">Repeats</label><div class="opts">${Object.entries(FREQ).map(([k, t]) => `<button data-f="${k}" aria-pressed="${k === freq}">${t}</button>`).join('')}</div>
        ${kind === 'bill' ? `<label class="l">This bill pays off</label><div class="opts">${[['none', 'Nothing'], ['loan', 'A loan'], ['plan', 'Pay in parts (Klarna, Affirm…)'], ...(pays === 'card' ? [['card', 'A card']] : [])].map(([k, t]) => `<button data-p="${k}" aria-pressed="${k === pays}">${t}</button>`).join('')}</div>${debtBox}` : ''}
        <button class="tog" id="bAuto" role="switch" aria-checked="${auto}"><span>${kind === 'income' ? 'Add automatically on payday' : 'Autopay'}<br><span class="muted">Marks it ${kind === 'income' ? 'received' : 'paid'} on the due date</span></span><i></i></button>
        ${kind === 'income' ? `<button class="tog" id="bPay" role="switch" aria-checked="${pay}"><span>Counts as a paycheck<br><span class="muted">Starts a new pay period. Turn off for side income, refunds, etc.</span></span><i></i></button>` : ''}
        <button class="go" id="bGo">${b ? 'Save' : 'Add'}</button>
        ${b ? '<button class="go danger" id="bDel">Delete</button>' : ''}`, b || drawn ? null : 'bN'); drawn = true;
      $('sheetBody').querySelectorAll('[data-k]').forEach(z => z.onclick = () => { kind = z.dataset.k; draw(); });
      $('sheetBody').querySelectorAll('[data-f]').forEach(z => z.onclick = () => { freq = z.dataset.f; $('sheetBody').querySelectorAll('[data-f]').forEach(q => q.setAttribute('aria-pressed', q === z)); });
      $('sheetBody').querySelectorAll('[data-p]').forEach(z => z.onclick = () => { pays = z.dataset.p; draw(); });
      $('bAuto').onclick = () => { auto = !auto; $('bAuto').setAttribute('aria-checked', auto); };
      if ($('bPay')) $('bPay').onclick = () => { pay = !pay; $('bPay').setAttribute('aria-checked', pay); };
      $('bGo').onclick = () => {
        const n = $('bN').value.trim(), a = toC($('bA').value), d = $('bD').value;
        if (!n) return $('bN').focus(); if (!a) return $('bA').focus(); if (!/^\d{4}-\d\d-\d\d$/.test(d)) return $('bD').focus();
        const isLoan = kind === 'bill' && (pays === 'loan' || pays === 'plan');
        let o = 0, r, e = '';
        if (isLoan) {
          o = toC($('bO').value); if (!o) return $('bO').focus();
          r = pays === 'loan' ? parseFloat($('bR').value) : NaN; r = isFinite(r) ? r : undefined;
          e = $('bE').value || payoffEnd({ freq, anchor: parse(d).getDate(), next: d, amt: a }, o, r) || '';
          if (!e) { $('bE').focus(); return toast('That payment never pays it off. Check the amount or APR.'); }
        }
        closeSheet(); const nid = uid(), anchor = parse(d).getDate(), lid = uid();
        act(s => {
          let x = s.bills.find(z => z.id === id);
          if (x) Object.assign(x, { name: n, amt: a, next: d, freq, auto, anchor, paycheck: pay, done: false });
          else { x = { id: nid, kind, name: n, amt: a, next: d, freq, auto, anchor, paycheck: pay, history: [] }; s.bills.push(x); }
          if (isLoan) {
            // the bill's loan lives in Accounts → Loans, with its end date
            let L = s.accounts.find(z => z.id === x.debt && z.type !== 'credit');
            if (!L) { L = { id: lid, start: 0 }; s.accounts.push(L); x.debt = lid; }
            Object.assign(L, { name: n, type: 'loan', plan: pays === 'plan' || undefined, apr: pays === 'plan' ? undefined : r, min: a, end: e, needsBalance: false, archived: false, paidOff: undefined });
            L.start = (L.start || 0) + (o - owedIn(s, L.id)); L.orig = Math.max(L.orig || 0, o);
            x.end = e;
          } else if (pays === 'none' && x.debt) {
            const L = s.accounts.find(z => z.id === x.debt); delete x.debt;
            // a loan this bill created and nothing else uses goes away with it
            if (L && L.type === 'loan' && !s.tx.some(t => t.to === L.id || t.from === L.id) && !s.bills.some(z => z.debt === L.id)) s.accounts = s.accounts.filter(z => z !== L);
            x.end = undefined;
          }
        }, b ? 'Saved' : isLoan ? `${n} added to bills and loans` : `${n} added`);
        if (auto) setTimeout(runAutopay, 50);
      };
      if (b) $('bDel').onclick = () => { closeSheet(); act(s => { s.bills = s.bills.filter(z => z.id !== id); }, `${b.name} deleted`); };
    };
    draw();
  },
  billActions(id) {
    const x = S.bills.find(z => z.id === id); if (!x) return;
    const inc = x.kind === 'income', e = timeline(400).ev.find(q => q.x === x && q.due === x.next), days = daysFrom(x.next);
    const hist = (x.history || []).slice(-8).reverse();
    openSheet(`<h3>${esc(x.name)}</h3>
      <p class="muted" style="margin:-8px 0 14px">${FREQ[x.freq]}${x.auto ? ' · autopay' : ''} · <span class="${days < 0 ? 'late' : ''}">${esc(short(x.next))}, ${dueTxt(days).toLowerCase()}</span>${e ? ` · balance after <b class="money">${fmt(e.after)}</b>` : ''}</p>
      <label class="l" for="pA">${inc ? 'Amount received' : 'Amount paid'}</label>
      <input class="field" id="pA" inputmode="decimal" value="${(x.amt / 100).toFixed(2)}">
      <div class="hint" id="pHint" style="text-align:left"></div>
      <button class="go" id="pGo">${inc ? 'Mark received' : 'Mark paid'}</button>
      ${isPay(x) ? `<label class="go alt" style="display:grid;place-items:center;cursor:pointer">Mark received with pay stub (PDF)<input type="file" id="pStub" accept="application/pdf,.pdf" hidden></label><p class="muted" id="pStubMsg" style="margin:4px 0 0;font-size:13px">Uses the stub's net pay and adds it to your tax estimate</p>` : ''}
      <button class="go alt" id="pSkip">Skip this one</button>
      <button class="go alt" id="pEdit">Edit ${inc ? 'income' : 'bill'}</button>
      ${hist.length ? `<div class="hist"><div class="muted" style="border:0"><b>History</b></div>${hist.map(h => `<div><span>${esc(short(h.due))}</span><span class="money ${h.skipped ? 'muted' : ''}">${h.skipped ? 'Skipped' : fmt(h.amt)}</span></div>`).join('')}</div>` : ''}`);
    const hint = () => { const c = toC($('pA').value), r = roundUp(c); $('pGo').disabled = !c; $('pHint').textContent = inc || !c ? '' : r ? `+${fmt(r)} to your round-up bucket` : ''; };
    $('pA').oninput = hint; hint();
    const due = x.next;
    $('pGo').onclick = () => { const c = toC($('pA').value); if (!c) return; closeSheet(); const ids = { tx: uid(), b: uid() }; act(s => settle(s, id, due, c, ids), `${x.name} ${inc ? 'received' : 'paid'}`); };
    $('pSkip').onclick = () => { closeSheet(); act(s => skip(s, id, due), `Skipped ${short(due)}`); };
    if ($('pStub')) $('pStub').onchange = e => readStub(e.target.files[0], { bill: id, due }, 'pStubMsg');
    $('pEdit').onclick = () => SHEETS.bill(id);
  },
  tx(id) {
    const x = S.tx.find(z => z.id === id); if (!x) return;
    const ru = S.bucket.find(b => b.tx === id), isX = x.type === 'xfer' || x.type === 'save' || x.type === 'wd';
    const accts = S.accounts.filter(x.type === 'inc' ? canReceive : canPayWith);
    let cat = x.cat, acct = x.acct || primary().id;
    const opt = (list, cur, key) => list.map(v => `<button data-${key}="${esc(v.id ?? v)}" aria-pressed="${(v.id ?? v) === cur}">${esc(v.name ?? v)}</button>`).join('');
    openSheet(`<h3>Edit ${x.type === 'inc' ? 'income' : isX ? 'transfer' : 'expense'}</h3>
      <label class="l" for="eN">Name</label><input class="field" id="eN" value="${esc(x.note || '')}">
      <label class="l" for="eA">Amount</label><input class="field" id="eA" inputmode="decimal" value="${(x.amt / 100).toFixed(2)}">
      <label class="l" for="eD">Date</label><input class="field" id="eD" type="date" value="${esc(x.date)}">
      ${x.type === 'exp' ? `<label class="l">Category</label><div class="opts">${opt(S.cats.map(c => c.name), cat, 'ec')}</div>` : ''}
      ${!isX && accts.length > 1 ? `<label class="l">Account</label><div class="opts">${opt(accts, acct, 'ea')}</div>` : ''}
      ${ru ? `<p class="muted" style="margin:0 0 12px">${fmt(ru.amt)} of this is in your round-up bucket</p>` : ''}
      ${x.type === 'inc' ? `<label class="go alt" style="display:grid;place-items:center;cursor:pointer;margin-bottom:8px">${x.stub ? 'Replace pay stub' : 'Attach pay stub (PDF)'}<input type="file" id="eStub" accept="application/pdf,.pdf" hidden></label><p class="muted" id="eStubMsg" style="margin:0 0 10px;font-size:13px">${x.stub ? 'Stub attached: ' + esc(short(x.stub)) : 'For your tax estimate, and to set the exact net pay'}</p>` : ''}
      <button class="go" id="eGo">Save</button>
      <button class="go danger" id="tDel">Delete</button>`);
    const wire = (k, set) => $('sheetBody').querySelectorAll(`[data-${k}]`).forEach(b => b.onclick = () => { set(b.dataset[k]); $('sheetBody').querySelectorAll(`[data-${k}]`).forEach(z => z.setAttribute('aria-pressed', z === b)); });
    wire('ec', v => cat = v); wire('ea', v => acct = v);
    if ($('eStub')) $('eStub').onchange = e => readStub(e.target.files[0], { tx: id }, 'eStubMsg');
    $('eGo').onclick = () => {
      const amt = toC($('eA').value), d = $('eD').value, n = $('eN').value.trim();
      if (!amt) return $('eA').focus(); if (!/^\d{4}-\d\d-\d\d$/.test(d)) return $('eD').focus();
      closeSheet();
      act(s => {
        const t = s.tx.find(z => z.id === id); if (!t) return;
        Object.assign(t, { amt, date: d, note: n || t.note });
        if (t.type === 'exp') t.cat = cat;
        if (t.type === 'exp' || t.type === 'inc') t.acct = acct;
        // keep the round-up in step with the new amount
        const k = s.bucket.find(b => b.tx === id);
        if (k && t.type === 'exp') { const r = roundUp(amt); if (r) k.amt = r; else s.bucket = s.bucket.filter(b => b !== k); }
      }, 'Saved');
    };
    $('tDel').onclick = () => { closeSheet(); act(s => { s.tx = s.tx.filter(z => z.id !== id); s.bucket = s.bucket.filter(k => k.tx !== id); if (x.bill) { const b = s.bills.find(z => z.id === x.bill); if (b) {
        b.history = (b.history || []).filter(h => h.tx !== id);
        // if this was the latest payment, put the bill back to due
        if (x.due && (b.done || b.next === advance(b, x.due))) { b.next = x.due; b.done = false; }
      } } }, 'Deleted'); };
  },
  account(id) {
    const a = S.accounts.find(z => z.id === id), b = balances();
    let type = a?.type || 'checking';
    const cur = a ? (isDebt(a) ? owed(a, b) : b[a.id]) : 0;
    const draw = () => {
      const debt = type === 'credit' || type === 'loan';
      const keep = k => $(k) ? $(k).value : null;
      const plan = type === 'loan' && a?.plan;
      const v = { e: keep('aE') ?? (a?.end || ''), n: keep('aN') ?? a?.name ?? '', bal: keep('aB') ?? (a ? (cur / 100).toFixed(2) : ''), apr: keep('aR') ?? (a?.apr ?? ''), min: keep('aM') ?? (a?.min ? (a.min / 100).toFixed(2) : ''), lim: keep('aL') ?? (a?.limit ? (a.limit / 100).toFixed(2) : '') };
      openSheet(`<h3>${a ? 'Edit account' : 'New account'}</h3>
        <label class="l" for="aN">Name</label><input class="field" id="aN" value="${esc(v.n)}" placeholder="${debt ? 'Capital One' : 'Checking'}">
        <label class="l">Type</label><div class="opts">${Object.entries(ACCT_TYPES).map(([k, t]) => `<button data-t="${k}" aria-pressed="${k === type}">${t}</button>`).join('')}</div>
        <label class="l" for="aB">${debt ? 'Amount owed right now' : 'Balance right now'}</label><input class="field" id="aB" inputmode="decimal" value="${esc(v.bal)}" placeholder="$0.00">
        ${debt ? `<div style="display:grid;grid-template-columns:${plan ? '1fr' : '1fr 1fr'};gap:10px">
          ${plan ? '' : `<div><label class="l" for="aR">APR %</label><input class="field" id="aR" inputmode="decimal" value="${esc(v.apr)}" placeholder="29.99"></div>`}
          <div><label class="l" for="aM">${plan ? 'Payment' : 'Minimum payment'}</label><input class="field" id="aM" inputmode="decimal" value="${esc(v.min)}" placeholder="$0.00"></div></div>
          ${type === 'loan' ? `<label class="l" for="aE">Last payment</label><input class="field" id="aE" type="date" value="${esc(v.e)}">` : ''}
          ${type === 'credit' ? `<label class="l" for="aL">Credit limit</label><input class="field" id="aL" inputmode="decimal" value="${esc(v.lim)}" placeholder="optional">` : ''}` : ''}
        ${a?.adj?.length ? `<p class="muted" style="font-size:13px;margin:-4px 0 12px">Corrected ${a.adj.slice(-3).reverse().map(j => `${esc(short(j.date))} from ${fmt(j.from)} to ${fmt(j.to)}`).join(' · ')}</p>` : a ? '<p class="muted" style="font-size:13px;margin:-4px 0 12px">Changing the balance here corrects it to match your bank. It isn’t counted as income or spending.</p>' : ''}
        <button class="go" id="aGo">${a ? 'Save' : 'Add account'}</button>
        ${a && !a.primary ? `<button class="go danger" id="aDel">${S.tx.some(x => moves(x).some(m => m[0] === a.id)) ? 'Archive account' : 'Delete account'}</button>` : ''}`, a ? null : 'aN');
      $('sheetBody').querySelectorAll('[data-t]').forEach(z => z.onclick = () => { type = z.dataset.t; draw(); });
      $('aGo').onclick = () => {
        const n = $('aN').value.trim(); if (!n) return $('aN').focus();
        const raw = parseFloat(String($('aB').value).replace(/[$,\s]/g, '')), want = isFinite(raw) ? Math.round(raw * 100) : 0;
        const apr = $('aR') ? parseFloat($('aR').value) : NaN, min = $('aM') ? toC($('aM').value) : 0, limit = $('aL') ? toC($('aL').value) : 0;
        const nid = uid(); closeSheet();
        act(s => {
          let x = s.accounts.find(z => z.id === id);
          if (!x) { x = { id: nid, start: 0 }; s.accounts.push(x); }
          const end = $('aE') ? $('aE').value || undefined : undefined;
          Object.assign(x, { name: n, type, apr: isFinite(apr) ? apr : undefined, min: min || undefined, limit: limit || undefined, end, needsBalance: false });
          if (type !== 'loan') delete x.plan;
          s.bills.forEach(bl => { if (bl.debt === x.id && type === 'loan') bl.end = end; });
          // set the opening balance so today's balance comes out to what was entered
          const now = balances.call(null), have = isDebt(x) ? -(now[x.id] ?? 0) : (now[x.id] ?? 0);
          x.start = (x.start || 0) + (want - have);
          x.setOn = today();
          if (x.paidOff && want > 0) { x.archived = false; delete x.paidOff; }
          if (a && want !== have) x.adj = (x.adj || []).concat({ date: today(), from: have, to: want }).slice(-20);
        }, a ? 'Account saved' : `${n} added`);
      };
      if ($('aDel')) $('aDel').onclick = () => { closeSheet(); act(s => {
        const used = s.tx.some(x => moves(x).some(m => m[0] === id));
        if (used) s.accounts.find(z => z.id === id).archived = true; else s.accounts = s.accounts.filter(z => z.id !== id);
        s.bills.forEach(bl => { if (bl.debt === id) delete bl.debt; });
      }, 'Account removed'); };
    };
    draw();
  },
  categories() {
    const draw = () => {
      openSheet(`<h3>Categories</h3>
        <div class="list" style="margin-bottom:12px">${S.cats.map((c, i) => `<button class="row" data-cat="${i}"><span class="ic" style="background:${esc(c.color)}">${esc(c.name[0] || '?')}</span><span class="mid"><b>${esc(c.name)}</b><span class="muted">${(n => `${n} transaction${n === 1 ? '' : 's'}`)(S.tx.filter(x => x.cat === c.name).length)}</span></span><span class="muted">Edit</span></button>`).join('')}</div>
        <button class="go" id="cAdd">+ New category</button>`);
      $('cAdd').onclick = () => editCat(-1);
      $('sheetBody').querySelectorAll('[data-cat]').forEach(b => b.onclick = () => editCat(+b.dataset.cat));
    };
    const editCat = i => {
      const c = S.cats[i] || { name: '', color: PALETTE[S.cats.length % PALETTE.length] };
      let color = c.color;
      openSheet(`<h3>${i < 0 ? 'New category' : 'Edit category'}</h3>
        <label class="l" for="cN">Name</label><input class="field" id="cN" value="${esc(c.name)}" placeholder="Pets">
        <label class="l">Color</label><div class="opts">${PALETTE.map(p => `<button data-col="${p}" aria-pressed="${p === color}" aria-label="Color ${p}" style="width:44px;padding:0;background:${p};border-color:${p === color ? 'var(--ink)' : p}"></button>`).join('')}</div>
        <button class="go" id="cGo">Save</button>
        ${i >= 0 && S.cats.length > 1 ? '<button class="go danger" id="cDel">Delete (moves its transactions to Other)</button>' : ''}
        <button class="go alt" id="cBack">Back</button>`, i < 0 ? 'cN' : null);
      $('sheetBody').querySelectorAll('[data-col]').forEach(b => b.onclick = () => { color = b.dataset.col; $('sheetBody').querySelectorAll('[data-col]').forEach(z => { z.setAttribute('aria-pressed', z === b); z.style.borderColor = z === b ? 'var(--ink)' : z.dataset.col; }); });
      $('cBack').onclick = draw;
      $('cGo').onclick = () => {
        const n = $('cN').value.trim(); if (!n) return $('cN').focus();
        if (S.cats.some((z, j) => j !== i && z.name.toLowerCase() === n.toLowerCase())) { $('cN').focus(); return toast('That category already exists'); }
        const old = c.name;
        act(s => {
          if (i < 0) s.cats.push({ name: n, color });
          else { const z = s.cats.find(q => q.name === old); if (!z) return; z.name = n; z.color = color;
            if (old !== n) { s.tx.forEach(x => { if (x.cat === old) x.cat = n; }); s.bills.forEach(x => { if (x.cat === old) x.cat = n; }); } }
        }, 'Category saved');
        draw();
      };
      if ($('cDel')) $('cDel').onclick = () => {
        const old = c.name;
        act(s => {
          s.cats = s.cats.filter(z => z.name !== old);
          if (!s.cats.some(z => z.name === 'Other')) s.cats.push({ name: 'Other', color: '#8a8a8a' });
          s.tx.forEach(x => { if (x.cat === old) x.cat = 'Other'; }); s.bills.forEach(x => { if (x.cat === old) x.cat = 'Other'; });
        }, `${old} deleted`);
        draw();
      };
    };
    draw();
  },
  import() { openImport(); },
  balances() { balancesSheet(); },
  startover() {
    openSheet(`<h3>Start over</h3>
      <p style="margin:-4px 0 10px">This deletes everything in <b>your</b> budget: transactions, bills and paychecks, cards and loans, categories, pay stubs and settings. You'll start with an empty Checking and Savings.</p>
      <p class="muted" style="margin:0 0 14px">Your sign-in and other people's budgets aren't touched.</p>
      <a class="go alt" style="display:grid;place-items:center;text-decoration:none;margin-bottom:10px" href="api/export">Download a backup first</a>
      <label class="l" for="soC">Type DELETE to confirm</label><input class="field" id="soC" autocomplete="off" autocapitalize="characters">
      <button class="go danger" id="soGo" style="background:var(--red);color:#fff" disabled>Delete everything and start over</button>`, 'soC');
    $('soC').oninput = () => { $('soGo').disabled = $('soC').value.trim().toUpperCase() !== 'DELETE'; };
    $('soGo').onclick = () => {
      if ($('soC').value.trim().toUpperCase() !== 'DELETE') return;
      closeSheet();
      act(s => { for (const k of Object.keys(s)) if (k !== 'rev') delete s[k]; Object.assign(s, { goal: 0, tx: [], bucket: [], bills: [] }); migrate(s); }, 'Everything cleared. Start by setting your balance.');
      tab('home');
    };
  },
  restore() {
    openSheet(`<h3>Restore from backup</h3>
      <p class="muted" style="margin:-6px 0 14px">Pick a PayDar backup (.json). You'll see what's in it before anything changes. Restoring replaces everything in your budget, so download a backup of the current one first if you might want it.</p>
      <label class="go" style="display:grid;place-items:center;cursor:pointer">Choose backup file<input type="file" id="rsFile" accept=".json,application/json" hidden></label>
      <p class="muted late" id="rsErr" style="margin-top:10px"></p>`);
    $('rsFile').onchange = async e => {
      const f = e.target.files[0]; if (!f) return;
      let d;
      try { d = JSON.parse(await f.text()); if (!d || !Array.isArray(d.tx) || !Array.isArray(d.bills)) throw 0; }
      catch { $('rsErr').textContent = 'That isn’t a PayDar backup.'; return; }
      const dates = d.tx.map(x => x.date).filter(Boolean).sort();
      openSheet(`<h3>Replace your budget?</h3>
        <p style="margin:-4px 0 12px">This backup has <b>${d.tx.length} transactions</b>, <b>${d.bills.length} bills and paychecks</b> and <b>${(d.accounts || []).length} accounts</b>${dates.length ? `, from ${esc(short(dates[0]))} to ${esc(short(dates[dates.length - 1]))}` : ''}.</p>
        <p class="muted" style="margin:0 0 14px">Everything currently in your budget will be replaced.</p>
        <button class="go" id="rsGo">Replace with this backup</button>`);
      $('rsGo').onclick = () => {
        const data = JSON.parse(JSON.stringify(d)); delete data.rev;
        closeSheet();
        act(s => { for (const k of Object.keys(s)) if (k !== 'rev') delete s[k]; Object.assign(s, data); migrate(s); }, 'Backup restored');
      };
    };
  },
  cushion() { cushionSheet(); },
  taxadj() { taxAdjSheet(); },
  taxstate() {
    const yr = S.taxYear || String(new Date().getFullYear()), have = RULES?.years?.[yr]?.states || {};
    const stubs = (S.tax?.stubs || []).slice().sort((a, b) => b.payDate.localeCompare(a.payDate)), fromStub = stubs[0] && STATE_CODES[stubs[0].state];
    const cur = S.tax?.state || 'auto';
    const opt = (code, label, sub) => `<button class="row" data-st="${code}"><span class="mid"><b>${label}</b><span class="muted">${sub}</span></span>${code === cur ? '<span class="pos" aria-label="Selected">✓</span>' : ''}</button>`;
    const codes = Object.keys(STATE_NAMES).sort((a, b) => STATE_NAMES[a].localeCompare(STATE_NAMES[b]));
    openSheet(`<h3>State for taxes</h3>
      <p class="muted" style="margin:-6px 0 12px">Where you live and pay state income tax for ${esc(yr)}.</p>
      <div class="list" style="margin-bottom:10px">${opt('auto', 'Use my pay stub', fromStub ? `${STATE_NAMES[fromStub]} on your latest stub` : 'No stub yet')}</div>
      <input class="field" id="stQ" placeholder="Search states" aria-label="Search states" autocomplete="off">
      <div class="list" id="stList">${codes.map(c => opt(c, STATE_NAMES[c], have[c]?.none ? 'No state income tax' : have[c]?.approx ? 'In the tax rules (rough estimate)' : have[c] ? 'In the tax rules' : 'Not in the rules yet: federal only')).join('')}</div>`);
    $('stQ').oninput = () => { const q = $('stQ').value.trim().toLowerCase(); $('stList').querySelectorAll('[data-st]').forEach(r => r.hidden = q && !STATE_NAMES[r.dataset.st].toLowerCase().startsWith(q) && r.dataset.st.toLowerCase() !== q); };
    $('sheetBody').querySelectorAll('[data-st]').forEach(b => b.onclick = () => { const v = b.dataset.st; closeSheet(); act(s => { s.tax ||= {}; s.tax.state = v; }, v === 'auto' ? 'Using your pay stub’s state' : `State set to ${STATE_NAMES[v]}`); });
  },
  fixbal() {
    const a = primary(), b = balances(), cur = b[a.id];
    openSheet(`<h3>Correct ${esc(a.name)} balance</h3>
      <p class="muted" style="margin:-6px 0 12px">Type what your bank shows right now. PayDar shows ${fmt(cur)}${S.bucket.length ? `, plus ${fmt(totals().bucket)} held in the round-up bucket` : ''}. The difference isn't counted as income or spending.</p>
      <input class="field" id="fbA" inputmode="decimal" value="${(cur / 100).toFixed(2)}" aria-label="Balance">
      <button class="go" id="fbGo">Save balance</button>
      <button class="go alt" data-tab="more">Other accounts</button>`, 'fbA');
    $('fbA').select?.();
    $('fbGo').onclick = () => {
      const v = parseFloat(String($('fbA').value).replace(/[$,\s]/g, '')); if (!isFinite(v)) return $('fbA').focus();
      const want = Math.round(v * 100), id = a.id; closeSheet();
      act(s => { const x = s.accounts.find(z => z.id === id), have = balances()[id]; x.setOn = today(); if (want === have) return; x.start = (x.start || 0) + (want - have); x.adj = (x.adj || []).concat({ date: today(), from: have, to: want }).slice(-20); }, 'Balance corrected');
    };
  },
  password() {
    openSheet(`<h3>Change password</h3>
      <label class="l" for="pwC">Current password</label><input class="field" id="pwC" type="password" autocomplete="current-password">
      <label class="l" for="pwN">New password (8+ characters)</label><input class="field" id="pwN" type="password" autocomplete="new-password">
      <p class="muted late" id="pwE" style="min-height:20px"></p>
      <button class="go" id="pwGo">Change password</button>
      <p class="muted" style="font-size:13px;margin-top:8px">Your other devices will be signed out.</p>`, 'pwC');
    $('pwGo').onclick = async () => {
      try { const r = await api('api/auth/password', { method: 'POST', body: JSON.stringify({ current: $('pwC').value, next: $('pwN').value }) }); const j = await r.json(); if (!r.ok) throw new Error(j.error); closeSheet(); toast('Password changed'); }
      catch (e) { $('pwE').textContent = e.message; }
    };
  },
  async people() {
    const draw = async msg => {
      let list = [];
      try { list = (await (await api('api/users')).json()).users || []; } catch {}
      openSheet(`<h3>People</h3>
        <p class="muted" style="margin:-6px 0 12px">Everyone gets their own private budget. Admins can add and remove people.</p>
        <div class="list" style="margin-bottom:14px">${list.map(u => `<div class="row"><span class="mid"><b>${esc(u.name)}${u.admin ? '<span class="tag">ADMIN</span>' : ''}${u.id === ME?.id ? '<span class="tag">YOU</span>' : ''}</b><span class="muted">Since ${esc(short(dstr(new Date(u.created))))}</span></span>
          ${u.id !== ME?.id ? `<button class="link" data-pw="${esc(u.id)}" style="padding:0 8px">Reset</button><button class="link late" data-rm="${esc(u.id)}" data-nm="${esc(u.name)}" style="padding:0 8px">Remove</button>` : ''}</div>`).join('')}</div>
        <p style="font-weight:700;margin-bottom:6px">Add someone</p>
        <label class="l" for="nuN">Username</label><input class="field" id="nuN" autocapitalize="none" autocomplete="off">
        <label class="l" for="nuP">Starting password (8+ characters)</label><input class="field" id="nuP" type="text" autocomplete="off">
        <button class="tog" id="nuA" role="switch" aria-checked="false"><span>Admin<br><span class="muted">Can add and remove people</span></span><i></i></button>
        <p class="muted" id="nuE" style="min-height:20px">${msg ? esc(msg) : ''}</p>
        <button class="go" id="nuGo">Add person</button>`);
      let admin = false;
      $('nuA').onclick = () => { admin = !admin; $('nuA').setAttribute('aria-checked', admin); };
      $('nuGo').onclick = async () => {
        try { const r = await api('api/users', { method: 'POST', body: JSON.stringify({ name: $('nuN').value, password: $('nuP').value, admin }) }); const j = await r.json(); if (!r.ok) throw new Error(j.error); draw(`Added ${j.user.name}. Give them the password; they can change it under More.`); }
        catch (e) { $('nuE').textContent = e.message; }
      };
      $('sheetBody').querySelectorAll('[data-pw]').forEach(b => b.onclick = async () => {
        const pw = Math.random().toString(36).slice(2, 8) + Math.random().toString(36).slice(2, 6);
        try { const r = await api(`api/users/${b.dataset.pw}/password`, { method: 'POST', body: JSON.stringify({ password: pw }) }); if (!r.ok) throw new Error((await r.json()).error); draw(`New password: ${pw}. They'll be signed out everywhere.`); }
        catch (e) { $('nuE').textContent = e.message; }
      });
      $('sheetBody').querySelectorAll('[data-rm]').forEach(b => b.onclick = async () => {
        if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Sure?'; return; }
        try { const r = await api(`api/users/${b.dataset.rm}`, { method: 'DELETE' }); if (!r.ok) throw new Error((await r.json()).error); draw(`Removed ${b.dataset.nm}. Their data is kept on the server, renamed, in case you need it.`); }
        catch (e) { $('nuE').textContent = e.message; }
      });
    };
    draw();
  },
  async signout() {
    try { await api('api/auth/logout', { method: 'POST' }); } catch {}
    try { localStorage.removeItem(CACHE); localStorage.removeItem('paydar.user'); } catch {}
    location.replace('login.html');
  },
};

/* ---------- debt payoff planner ---------- */
// Simulates day by day from today: paychecks and bills on their schedules, everyday spending at your
// recent average, card and loan interest monthly. On each payday whatever is left above the cushion
// and the bills due before the next payday goes to the debt at the top of the list.
const STRATS = {
  free: { name: 'Free up cash', sub: 'Pays off whatever frees the most monthly payment per dollar first' },
  apr: { name: 'Highest APR', sub: 'Least interest overall (avalanche)' },
  small: { name: 'Smallest balance', sub: 'Quick wins first (snowball)' },
};
function debtList() {
  const b = balances();
  return S.accounts.filter(a => isDebt(a) && !a.archived && !a.needsBalance).map(a => {
    const bills = S.bills.filter(x => x.debt === a.id && !x.done);
    const pay = bills.reduce((t, x) => t + x.amt * (x.freq === 'week' ? 4.33 : x.freq === '2week' ? 2.17 : x.freq === 'quarter' ? 1 / 3 : x.freq === 'year' ? 1 / 12 : 1), 0) || a.min || 0;
    return { id: a.id, name: a.name, owed: Math.max(0, -b[a.id]), apr: +a.apr || 0, noApr: !a.plan && (a.apr == null || a.apr === ''), min: Math.round(pay), bills: bills.map(x => x.id), fee: a.fee || 0 };
  }).filter(d => d.owed > 0);
}
// average everyday spending per day from main-account expenses that aren't bills (last 90 days)
function spendPerDay() {
  const from = dstr(new Date(Date.now() - 90 * 864e5)), p = primary().id;
  const list = S.tx.filter(x => x.type === 'exp' && !x.bill && (x.acct || p) === p && x.date >= from && x.date <= today() && !/^(bills|loan|credit card|car)$/i.test(x.cat || ''));
  if (!list.length) return 0;
  const first = list.reduce((m, x) => x.date < m ? x.date : m, today()), days = Math.max(30, -daysFrom(first) + 1);
  return list.reduce((t, x) => t + x.amt, 0) / days;
}
function planDebts(opts = {}) {
  const strat = opts.strat || S.strat || 'free', cushion = opts.cushion ?? S.cushion ?? 0;
  const debts = debtList().map(d => ({ ...d, left: d.owed, paidOn: null, interest: 0 }));
  const byId = Object.fromEntries(debts.map(d => [d.id, d]));
  const startOwed = debts.reduce((t, d) => t + d.owed, 0);
  const p = primary().id, perDay = spendPerDay();
  const its = items().filter(x => !x.acct || x.acct === p);
  if (!debts.length) return { debts, none: true, perDay };
  // every occurrence of every bill and income, up to 6 years out
  const horizon = dstr(new Date(Date.now() + 6 * 365 * 864e5)), occ = {};
  for (const x of its) { let d = x.next, n = 0; while (d && d <= horizon && (!x.end || d <= x.end) && n++ < 700) { (occ[d] ||= []).push(x); d = advance(x, d); } }
  // debts with a minimum but no bill pay it monthly on the 1st
  const loose = debts.filter(d => !d.bills.length && d.min);
  const pays = Object.keys(occ).filter(d => occ[d].some(isPay)).sort();
  let bal = totals().bal, low = bal, lowAt = today(), day = parse(today()), firstExtra = null, interest = 0, done = null, firstNeg = null;
  const series = [], extras = [], order = [];
  const rank = () => debts.filter(d => d.left > 0).sort(strat === 'apr' ? (a, b) => b.apr - a.apr || a.left - b.left
    : strat === 'small' ? (a, b) => a.left - b.left : (a, b) => ((b.min + b.fee) / b.left) - ((a.min + a.fee) / a.left) || b.apr - a.apr);
  const payDebt = (d, amt, ds) => { const x = Math.min(amt, d.left); d.left -= x; bal -= x; if (d.left <= 0.5 && !d.paidOn) { d.left = 0; d.paidOn = ds; order.push(d); } return x; };
  for (let i = 0; i < 6 * 366; i++) {
    const ds = dstr(day);
    if (day.getDate() === 1) {
      for (const d of debts) if (d.left > 0) { const int = d.left * d.apr / 1200 + d.fee; d.left += int; d.interest += int; interest += int; }
      for (const d of loose) if (d.left > 0) payDebt(d, d.min, ds);
      series.push({ m: ds.slice(0, 7), owed: debts.reduce((t, d) => t + d.left, 0) });
    }
    for (const x of occ[ds] || []) {
      if (x.kind === 'income') bal += x.amt;
      else if (x.debt && byId[x.debt]) { if (byId[x.debt].left > 0) payDebt(byId[x.debt], x.amt, ds); }   // freed once paid off
      else bal -= x.amt;
    }
    bal -= perDay;
    if (occ[ds]?.some(isPay)) {
      // keep enough for bills and spending until the next payday, plus the cushion
      const nextPay = pays.find(d => d > ds) || dstr(new Date(day.getTime() + 14 * 864e5));
      let need = cushion + perDay * Math.round((parse(nextPay) - day) / 864e5);
      for (const [d, list] of Object.entries(occ)) if (d > ds && d < nextPay) for (const x of list) if (x.kind !== 'income' && !(x.debt && byId[x.debt] && byId[x.debt].left <= 0)) need += x.amt;
      let extra = Math.floor(bal - need);
      const paid = [];
      while (extra > 100) { const t = rank()[0]; if (!t) break; const x = payDebt(t, extra, ds); extra -= x; paid.push({ name: t.name, id: t.id, amt: x }); }
      if (paid.length) { extras.push({ date: ds, paid }); if (!firstExtra) firstExtra = { date: ds, paid }; }
      if (!firstExtra && ds >= today()) firstExtra = firstExtra || null;
    }
    if (bal < low) { low = bal; lowAt = ds; }
    if (bal < 0 && !firstNeg) firstNeg = ds;
    if (!done && debts.every(d => d.left <= 0)) { done = ds; break; }
    day.setDate(day.getDate() + 1);
  }
  const nextPayday = pays.find(d => d >= today()) || null;
  const forever = its.filter(x => x.kind === 'bill' && x.debt && !byId[x.debt] && S.accounts.find(a => a.id === x.debt && a.needsBalance) && !x.end);
  return { debts, order, done, interest, low, lowAt, series, extras, startOwed, perDay, strat, cushion, nextPayday, firstNeg, forever,
    thisPayday: extras.find(e => e.date === nextPayday) || null, missing: S.accounts.filter(a => isDebt(a) && !a.archived && a.needsBalance), noApr: debts.filter(d => d.noApr) };
}
const monthName = ds => new Date(ds + 'T12:00').toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
function renderDebt() {
  const P = planDebts(), el = $('debtBody');
  const missing = P.missing || S.accounts.filter(a => isDebt(a) && !a.archived && a.needsBalance);
  const fill = missing.length ? `<button class="pill" data-sheet="balances"><span><b>${missing.length} debt${missing.length > 1 ? 's' : ''} need a balance</b><span class="muted">They're left out of the plan until you add one</span></span><span class="link">Fill in ›</span></button>` : '';
  if (P.none) { el.innerHTML = fill + `<div class="list"><div class="empty">No debts with a balance yet.<br>Add a card or loan in Accounts${missing.length ? ', or fill in the balances above' : ''}.</div></div>`; return; }
  const owedNow = P.startOwed;
  const head = P.done ? `<div class="muted">Debt-free by</div><div class="big money">${esc(monthName(P.done))}</div>
      <div class="muted">${fmt(owedNow)} owed now · about ${fmt(Math.round(P.interest))} in interest and fees from here</div>`
    : `<div class="muted">At this pace</div><div class="big" style="font-size:34px">Not paid off within 6 years</div><div class="muted">Your bills and spending use up each paycheck. Lower the cushion or add income to see a date.</div>`;
  // total debt over time
  const pts = P.series, mx = Math.max(owedNow, ...pts.map(s => s.owed), 1);
  const line = pts.length > 1 ? `<svg class="spark" viewBox="0 0 100 56" preserveAspectRatio="none" aria-hidden="true" style="height:70px"><polyline points="${[owedNow, ...pts.map(s => s.owed)].map((v, i, a) => `${(i / (a.length - 1) * 100).toFixed(1)},${(4 + (1 - v / mx) * 48).toFixed(1)}`).join(' ')}" fill="none" stroke="var(--berry)" stroke-width="2.5" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>
      <div class="muted" style="display:flex;justify-content:space-between;font-size:12px"><span>Now</span><span>${P.done ? esc(monthName(P.done)) : ''}</span></div>` : '';
  const tp = P.thisPayday, np = P.nextPayday;
  const action = np ? (tp ? `<b>Payday ${esc(short(np))}: send extra</b>${tp.paid.map(x => `<div style="display:flex;justify-content:space-between"><span>${esc(x.name)}</span><b class="money">${fmt(Math.round(x.amt))}</b></div>`).join('')}<span class="muted">on top of the regular payments, keeping ${fmt(P.cushion)} in checking</span>`
      : `<b>Payday ${esc(short(np))}: just the regular payments</b><span class="muted">Nothing extra yet. Bills before the following payday plus your ${fmt(P.cushion)} cushion use it up.</span>`) : '<b>Add your paycheck in Bills to get payday-by-payday steps.</b>';
  const warn = P.firstNeg ? `<div class="proj" style="border-color:var(--red);margin-bottom:12px"><b class="late">Checking runs out around ${esc(short(P.firstNeg))}</b>
      <span class="muted" style="display:block;margin-top:4px">At these amounts, bills plus everyday spending (${fmt(Math.round(P.perDay * 7))} a week) are more than what comes in, so the dates below can't really happen. Check that your paycheck amount in Bills is current${P.forever.length ? `, and add balances for the ${P.forever.length} plans above so their payments stop when they're paid off` : ''}.</span></div>` : '';
  el.innerHTML = fill + warn + `<div class="proj">${head}${line}
      <div class="split"><span><span class="muted">Lowest checking</span><br><b class="money ${P.low < 0 ? 'late' : ''}">${fmt(Math.round(P.low))}</b> <span class="muted">${esc(short(P.lowAt))}</span></span>
        <span><span class="muted">Everyday spending</span><br><b class="money">${fmt(Math.round(P.perDay * 7))}</b><span class="muted">/week</span></span></div></div>
    <div class="proj" style="margin-top:12px;display:grid;gap:6px">${action}</div>
    <h3 style="font-size:17px;margin:20px 0 8px">How to pick the next debt</h3>
    <div class="opts">${Object.entries(STRATS).map(([k, v]) => `<button data-strat="${k}" aria-pressed="${k === P.strat}">${v.name}</button>`).join('')}</div>
    <p class="muted" style="margin:-4px 0 12px">${STRATS[P.strat].sub}</p>
    <button class="pill" data-sheet="cushion"><span><b>Cushion: ${fmt(P.cushion)}</b><span class="muted">Always kept in checking before anything extra goes to debt</span></span><span class="link">Change</span></button>
    ${P.noApr.length ? `<p class="muted late" style="margin:0 0 10px">${P.noApr.length} debt${P.noApr.length > 1 ? 's have' : ' has'} no APR, so no interest is counted for ${P.noApr.length > 1 ? 'them' : 'it'}.</p>` : ''}
    <div class="date">Payoff order</div>
    <div class="list">${[...P.order, ...P.debts.filter(d => !d.paidOn)].map((d, i) => `<button class="row" data-acct="${esc(d.id)}">
      <span class="ic" style="background:${d.paidOn ? 'var(--mint)' : '#8a8a8a'}">${i + 1}</span>
      <span class="mid"><b>${esc(d.name)}</b><span class="muted">${fmt(d.owed)} · ${d.noApr ? 'no APR' : d.apr + '%'}${d.min ? ' · ' + fmt(d.min) + '/mo' : ''}</span></span>
      <span style="text-align:right"><b>${d.paidOn ? esc(monthName(d.paidOn)) : 'after 6 yrs'}</b></span></button>`).join('')}</div>`;
  el.querySelectorAll('[data-strat]').forEach(b => b.onclick = () => act(s => { s.strat = b.dataset.strat; }));
}
// fill in many balances at once: a list of inputs, or paste "name, balance, APR" lines
function balancesSheet() {
  const debts = S.accounts.filter(a => isDebt(a) && !a.archived).sort((a, b) => (b.needsBalance ? 1 : 0) - (a.needsBalance ? 1 : 0) || a.name.localeCompare(b.name));
  const b = balances();
  openSheet(`<h3>Debt balances</h3>
    <p class="muted" style="margin:-6px 0 12px">What you owe today on each one. APR is optional but makes the plan more accurate.</p>
    <details style="margin-bottom:14px"><summary class="link" style="cursor:pointer">Paste a list instead</summary>
      <p class="muted" style="margin:8px 0">One per line: <b>name, balance, APR</b>. Names must match.</p>
      <textarea class="field" id="bPaste" rows="5" style="padding:10px;min-height:120px;font-size:14px" placeholder="Fortiva, 524.50, 35"></textarea>
      <button class="go alt" id="bApply">Fill in from list</button><p class="muted" id="bMsg"></p></details>
    ${debts.map((a, i) => `<div style="display:grid;grid-template-columns:minmax(0,1fr) 96px 64px;gap:8px;align-items:end">
      <label class="l" for="db${i}" style="grid-column:1/-1;margin:6px 0 2px">${esc(a.name)}</label>
      <input class="field" id="db${i}" inputmode="decimal" placeholder="Balance" value="${a.needsBalance ? '' : (Math.max(0, -b[a.id]) / 100).toFixed(2)}" style="margin:0">
      <input class="field" id="dm${i}" inputmode="decimal" placeholder="Min" aria-label="${esc(a.name)} minimum payment" value="${a.min ? (a.min / 100).toFixed(2) : ''}" style="margin:0">
      <input class="field" id="dr${i}" inputmode="decimal" placeholder="APR" aria-label="${esc(a.name)} APR" value="${a.apr ?? ''}" style="margin:0"></div>`).join('')}
    <button class="go" id="bSave" style="margin-top:16px">Save balances</button>`);
  $('bApply').onclick = () => {
    let n = 0; const miss = [];
    for (const line of $('bPaste').value.split('\n')) {
      const parts = line.split(',').map(t => t.trim()); if (parts.length < 2 || !parts[0]) continue;
      const i = debts.findIndex(a => a.name.toLowerCase() === parts[0].toLowerCase());
      if (i < 0) { miss.push(parts[0]); continue; }
      $('db' + i).value = parts[1].replace(/[$,]/g, ''); if (parts[2]) $('dr' + i).value = parts[2].replace('%', ''); n++;
    }
    $('bMsg').textContent = `Filled in ${n}.` + (miss.length ? ` No match for: ${miss.join(', ')}` : '') + ' Check them, then Save.';
  };
  $('bSave').onclick = () => {
    const vals = debts.map((a, i) => {
      const v = parseFloat(String($('db' + i).value).replace(/[$,\s]/g, '')), r = parseFloat($('dr' + i).value), m = toC($('dm' + i).value);
      return { id: a.id, owe: isFinite(v) ? Math.round(v * 100) : null, apr: isFinite(r) ? r : null, min: m || null };
    });
    closeSheet();
    act(s => {
      const now = balances();
      for (const v of vals) {
        const a = s.accounts.find(z => z.id === v.id); if (!a) continue;
        if (v.apr != null) a.apr = v.apr; if (v.min) a.min = v.min;
        if (v.owe == null) continue;
        a.start = (a.start || 0) + (v.owe - (-now[a.id])); a.needsBalance = false;
      }
    }, 'Balances saved');
  };
}
function cushionSheet() {
  openSheet(`<h3>Checking cushion</h3>
    <p class="muted" style="margin:-6px 0 14px">PayDar keeps this much in checking after each payday's bills before suggesting anything extra for debt. A bigger cushion is safer if you have no overdraft protection.</p>
    <input class="field" id="cuA" inputmode="decimal" value="${((S.cushion || 0) / 100).toFixed(2)}">
    <div class="opts">${[150, 300, 500, 850, 1000].map(v => `<button data-cu="${v}">${fmt(v * 100)}</button>`).join('')}</div>
    <button class="go" id="cuGo">Save</button>`, 'cuA');
  $('sheetBody').querySelectorAll('[data-cu]').forEach(b => b.onclick = () => { $('cuA').value = b.dataset.cu; });
  $('cuGo').onclick = () => { const raw = parseFloat(String($('cuA').value).replace(/[$,\s]/g, '')); const v = isFinite(raw) && raw >= 0 ? Math.round(raw * 100) : 0; closeSheet(); act(s => { s.cushion = v; }, 'Cushion saved'); };
}

/* ---------- calendar ---------- */
let calMonth = today().slice(0, 7), calDay = today();
function renderCalendar() {
  const [y, m] = calMonth.split('-').map(Number), first = new Date(y, m - 1, 1), days = new Date(y, m, 0).getDate();
  const t = today(), end = `${calMonth}-${pad(days)}`;
  // projected bills and pay from today to the end of this month, with the balance after each
  const tl = end >= t ? timeline(Math.max(0, daysFrom(end)) + 1) : { ev: [] };
  const byDay = {};
  for (const e of tl.ev) if (e.due.startsWith(calMonth)) (byDay[e.due] ||= []).push(e);
  // overdue bills belong on today
  for (const e of tl.ev) if (e.due < t && t.startsWith(calMonth)) { (byDay[t] ||= []); if (!byDay[t].includes(e)) byDay[t].push(e); }
  const spent = {};
  for (const x of S.tx) if (x.date.startsWith(calMonth) && x.date <= t && (x.type === 'exp' || (x.type === 'xfer' && x.bill))) spent[x.date] = (spent[x.date] || 0) + x.amt;
  let run = totals().bal; const endBal = {};
  for (let d = 1; d <= days; d++) {
    const ds = `${calMonth}-${pad(d)}`;
    if (ds < t) continue;
    for (const e of tl.ev.filter(e => e.due === ds || (ds === t && e.due < t))) run = e.after;
    endBal[ds] = run;
  }
  const cush = S.cushion || 0, lead = first.getDay();
  const cells = [...Array(lead).fill('<span></span>')];
  for (let d = 1; d <= days; d++) {
    const ds = `${calMonth}-${pad(d)}`, ev = byDay[ds] || [], past = ds < t;
    const bills = ev.filter(e => e.x.kind === 'bill').length, pay = ev.some(e => e.x.kind === 'income');
    const b = endBal[ds], warn = b != null && (b < 0 ? 'neg' : b < cush ? 'low' : '');
    cells.push(`<button class="cd ${past ? 'past' : ''} ${ds === t ? 'today' : ''} ${ds === calDay ? 'sel' : ''} ${warn}" data-cd="${ds}" aria-label="${esc(short(ds))}${bills ? ', ' + bills + ' bills' : ''}${pay ? ', payday' : ''}">
      <span class="n">${d}</span><span class="dots">${pay ? '<i class="p"></i>' : ''}${'<i class="b"></i>'.repeat(Math.min(bills, 3))}${past && spent[ds] ? '<i class="s"></i>' : ''}</span></button>`);
  }
  const sel = byDay[calDay] || [], selPast = calDay < t;
  const dayTx = S.tx.filter(x => x.date === calDay).sort((a, b) => (b.ts || 0) - (a.ts || 0));
  $('bills').innerHTML = `<div class="calhd"><button class="link" data-cm="-1" aria-label="Previous month">‹</button><b>${first.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}</b><button class="link" data-cm="1" aria-label="Next month">›</button></div>
    <div class="cal">${['S', 'M', 'T', 'W', 'T', 'F', 'S'].map(d => `<span class="dow">${d}</span>`).join('')}${cells.join('')}</div>
    <p class="muted" style="font-size:12px;margin:8px 2px 0"><i class="key p"></i> payday <i class="key b"></i> bill <i class="key s"></i> spent · <span class="late">red</span> = balance below ${cush ? 'your cushion' : '$0'}</p>
    <div class="date">${esc(new Date(calDay + 'T12:00').toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' }))}${endBal[calDay] != null ? ` · ends at <span class="money ${endBal[calDay] < 0 ? 'late' : ''}">${fmt(endBal[calDay])}</span>` : ''}</div>
    ${sel.length ? `<div class="list">${sel.map(e => evRow(e)).join('')}</div>` : ''}
    ${calDay >= t ? `<p class="muted" style="margin:10px 4px 0">Safe to spend that day: <b class="money ${safeFrom(calDay).amt < 0 ? 'late' : ''}">${fmt(safeFrom(calDay).amt)}</b></p>` : ''}
    ${dayTx.length ? `<div class="list" style="margin-top:8px">${dayTx.map(txRow).join('')}</div>` : ''}
    ${!sel.length && !dayTx.length ? `<div class="list"><div class="empty">${selPast ? 'Nothing recorded' : 'Nothing due'}</div></div>` : ''}`;
  $('bills').querySelectorAll('[data-cm]').forEach(b => b.onclick = () => { const d = new Date(y, m - 1 + +b.dataset.cm, 1); calMonth = d.getFullYear() + '-' + pad(d.getMonth() + 1); calDay = calMonth === t.slice(0, 7) ? t : calMonth + '-01'; renderCalendar(); });
  $('bills').querySelectorAll('[data-cd]').forEach(b => b.onclick = () => { calDay = b.dataset.cd; renderCalendar(); });
}

/* ---------- reports ---------- */
let repMonth = today().slice(0, 7);
// money in and out of cash accounts for one month: spending by category, debt payments, income
function monthStats(mo) {
  const cashIds = new Set(S.accounts.filter(a => !isDebt(a)).map(a => a.id)), p = primary().id;
  const r = { in: 0, out: 0, cats: {}, debt: 0 };
  for (const x of S.tx) {
    if (!x.date.startsWith(mo)) continue;
    if (x.type === 'inc' && cashIds.has(x.acct || p)) r.in += x.amt;
    else if (x.type === 'exp') { r.out += x.amt; r.cats[x.cat || 'Other'] = (r.cats[x.cat || 'Other'] || 0) + x.amt; }
    else if (x.type === 'xfer' && cashIds.has(x.from) && !cashIds.has(x.to)) { r.out += x.amt; r.debt += x.amt; r.cats['Debt payments'] = (r.cats['Debt payments'] || 0) + x.amt; }
  }
  return r;
}
function renderReports() {
  const el = $('hist'), [y, m] = repMonth.split('-').map(Number);
  const prevMo = (() => { const d = new Date(y, m - 2, 1); return d.getFullYear() + '-' + pad(d.getMonth() + 1); })();
  const cur = monthStats(repMonth), prev = monthStats(prevMo), net = cur.in - cur.out;
  // last six months, income vs spending
  const six = [...Array(6)].map((_, i) => { const d = new Date(y, m - 6 + i, 1), mo = d.getFullYear() + '-' + pad(d.getMonth() + 1); return { mo, label: d.toLocaleDateString('en-US', { month: 'short' }), ...monthStats(mo) }; });
  const mx = Math.max(1, ...six.flatMap(s => [s.in, s.out]));
  const cats = Object.entries(cur.cats).sort((a, b) => b[1] - a[1]), top = cats[0]?.[1] || 1;
  const delta = (a, b) => { if (!b) return ''; const d = a - b, pct = Math.round(d / b * 100); if (!pct) return ''; return `<span class="${d > 0 ? 'late' : 'pos'}" style="font-size:12px">${d > 0 ? '▲' : '▼'} ${Math.abs(pct)}%</span>`; };
  el.innerHTML = `<div class="calhd"><button class="link" data-rm="-1" aria-label="Previous month">‹</button><b>${new Date(y, m - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}</b><button class="link" data-rm="1" aria-label="Next month" ${repMonth >= today().slice(0, 7) ? 'disabled style="opacity:.25"' : ''}>›</button></div>
    <div class="proj"><div class="split" style="margin:0;justify-content:space-between">
      <span><span class="muted">Came in</span><br><b class="money pos" style="font-size:20px">${fmt(cur.in)}</b></span>
      <span><span class="muted">Went out</span><br><b class="money" style="font-size:20px">${fmt(cur.out)}</b> ${delta(cur.out, prev.out)}</span>
      <span><span class="muted">Left over</span><br><b class="money ${net < 0 ? 'late' : ''}" style="font-size:20px">${fmt(net)}</b></span></div>
      <div class="bars" role="img" aria-label="Income and spending, last six months">${six.map(s => `<div class="bar ${s.mo === repMonth ? 'on' : ''}"><div class="pair"><i class="bi" style="height:${(s.in / mx * 100).toFixed(1)}%"></i><i class="bo" style="height:${(s.out / mx * 100).toFixed(1)}%"></i></div><span>${s.label}</span></div>`).join('')}</div>
      <p class="muted" style="font-size:12px;margin:6px 0 0"><i class="key p"></i> came in <i class="key o"></i> went out</p></div>
    <div class="date">By category${prev.out ? ' · compared with ' + new Date(y, m - 2, 1).toLocaleDateString('en-US', { month: 'long' }) : ''}</div>
    ${cats.length ? `<div class="list" style="padding:6px 16px">${cats.map(([c, v]) => `<div class="crow"><span>${esc(c)}</span><div class="track"><i style="width:${(v / top * 100).toFixed(1)}%;background:${c === 'Debt payments' ? 'var(--berry)' : catColor(c)}"></i></div><span class="money">${fmt(v)} ${delta(v, prev.cats[c])}</span></div>`).join('')}</div>`
      : '<div class="list"><div class="empty">Nothing recorded this month.</div></div>'}`;
  el.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { const d = new Date(y, m - 1 + +b.dataset.rm, 1); repMonth = d.getFullYear() + '-' + pad(d.getMonth() + 1); renderReports(); });
}

/* ---------- tax estimator ---------- */
// Upload pay stubs; PayDar keeps the numbers (never the PDF or your name) and projects the year:
// federal and state income tax on wages, compared with what's being withheld.
let RULES = null;
async function loadRules() { try { const r = await api('api/tax-rules'); if (r.ok) RULES = await r.json(); } catch {} return RULES; }
function bracketTax(income, brackets) {
  let tax = 0, low = 0;
  for (const [top, rate] of brackets) {
    const hi = top == null ? Infinity : top;
    if (income > low) tax += (Math.min(income, hi) - low) * rate / 100;
    low = hi; if (income <= hi) break;
  }
  return Math.round(tax);
}
const STATE_NAMES = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming' };
const STATE_CODES = Object.fromEntries(Object.entries(STATE_NAMES).map(([c, n]) => [n, c]));
// the state to estimate: chosen in settings, else the one on the latest stub
const taxState = last => (S.tax?.state && S.tax.state !== 'auto') ? S.tax.state : (last && STATE_CODES[last.state]) || null;
function taxEstimate(year) {
  const T = S.tax || {}, stubs = (T.stubs || []).filter(s => s.payDate.startsWith(year)).sort((a, b) => a.payDate.localeCompare(b.payDate));
  const last = stubs[stubs.length - 1];
  const rules = RULES?.years?.[year];
  if (!last) return { year, none: true, rules };
  // checks left this year: the paycheck schedule after the stub's pay date, unless set by hand
  const pay = S.bills.find(x => isPay(x));
  let left = 0;
  if (T.left?.[year] != null) left = T.left[year];
  else { let d = last.payDate, f = pay || { freq: '2week' }; for (let i = 0; i < 60; i++) { d = advance(f, d); if (!d || !d.startsWith(year)) break; left++; } }
  const per = k => last[k].cur, ytd = k => last[k].ytd;
  const extra = T.extra?.[year] || 0;               // bonuses or other wages still to come (taxable)
  const wages = ytd('taxable') + left * per('taxable') + extra;
  const fedWh = ytd('fed') + left * per('fed') + Math.round(extra * 0.22);
  const stWh = ytd('stateWh') + left * per('stateWh') + Math.round(extra * 0.055);
  const out = { year, last, left, wages, fedWh, stWh, extra, rules };
  if (!rules) return { ...out, noRules: true };
  const F = rules.federal.single, fedTaxable = Math.max(0, wages - F.std);
  out.fedTax = bracketTax(fedTaxable, F.brackets);
  out.fedStd = F.std; out.fedTaxable = fedTaxable; out.fed = fedWh - out.fedTax;
  const code = taxState(last), SR = code && rules.states?.[code], St = SR?.single;
  out.stCode = code; out.stAuto = !(T.state && T.state !== 'auto');
  if (SR?.none) { out.stName = SR.name; out.stNone = true; out.stStd = 0; out.stTaxable = 0; out.stTax = 0; out.st = stWh; }
  else if (St) {
    // std: cents, or 'federal' to use this year's federal standard deduction
    const std = St.std === 'federal' ? F.std : (St.std || 0);
    let ex = St.exemption || 0, cr = St.credit || 0;
    if (St.exPhase) ex = Math.max(0, ex - Math.max(0, wages - St.exPhase.start) * St.exPhase.rate);
    if (St.creditPhase) cr = Math.max(0, cr - Math.max(0, wages - St.creditPhase.start) * St.creditPhase.rate);
    const stTaxable = Math.max(0, wages - std - ex);
    out.stName = SR.name; out.stStd = Math.round(std + ex); out.stTaxable = stTaxable; out.stCredit = Math.round(cr);
    out.stTax = Math.max(0, bracketTax(stTaxable, St.brackets) - out.stCredit); out.st = stWh - out.stTax;
  } else out.stMissing = (code && STATE_NAMES[code]) || last.state || 'Your state';
  out.stNotes = SR?.notes || []; out.stApprox = !!SR?.approx;
  return out;
}
function renderTax() {
  const el = $('taxBody'), now = new Date().getFullYear();
  const years = [...new Set([String(now), ...((S.tax?.stubs) || []).map(s => s.payDate.slice(0, 4))])].sort().reverse();
  const yr = S.taxYear && years.includes(S.taxYear) ? S.taxYear : years[0];
  const E = taxEstimate(yr);
  const res = (v, who) => v >= 0 ? `<span class="pos">${fmt(v)} back</span>` : `<span class="late">${fmt(-v)} owed</span>`;
  const upload = `<label class="go" style="display:grid;place-items:center;cursor:pointer;margin-top:12px">Upload a pay stub (PDF)<input type="file" id="stubFile" accept="application/pdf,.pdf" hidden></label>
    <p class="muted" id="stubMsg" style="margin-top:8px">Easiest: attach the stub when you mark a paycheck received in Bills. Stubs are read on this device; PayDar keeps only the numbers, not the file or your name and address.</p>`;
  const yrs = years.length > 1 ? `<div class="seg">${years.map(y => `<button data-ty="${y}" aria-pressed="${y === yr}">${y}</button>`).join('')}</div>` : '';
  const rulesNote = `<div class="list" style="margin-top:18px"><button class="row" id="rulesBtn"><span class="mid"><b>Tax rules</b><span class="muted">${RULES ? `Version ${esc(RULES.version)} · years ${Object.keys(RULES.years || {}).map(esc).join(', ')}` : 'Not loaded'}</span></span><span class="link">Update</span></button></div>
    <p class="muted" id="rulesMsg" style="margin-top:8px"></p>`;
  if (E.none) { el.innerHTML = yrs + `<div class="proj"><b>No pay stubs for ${esc(yr)} yet</b><p class="muted" style="margin:6px 0 0">Upload your latest stub. Its year-to-date totals are enough to estimate your refund or what you'll owe.</p></div>` + upload + rulesNote; wire(); return; }
  if (E.noRules) { el.innerHTML = yrs + `<div class="proj" style="border-color:var(--red)"><b class="late">No ${esc(yr)} tax rules yet</b><p class="muted" style="margin:6px 0 0">Tap Update below to get the latest rules file. Rules for a new year are usually published in October or November.</p></div>` + upload + rulesNote; wire(); return; }
  const total = E.fed + (E.st ?? 0);
  const line = (a, b, cls = '') => `<div style="display:flex;justify-content:space-between;gap:12px;padding:5px 0;border-top:1px solid var(--line)"><span class="muted">${a}</span><b class="money ${cls}">${b}</b></div>`;
  el.innerHTML = yrs + `<div class="proj">
      <div class="muted">${esc(yr)} estimate, ${E.year < now ? 'final year' : 'projected to Dec 31'}</div>
      <div class="big money">${total >= 0 ? fmt(total) + ' back' : fmt(-total) + ' owed'}</div>
      <div class="split"><span><span class="muted">Federal</span><br><b class="money">${res(E.fed)}</b></span>
        ${E.st != null ? `<span><span class="muted">${esc(E.stName)}</span><br><b class="money">${E.stNone && !E.st ? '<span class="muted">No state tax</span>' : res(E.st)}</b></span>` : `<span><span class="muted">State</span><br><b class="muted">${esc(E.stMissing)} not in rules</b></span>`}</div></div>
    <div class="proj" style="margin-top:12px">
      <b>From your ${esc(short(E.last.payDate))} stub</b>
      ${line('Taxable wages so far', fmt(E.last.taxable.ytd))}
      ${line(`Plus ${E.left} more check${E.left === 1 ? '' : 's'} at ${fmt(E.last.taxable.cur)}`, fmt(E.left * E.last.taxable.cur))}
      ${E.extra ? line('Plus bonuses / other wages', fmt(E.extra)) : ''}
      ${line('Projected taxable wages', fmt(E.wages))}
      <b style="display:block;margin-top:12px">Federal</b>
      ${line('Standard deduction', '−' + fmt(E.fedStd))}
      ${line('Tax on ' + fmt(E.fedTaxable), fmt(E.fedTax))}
      ${line('Withheld (projected)', fmt(E.fedWh))}
      ${E.stNone ? `<b style="display:block;margin-top:12px">${esc(E.stName)}</b>${line('No state income tax on wages', fmt(0))}${E.stWh ? line('Withheld (projected), all back', fmt(E.stWh)) : ''}` : E.st != null ? `<b style="display:block;margin-top:12px">${esc(E.stName)}</b>
      ${line('Standard deduction + exemption', '−' + fmt(E.stStd))}
      ${line('Tax on ' + fmt(E.stTaxable), fmt(E.stTax + (E.stCredit || 0)))}
      ${E.stCredit ? line('State credit', '−' + fmt(E.stCredit)) : ''}
      ${line('Withheld (projected)', fmt(E.stWh))}` : ''}
    </div>
    ${E.stNotes?.length ? `<div class="muted" style="font-size:13px;margin:10px 2px 0;display:grid;gap:4px">${E.stApprox ? '<b>This state is estimated roughly.</b>' : ''}${E.stNotes.map(n => `<span>${esc(n)}</span>`).join('')}</div>` : ''}
    <button class="pill" data-sheet="taxstate" style="margin-top:12px"><span><b>State: ${esc(E.stName || E.stMissing || 'none')}</b><span class="muted">${E.stAuto ? 'From your pay stub' : 'Chosen in settings'}</span></span><span class="link">Change</span></button>
    ${E.stMissing ? `<p class="muted late" style="margin:-4px 0 12px">${esc(E.stMissing)} isn't in the tax rules yet, so only federal is estimated. Rules can be added to tax-rules.json in your repo.</p>` : ''}
    <button class="pill" data-sheet="taxadj"><span><b>Adjust the projection</b><span class="muted">Checks left, bonuses still coming</span></span><span class="link">Edit</span></button>
    <p class="muted">An estimate for wages only, single filer. It doesn't include other income, tax credits or itemized deductions. Not tax advice.</p>` + upload +
    `<div class="date">Stubs saved</div><div class="list">${(S.tax.stubs || []).filter(s => s.payDate.startsWith(yr)).sort((a, b) => b.payDate.localeCompare(a.payDate)).map(s => `<button class="row" data-stub="${esc(s.payDate)}"><span class="mid"><b>${esc(short(s.payDate))}</b><span class="muted">Gross ${fmt(s.gross.cur)} · YTD ${fmt(s.gross.ytd)}</span></span><span class="muted">Remove</span></button>`).join('')}</div>` + rulesNote;
  wire();
  function wire() {
    el.querySelectorAll('[data-ty]').forEach(b => b.onclick = () => act(s => { s.taxYear = b.dataset.ty; }));
    el.querySelectorAll('[data-stub]').forEach(b => b.onclick = () => act(s => { s.tax.stubs = s.tax.stubs.filter(z => z.payDate !== b.dataset.stub); }, 'Stub removed'));
    if ($('stubFile')) $('stubFile').onchange = e => readStub(e.target.files[0]);
    $('rulesBtn').onclick = async () => {
      $('rulesMsg').textContent = 'Checking for new rules…';
      try { const r = await api('api/tax-rules/update', { method: 'POST' }); const j = await r.json(); if (!r.ok) throw new Error(j.error);
        await loadRules(); renderTax(); $('rulesMsg').textContent = `Up to date: version ${j.version}, years ${j.years.join(', ')}.`; }
      catch (err) { $('rulesMsg').textContent = (err.message || 'Could not update.') + ' The rules shipped with the app are still used.'; }
    };
  }
}
async function parseStubFile(file) {
  const pdfjs = await import('./vendor/pdfjs/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = './vendor/pdfjs/pdf.worker.min.mjs';
  const { readStubText, parseStub } = await import('./stub.js');
  return parseStub(await readStubText(pdfjs, new Uint8Array(await file.arrayBuffer())));
}
// ctx: { bill, due } when marking a paycheck received, { tx } for one already recorded, {} from Taxes
async function readStub(file, ctx = {}, msgEl = 'stubMsg') {
  if (!file) return;
  if ($(msgEl)) $(msgEl).textContent = 'Reading your stub…';
  let st;
  try { st = await parseStubFile(file); }
  catch (err) { if ($(msgEl)) $(msgEl).textContent = (err.message || 'Could not read that PDF.') + ' Make sure it is the earnings statement PDF.'; return; }
  const bill = ctx.bill && S.bills.find(x => x.id === ctx.bill), tx = ctx.tx && S.tx.find(x => x.id === ctx.tx);
  // an imported paycheck isn't linked to its schedule; match it by name
  const newest = !(S.tax?.stubs || []).some(z => z.payDate > st.payDate), pays = S.bills.filter(x => isPay(x) && !x.done);
  const payBill = bill || (tx && (S.bills.find(x => x.id === tx.bill) || S.bills.find(x => isPay(x) && x.name.toLowerCase() === (tx.note || '').toLowerCase())))
    || (newest && pays.length === 1 ? pays[0] : null);   // uploaded from the tax page: your one paycheck
  const target = ctx.due || tx?.date, off = target ? Math.abs(Math.round((parse(st.payDate) - parse(target)) / 864e5)) : 0;
  const opt = { record: !!bill && off <= 5, future: !!payBill && newest && payBill.amt !== st.net.cur, amount: !!tx && off <= 5 };
  const row = (a, v) => `<div style="display:flex;justify-content:space-between;padding:6px 0;border-top:1px solid var(--line)"><span class="muted">${a}</span><span class="money"><b>${fmt(v.cur)}</b> <span class="muted">· ${fmt(v.ytd)} YTD</span></span></div>`;
  const tog = (k, t, sub) => `<button class="tog" data-so="${k}" role="switch" aria-checked="${opt[k]}"><span>${t}<br><span class="muted">${sub}</span></span><i></i></button>`;
  openSheet(`<h3>Pay stub for ${esc(short(st.payDate))}</h3>
    ${off > 5 ? `<p class="late" style="margin:-6px 0 10px;font-weight:600">This stub's pay date is ${esc(short(st.payDate))}, but this paycheck is ${esc(short(target))}. Check you picked the right stub.</p>` : ''}
    <div style="display:flex;justify-content:space-between;align-items:baseline;margin:-4px 0 8px"><span class="muted">Net pay (what was deposited)</span><b class="money" style="font-size:22px">${fmt(st.net.cur)}</b></div>
    ${bill ? tog('record', `Mark ${esc(bill.name)} received`, `${fmt(st.net.cur)} for ${esc(short(ctx.due))}`) : ''}
    ${tx ? tog('amount', `Set this paycheck to ${fmt(st.net.cur)}`, `It's recorded as ${fmt(tx.amt)} now`) : ''}
    ${payBill && newest && payBill.amt !== st.net.cur ? tog('future', `Set ${esc(payBill.name)} to ${fmt(st.net.cur)}`, `Future paychecks are ${fmt(payBill.amt)} now`) : ''}
    <details style="margin:6px 0 4px"><summary class="link" style="cursor:pointer">Everything read from the stub</summary>
      ${row('Gross pay', st.gross)}${row('Federal withheld', st.fed)}${st.state ? row(esc(st.state) + ' withheld', st.stateWh) : ''}
      ${row('Social Security', st.ss)}${row('Medicare', st.med)}${row('401(k)', st.k401)}${row('Medical, FSA (pre-tax)', st.pretax)}${row('Taxable wages', st.taxable)}${row('Net pay', st.net)}</details>
    <p class="muted" style="font-size:13px">The stub's totals also go into your tax estimate. Only the numbers are saved.</p>
    <button class="go" id="stGo">Save</button>`);
  $('sheetBody').querySelectorAll('[data-so]').forEach(z => z.onclick = () => { opt[z.dataset.so] = !opt[z.dataset.so]; z.setAttribute('aria-checked', opt[z.dataset.so]); });
  $('stGo').onclick = () => {
    const ids = { tx: uid(), b: uid(), date: ctx.due && ctx.due <= today() ? ctx.due : today() }, net = st.net.cur;
    closeSheet();
    act(s => {
      s.tax ||= {}; s.tax.stubs = (s.tax.stubs || []).filter(z => z.payDate !== st.payDate).concat(st); s.taxYear = st.payDate.slice(0, 4);
      if (bill && opt.record) { settle(s, bill.id, ctx.due, net, ids); const t = s.tx.find(z => z.id === ids.tx); if (t) t.stub = st.payDate; }
      if (tx) { const t = s.tx.find(z => z.id === tx.id); if (t) { t.stub = st.payDate; if (opt.amount) t.amt = net; } }
      const b = payBill && s.bills.find(z => z.id === payBill.id);
      if (b && opt.future) b.amt = net;
    }, bill && opt.record ? `${bill.name} received · stub saved` : 'Stub saved');
  };
}
function taxAdjSheet() {
  const yr = S.taxYear || String(new Date().getFullYear()), E = taxEstimate(yr), T = S.tax || {};
  openSheet(`<h3>Adjust ${esc(yr)} projection</h3>
    <label class="l" for="txL">Paychecks still to come this year</label><input class="field" id="txL" inputmode="numeric" value="${E.left ?? ''}">
    <label class="l" for="txE">Bonuses or extra wages still to come (taxable)</label><input class="field" id="txE" inputmode="decimal" value="${T.extra?.[yr] ? (T.extra[yr] / 100).toFixed(2) : ''}" placeholder="$0.00">
    <button class="go" id="txGo">Save</button><button class="go alt" id="txAuto">Count checks from my pay schedule</button>`);
  const save = auto => {
    const l = parseInt($('txL').value, 10), e = toC($('txE').value); closeSheet();
    act(s => { s.tax ||= {}; s.tax.left ||= {}; s.tax.extra ||= {};
      if (auto || !isFinite(l)) delete s.tax.left[yr]; else s.tax.left[yr] = l; s.tax.extra[yr] = e; }, 'Saved');
  };
  $('txGo').onclick = () => save(false); $('txAuto').onclick = () => save(true);
}

/* ---------- import from Neko (CSV export) ---------- */
function parseCSV(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim()));
}
const DEBT_CATS = { 'loan': 'loan', 'credit card': 'credit', 'car': 'loan' };
// "ends 6/28/29", "ends 2027-03-15" -> 'YYYY-MM-DD'
function endFromNote(n) {
  const m = /ends?\s+(\d{1,2})\/(\d{1,2})\/(\d{2,4})/i.exec(n || '') || /ends?\s+(\d{4})-(\d\d)-(\d\d)/i.exec(n || '');
  if (!m) return null;
  if (m[1].length === 4) return `${m[1]}-${m[2]}-${m[3]}`;
  const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
  return `${y}-${pad(m[1])}-${pad(m[2])}`;
}
// Turn a Neko export into a plan: accounts, transactions, recurring bills and income, debts.
function planNeko(text) {
  const rows = parseCSV(text.replace(/^﻿/, ''));
  const head = (rows.shift() || []).map(h => h.trim().toLowerCase());
  const col = n => head.indexOf(n);
  const ix = { date: col('posted date'), type: col('transaction type'), desc: col('description'), amt: col('amount'), acct: col('account'), cat: col('category'), notes: col('notes') };
  if (ix.date < 0 || ix.amt < 0 || ix.desc < 0) throw new Error('This doesn’t look like a Neko export (it needs Posted Date, Description and Amount columns).');
  const recs = rows.map(r => ({ date: (r[ix.date] || '').trim(), type: (r[ix.type] || '').trim().toLowerCase(), desc: (r[ix.desc] || '').trim(),
    amt: Math.round(parseFloat(r[ix.amt]) * 100), acct: (r[ix.acct] || '').trim() || 'Checking', cat: (r[ix.cat] || '').trim(), notes: (r[ix.notes] || '').trim() }))
    .filter(r => /^\d{4}-\d\d-\d\d$/.test(r.date) && isFinite(r.amt) && r.amt !== 0 && r.desc);
  if (!recs.length) throw new Error('No transactions found in that file.');
  const acctNames = [...new Set(recs.map(r => r.acct))];
  const seen = new Set(S.tx.filter(x => x.src).map(x => x.src));
  const key = r => `neko|${r.date}|${r.desc}|${r.amt}|${r.acct}`;
  // pair transfers: same day, same description, opposite amounts, different accounts
  const used = new Set(), tx = [], counts = {};
  recs.forEach((r, i) => {
    if (used.has(i)) return;
    // identical rows on the same day are real (two rent payments); number them so each gets its own key
    const k0 = key(r); counts[k0] = (counts[k0] || 0) + 1; const src = counts[k0] > 1 ? `${k0}|${counts[k0]}` : k0;
    if (r.type === 'transfer') {
      const j = recs.findIndex((o, k) => k !== i && !used.has(k) && o.type === 'transfer' && o.date === r.date && o.desc === r.desc && o.amt === -r.amt && o.acct !== r.acct);
      if (j >= 0) { used.add(i); used.add(j); const out = r.amt < 0 ? r : recs[j], inn = r.amt < 0 ? recs[j] : r;
        tx.push({ kind: 'xfer', date: r.date, desc: r.desc, amt: Math.abs(r.amt), from: out.acct, to: inn.acct, src }); return; }
    }
    used.add(i);
    tx.push({ kind: r.amt > 0 ? 'inc' : 'exp', date: r.date, desc: r.desc, amt: Math.abs(r.amt), acct: r.acct, cat: r.cat, type: r.type, notes: r.notes, src });
  });
  const fresh = tx.filter(t => !seen.has(t.src));
  // recurring bills: anything marked Bill that shows up at least twice, plus every loan or card payment
  const groups = {};
  recs.filter(r => r.type === 'bill' && r.amt < 0).forEach(r => (groups[r.desc] ||= []).push(r));
  const have = new Set(S.bills.map(b => b.name.toLowerCase()));
  const bills = Object.entries(groups).map(([name, list]) => {
    list.sort((a, b) => a.date.localeCompare(b.date));
    const last = list[list.length - 1], end = list.map(r => endFromNote(r.notes)).find(Boolean) || null;
    const cat = last.cat || 'Bills', debtType = DEBT_CATS[cat.toLowerCase()] || null;
    return { name, amt: Math.abs(last.amt), next: advance({ freq: 'month', anchor: parse(last.date).getDate() }, last.date), n: list.length, cat, debtType, end, acct: last.acct, exists: have.has(name.toLowerCase()) };
  }).filter(b => b.n >= 2 || b.debtType);
  // repeating income: the same name at a steady weekly, every-2-weeks or monthly rhythm
  const inc = {};
  recs.filter(r => r.amt > 0 && r.type === 'income').forEach(r => (inc[r.desc] ||= []).push(r));
  const income = Object.entries(inc).map(([name, list]) => {
    const ds = [...new Set(list.map(r => r.date))].sort();
    if (ds.length < 3) return null;
    const gaps = ds.slice(1).map((d, i) => Math.round((parse(d) - parse(ds[i])) / 864e5)).sort((a, b) => a - b);
    const g = gaps[Math.floor(gaps.length / 2)];
    const freq = g >= 6 && g <= 8 ? 'week' : g >= 13 && g <= 15 ? '2week' : g >= 27 && g <= 33 ? 'month' : null;
    if (!freq) return null;
    const last = ds[ds.length - 1], f = { freq, anchor: parse(last).getDate() };
    let next = advance(f, last);
    while (next < today()) next = advance(f, next);
    return { name, amt: list.filter(r => r.date === last)[0].amt, freq, next, n: ds.length,
      paycheck: /pay ?check|payroll|salary|wages/i.test(name), acct: list[0].acct, exists: have.has(name.toLowerCase()) };
  }).filter(Boolean);
  return { recs, acctNames, tx, fresh, bills, income, cats: [...new Set(recs.map(r => r.cat).filter(Boolean))] };
}
function openImport() {
  openSheet(`<h3>Import from Neko</h3>
    <p class="muted" style="margin:-6px 0 14px">In Neko, export your transactions as CSV, then pick the file here. You'll see what was found before anything is saved.</p>
    <label class="go" style="display:grid;place-items:center;cursor:pointer">Choose CSV file<input type="file" id="iFile" accept=".csv,text/csv" hidden></label>
    <p class="muted" id="iErr" style="color:var(--red);margin-top:10px"></p>`);
  $('iFile').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try { reviewImport(planNeko(await f.text())); } catch (err) { $('iErr').textContent = err.message || 'Could not read that file.'; }
  };
}
function reviewImport(P) {
  const newBills = P.bills.filter(b => !b.exists), newInc = P.income.filter(b => !b.exists);
  const debts = newBills.filter(b => b.debtType), plain = newBills.filter(b => !b.debtType);
  const opt = { hist: true, bills: true, inc: true, debts: true };
  const bal = balances(), existing = name => S.accounts.find(a => a.name.toLowerCase() === name.toLowerCase() && !isDebt(a));
  const dates = P.recs.map(r => r.date).sort();
  const list = (xs, f) => xs.length ? xs.slice(0, 4).map(f).join(', ') + (xs.length > 4 ? ` and ${xs.length - 4} more` : '') : 'none found';
  const tog = (k, t, sub) => `<button class="tog" data-o="${k}" role="switch" aria-checked="true"><span>${t}<br><span class="muted">${sub}</span></span><i></i></button>`;
  openSheet(`<h3>Ready to import</h3>
    ${tog('hist', `${P.fresh.length} transactions`, P.tx.length - P.fresh.length ? `${P.tx.length - P.fresh.length} already imported will be skipped` : `${short(dates[0])} to ${short(dates[dates.length - 1])}`)}
    ${tog('bills', `${plain.length} recurring bills`, list(plain, x => esc(x.name)))}
    ${tog('debts', `${debts.length} loans and cards`, 'Added as bills and as debts for the payoff planner. You can add balances and APRs afterward.')}
    ${tog('inc', `${newInc.length} repeating income`, list(newInc, x => `${esc(x.name)} (${FREQ[x.freq].toLowerCase()})`))}
    <p style="font-weight:700;margin:16px 0 4px">Your balances right now</p>
    <p class="muted" style="margin:0 0 10px">So PayDar matches your bank today. Leave one blank to keep what PayDar has.</p>
    ${P.acctNames.map((n, i) => { const a = existing(n); return `<label class="l" for="ib${i}">${esc(n)}</label><input class="field" id="ib${i}" inputmode="decimal" placeholder="${a ? fmt(bal[a.id]) : '$0.00'}">`; }).join('')}
    <button class="go" id="iGo">Import</button>`);
  $('sheetBody').querySelectorAll('[data-o]').forEach(z => z.onclick = () => { opt[z.dataset.o] = !opt[z.dataset.o]; z.setAttribute('aria-checked', opt[z.dataset.o]); });
  $('iGo').onclick = () => {
    const want = P.acctNames.map((n, i) => { const v = parseFloat(String($('ib' + i).value).replace(/[$,\s]/g, '')); return isFinite(v) ? Math.round(v * 100) : null; });
    const ids = Object.fromEntries(P.acctNames.map(n => [n, existing(n)?.id || uid()]));
    const debtIds = Object.fromEntries(debts.map(d => [d.name, uid()]));
    const txIds = P.fresh.map(() => uid()), billIds = newBills.map(() => uid()), incIds = newInc.map(() => uid());
    closeSheet();
    act(s => {
      P.acctNames.forEach(n => { if (!s.accounts.some(a => a.id === ids[n])) s.accounts.push({ id: ids[n], name: n, type: /sav/i.test(n) ? 'savings' : /cash/i.test(n) ? 'cash' : 'checking', start: 0 }); });
      P.cats.forEach(c => { if (!s.cats.some(z => z.name.toLowerCase() === c.toLowerCase())) s.cats.push({ name: c, color: PALETTE[s.cats.length % PALETTE.length] }); });
      const catName = c => s.cats.find(z => z.name.toLowerCase() === (c || '').toLowerCase())?.name || '';
      if (opt.hist) {
        const have = new Set(s.tx.map(x => x.src).filter(Boolean));
        P.fresh.forEach((t, i) => {
          if (have.has(t.src)) return;
          const base = { id: txIds[i], ts: Date.parse(t.date) + i, amt: t.amt, note: t.desc, date: t.date, src: t.src };
          if (t.kind === 'xfer') s.tx.push({ ...base, type: 'xfer', from: ids[t.from], to: ids[t.to], cat: 'Transfer' });
          else s.tx.push({ ...base, type: t.kind, acct: ids[t.acct], cat: t.kind === 'inc' ? 'Income' : catName(t.cat) || (t.type === 'bill' ? 'Bills' : 'Other') });
        });
      }
      if (opt.debts) debts.forEach(d => { if (!s.accounts.some(a => a.id === debtIds[d.name])) s.accounts.push({ id: debtIds[d.name], name: d.name, type: d.debtType, start: 0, min: d.amt, needsBalance: true, end: d.end || undefined }); });
      newBills.forEach((x, i) => {
        if (x.debtType ? !opt.debts : !opt.bills) return;
        if (s.bills.some(z => z.name.toLowerCase() === x.name.toLowerCase())) return;
        s.bills.push({ id: billIds[i], kind: 'bill', name: x.name, amt: x.amt, next: x.next, freq: 'month', anchor: parse(x.next).getDate(), auto: false, cat: catName(x.cat) || 'Bills',
          acct: ids[x.acct], debt: x.debtType ? debtIds[x.name] : undefined, end: x.end || undefined, history: [] });
      });
      if (opt.inc) newInc.forEach((x, i) => {
        if (s.bills.some(z => z.name.toLowerCase() === x.name.toLowerCase())) return;
        s.bills.push({ id: incIds[i], kind: 'income', name: x.name, amt: x.amt, next: x.next, freq: x.freq, anchor: parse(x.next).getDate(), auto: false, paycheck: x.paycheck, acct: ids[x.acct], history: [] });
      });
      // line the balances up with what the person typed
      const now = balances();
      P.acctNames.forEach((n, i) => { if (want[i] == null) return; const a = s.accounts.find(z => z.id === ids[n]); a.start = (a.start || 0) + (want[i] - now[a.id]); });
    }, 'Import finished');
  };
}

/* ---------- bucket decisions ---------- */
$('move').onclick = () => {
  const amt = totals().bucket; if (!amt) return;
  const id = uid(), d = today(), n = S.bucket.length, ts = Date.now();
  act(s => { const a = s.bucket.reduce((t, b) => t + b.amt, 0); if (!a) return; s.tx.push({ id, ts, type: 'xfer', ru: true, from: primary().id, to: savingsAcct().id, amt: a, cat: 'Savings', note: `Round-ups (${n})`, date: d }); s.bucket = []; }, `${fmt(amt)} moved to savings`);
};
$('cancel').onclick = () => {
  const amt = totals().bucket; if (!amt) return;
  act(s => { s.bucket = []; }, `${fmt(amt)} back to balance`);
};


/* ---------- bank feed (SimpleFIN Bridge) ---------- */
// S.bank = { on, map: { bankAccountId: paydarAccountId | 'skip' }, names: {id: 'Bank · Name'}, ignored: [bank tx ids], last }
let bankNew = [], bankInfo = null;
const bankLinked = () => new Set(S.tx.flatMap(x => [x.bank, x.bank2]).filter(Boolean));
async function bankOff() { closeSheet(); try { await api('api/bank', { method: 'DELETE' }); } catch {} act(s => { if (s.bank) s.bank.on = false; }, 'Bank feed disconnected'); bankNew = []; renderBankBar(); }
async function bankAuto() {
  if (!S.bank?.on || !navigator.onLine) return;
  if (S.bank.last && Date.now() - S.bank.last < 4 * 36e5) return renderBankBar();   // at most every 4 hours on its own
  await bankCheck(false);
}
// Pull the last few weeks from the bank and work out what's new, what matches what you entered, and what pays a bill.
async function bankCheck(loud) {
  const days = S.bank?.last ? Math.min(90, Math.ceil((Date.now() - S.bank.last) / 864e5) + 10) : 30;
  let d;
  try { const r = await api('api/bank/accounts?days=' + days); d = await r.json(); if (!r.ok) throw new Error(d.error || 'Bank check failed'); }
  catch (e) { if (loud) toast(e.message); return null; }
  bankInfo = d;
  const map = S.bank?.map || {}, linked = bankLinked(), ignored = new Set(S.bank?.ignored || []);
  const fresh = [];
  for (const a of d.accounts) { const to = map[a.id]; if (!to || to === 'skip') continue;
    for (const t of a.tx) if (t.amt && !linked.has(t.id) && !ignored.has(t.id)) fresh.push({ ...t, acct: to }); }
  // things you already typed in: same account, same amount, within 4 days → just link them
  const links = [];
  const near = (a, b, n) => Math.abs(daysFrom(a) - daysFrom(b)) <= n;
  for (const t of fresh) {
    const m = S.tx.find(x => !x.bank && !links.some(l => l.tx === x.id) && x.amt === Math.abs(t.amt) && near(x.date, t.date, 4)
      && moves(x).some(([id, v]) => id === t.acct && Math.sign(v) === Math.sign(t.amt)));
    if (m) { links.push({ tx: m.id, bank: t.id }); t.done = true; }
  }
  // money moving between two of your linked accounts (card payment, savings) → one transfer
  for (const t of fresh) if (!t.done && t.amt < 0) {
    const o = fresh.find(u => !u.done && u !== t && u.amt === -t.amt && u.acct !== t.acct && near(u.date, t.date, 3));
    if (o) { t.kind = 'xfer'; t.to = o.acct; t.pair = o.id; o.done = true; o.pairOf = t.id; const to = S.accounts.find(z => z.id === o.acct); t.note = to?.type === 'credit' ? 'Card payment' : to?.type === 'loan' ? 'Loan payment' : 'Transfer'; }
  }
  // a bill or paycheck that's due around then for that amount
  const due = timeline(10).ev.concat(S.bills.filter(x => !x.done && x.next < today()).map(x => ({ x, due: x.next })));
  for (const t of fresh) if (!t.done && !t.kind) {
    const inc = t.amt > 0, hit = due.find(e => (e.x.kind === 'income') === inc && e.x.amt === Math.abs(t.amt) && near(e.due, t.date, 6) && (e.x.acct || primary().id) === t.acct && !fresh.some(u => u.bill === e.x.id));
    if (hit) { t.kind = 'bill'; t.bill = hit.x.id; t.due = hit.due; }
    else t.kind = inc ? 'inc' : 'exp';
    if (t.kind === 'exp') { const g = suggest('exp', t.desc.split(/\s+/).slice(0, 2).join(' ').toLowerCase())[0]; t.cat = g?.cat || guessCat(t.desc); t.note = g && t.desc.toLowerCase().startsWith(g.name.toLowerCase().slice(0, 4)) ? g.name : tidy(t.desc); }
    else t.note = tidy(t.desc);
  }
  bankNew = fresh.filter(t => !t.done);
  act(s => { s.bank ||= {}; s.bank.last = Date.now();
    for (const l of links) { const x = s.tx.find(z => z.id === l.tx); if (x) x.bank = l.bank; } }, null);
  renderBankBar();
  if (loud) toast(bankNew.length ? `${bankNew.length} new from your bank` : links.length ? `Matched ${links.length} you'd already entered` : 'Nothing new from your bank');
  return d;
}
// first guess from words in the bank's description, used when you've never bought there before
const CAT_WORDS = [['Gas', /\b(gas|fuel|shell|exxon|chevron|bp|qt|quiktrip|casey|valero|phillips 66|conoco|sinclair)\b/i], ['Coffee', /\b(coffee|starbucks|dunkin|scooter|espresso|cafe)\b/i],
  ['Groceries', /\b(grocery|market|hy-?vee|dillons|kroger|aldi|walmart|wal-mart|costco|sam'?s club|target|whole foods|trader joe|price chopper|food 4 less)\b/i],
  ['Food', /\b(restaurant|grill|pizza|burger|taco|sonic|mcdonald|wendy|chick-fil-a|subway|doordash|grubhub|uber eats|kitchen|bbq|diner)\b/i],
  ['Health', /\b(pharmacy|cvs|walgreens|clinic|medical|dental|hospital|optical)\b/i], ['Fun', /\b(netflix|spotify|hulu|steam|xbox|playstation|nintendo|theat|cinema|amc)\b/i],
  ['Shopping', /\b(amazon|amzn|ebay|etsy|best buy|bookstore|books?|store|shop)\b/i]];
function guessCat(desc) { const c = spendCats(); for (const [k, re] of CAT_WORDS) if (c.includes(k) && re.test(desc)) return k; return c.includes('Other') ? 'Other' : c[0]; }
// "SQ *CORNER GROCERY #123" → "Corner Grocery"
function tidy(t) {
  const c = t.replace(/^(SQ|TST|SP|PAYPAL|POS|DEBIT|PURCHASE|ACH)\s*\*?\s*/i, '').replace(/[#*]?\d{3,}.*$/, '').replace(/\s{2,}/g, ' ').trim() || t;
  return c.length > 3 && c === c.toUpperCase() ? c.toLowerCase().replace(/\b\w/g, m => m.toUpperCase()) : c;
}
function renderBankBar() {
  const n = bankNew.length, html = n ? `<button class="pill bankbar" data-sheet="bankReview"><span><b>${n} new from your bank</b><span class="muted">Check them and add them in one go</span></span><span class="link">Review</span></button>` : '';
  if ($('bankAct')) $('bankAct').innerHTML = html;
  if ($('bankBtn')) { $('bankBtn').hidden = !S.bank?.on && !n; $('bankN').textContent = n || ''; $('bankN').hidden = !n; }
}

/* ---------- clicks ---------- */
document.addEventListener('click', e => {
  const t = e.target.closest('button,[data-tab],[data-sheet]'); if (!t) return;
  const d = t.dataset;
  if (d.tick) { const x = S.bills.find(z => z.id === d.tick); if (x) { t.querySelector('span').textContent = '✓'; t.querySelector('span').style.cssText = 'background:var(--berry);border-color:var(--berry)'; setTimeout(() => markPaid(x, d.due, balSetOn(x.acct || primary().id) >= d.due), 180); } return; }
  if (d.tab) { closeSheet(); tab(d.tab); }
  else if (d.bv) { billView = d.bv; render(); scrollTo(0, 0); }
  else if (d.sheet) SHEETS[d.sheet](d.mode);
  else if (d.tx) SHEETS.tx(d.tx);
  else if (d.acct) SHEETS.account(d.acct);
  else if (d.tool === 'backup') location.href = 'api/export';
  else if (d.tool === 'debt' || d.tool === 'tax') tab(d.tool);
  else if (d.tool === 'restore') SHEETS.restore();
  else if (d.tool) SHEETS[d.tool]();
  else if (d.bill) SHEETS.billActions(d.bill);
});

render();
pull();
addEventListener('online', push);
document.addEventListener('visibilitychange', () => { if (!document.hidden) pull(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}
