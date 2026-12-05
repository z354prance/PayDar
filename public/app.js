'use strict';
{
const CATS = { Food:'#e9734a', Coffee:'#9a6a4b', Groceries:'#3f9a59', Gas:'#3f7fd1', Shopping:'#b95ad6', Fun:'#e0a020', Health:'#d6456a', Bills:'#6b6fd8', Other:'#8a8a8a' };
const SPEND_CATS = ['Food','Coffee','Groceries','Gas','Shopping','Fun','Health','Other'];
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
const CACHE = 'paydar.cache.v1';

/* ---------- state + sync ---------- */
let S = { rev: 0, goal: 0, tx: [], bucket: [], bills: [] };
try { const c = JSON.parse(localStorage.getItem(CACHE) || localStorage.getItem('roundup.cache.v1') || 'null'); if (c && Array.isArray(c.tx)) S = c; } catch {}
let pending = [];          // actions not yet confirmed by the server (replayed on conflict)
let saving = false, undoSnap = null;

function setSync(t) { $('sync').textContent = t; }
function cache() { try { localStorage.setItem(CACHE, JSON.stringify(S)); } catch {} }

async function pull() {
  try {
    const r = await fetch('api/state', { cache: 'no-store' });
    if (!r.ok) throw 0;
    const srv = await r.json();
    S = srv; pending.forEach(f => f(S)); cache(); render(); setSync('');
    if (pending.length) push();
    runAutopay();
  } catch { setSync('Offline'); }
}
async function push() {
  if (saving || !pending.length) return;
  saving = true;
  const sent = pending.length;
  try {
    const r = await fetch('api/state', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(S) });
    if (r.status === 409) {               // another device saved first: take theirs, redo ours on top
      const srv = await r.json(); S = srv; pending.forEach(f => f(S)); cache(); render();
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
  undoSnap = JSON.stringify({ goal: S.goal, tx: S.tx, bucket: S.bucket, bills: S.bills });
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
function totals() {
  let bal = 0, sav = 0;
  for (const x of S.tx) {
    if (x.type === 'inc') bal += x.amt;
    else if (x.type === 'exp') bal -= x.amt;
    else if (x.type === 'save') { bal -= x.amt; sav += x.amt; }
    else if (x.type === 'wd') { bal += x.amt; sav -= x.amt; }
  }
  const bucket = S.bucket.reduce((a, b) => a + b.amt, 0);
  return { bal: bal - bucket, sav, bucket };   // bucket money is held out of the balance
}
/* ---------- bills & paychecks ---------- */
// item: {id, kind:'bill'|'income', name, amt, freq, next:'YYYY-MM-DD', anchor:day, auto, done, history:[{due,date,amt,tx,skipped}]}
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
    while (due && due <= end && n++ < 60) { ev.push({ x, due }); due = advance(x, due); }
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
  const tx = { id: ids.tx, ts: Date.now(), type: x.kind === 'income' ? 'inc' : 'exp', amt, cat: x.kind === 'income' ? 'Income' : 'Bills', note: x.name, date: ids.date || today(), bill: id, due };
  s.tx.push(tx);
  if (x.kind !== 'income' && roundUp(amt)) s.bucket.push({ id: ids.b, tx: ids.tx, amt: roundUp(amt) });
  x.history = (x.history || []).concat({ due, date: tx.date, amt, tx: ids.tx });
  x.next = advance(x, due); if (!x.next) x.done = true;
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
// Groups your past entries by name; remembers how often, the usual category and the usual amount.
function learned(mode) {
  const type = mode === 'inc' ? 'inc' : 'exp', map = new Map();
  for (const x of S.tx) {
    if (x.type !== type || x.bill || !x.note) continue;
    const k = x.note.trim().toLowerCase();
    if (!k || (type === 'exp' && k === (x.cat || '').toLowerCase())) continue;   // skip unnamed entries
    let m = map.get(k);
    if (!m) map.set(k, m = { name: x.note.trim(), n: 0, last: '', cats: {}, amts: {} });
    m.n++; m.cats[x.cat] = (m.cats[x.cat] || 0) + 1; m.amts[x.amt] = (m.amts[x.amt] || 0) + 1;
    if (x.date >= m.last) { m.last = x.date; m.lastAmt = x.amt; m.lastCat = x.cat; m.name = x.note.trim(); }
  }
  const top = o => Object.entries(o).sort((a, b) => b[1] - a[1])[0];
  return [...map.values()].map(m => {
    const [amt, times] = top(m.amts), [cat] = top(m.cats);
    // usual amount if it repeats, otherwise the most recent one
    return { name: m.name, n: m.n, last: m.last, cat: m.cats[m.lastCat] >= m.cats[cat] ? m.lastCat : cat, amt: times > 1 ? +amt : m.lastAmt,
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
function txRow(x) {
  const col = x.type === 'exp' ? (CATS[x.cat] || '#888') : x.type === 'inc' ? '#148a63' : x.type === 'save' ? '#d8326e' : '#3f7fd1';
  const label = x.type === 'inc' ? '+' : x.type === 'save' ? '→' : x.type === 'wd' ? '←' : (x.cat || '?')[0];
  const sign = x.type === 'inc' || x.type === 'wd' ? '+' : x.type === 'save' ? '' : '−';
  const ru = S.bucket.find(b => b.tx === x.id);
  return `<button class="row" data-tx="${esc(x.id)}"><span class="ic" style="background:${col}">${esc(label)}</span>
    <span class="mid"><b>${esc(x.note || x.cat)}</b><span class="muted">${esc(short(x.date))}${ru ? ' · +' + fmt(ru.amt) + ' rounded' : ''}</span></span>
    <span class="amt money ${sign === '+' ? 'pos' : ''}">${sign}${fmt(x.amt)}</span></button>`;
}
const sorted = () => S.tx.slice().sort((a, b) => b.date.localeCompare(a.date) || (b.ts || 0) - (a.ts || 0));

function render() {
  const T = totals();
  $('bal').textContent = fmt(T.bal);
  $('sav').textContent = fmt(T.sav);
  $('bAmt').textContent = fmt(T.bucket);
  $('bCount').textContent = S.bucket.length ? `${S.bucket.length} round-up${S.bucket.length > 1 ? 's' : ''} waiting` : 'Round-ups collect here';
  $('ru').classList.toggle('none', !S.bucket.length);

  const tl = timeline(30), P = periods();
  let safe, sub, due;
  if (P) {
    const p = P[0], days = Math.max(daysFrom(p.end), 1);
    due = p.billTotal; safe = T.bal - due;
    $('dueLbl').textContent = 'Before payday';
    sub = `Until payday ${new Date(p.end + 'T12:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })} · ${safe > 0 ? 'about ' + fmt(Math.floor(safe / days)) + '/day' : 'bills are more than your balance'}`;
  } else {
    const soon = tl.ev.filter(e => e.x.kind === 'bill' && e.days <= 14);
    due = soon.reduce((a, e) => a + e.x.amt, 0); safe = T.bal - due;
    $('dueLbl').textContent = 'Next 14 days';
    sub = 'After bills due in the next 14 days. Add your paycheck to plan to payday.';
  }
  $('safe').textContent = fmt(safe); $('safe').style.color = safe < 0 ? 'var(--red)' : '';
  $('safeSub').textContent = sub; $('due').textContent = fmt(due);

  const rec = sorted().slice(0, 5);
  $('recent').innerHTML = rec.length ? rec.map(txRow).join('')
    : `<div class="empty">Nothing yet.<br><button class="link" data-sheet="add" data-mode="inc">Add your starting balance</button></div>`;
  renderBills(tl);
  renderHist();
}
let billView = 'pay', payIdx = 0;
function renderBills(tl) {
  document.querySelectorAll('[data-bv]').forEach(b => b.setAttribute('aria-pressed', b.dataset.bv === billView));
  if (billView === 'pay') return renderPay();
  const T = totals(), bills = tl.ev.filter(e => e.x.kind === 'bill'), pay = tl.ev.filter(e => e.x.kind === 'income');
  const sum = a => a.reduce((t, e) => t + e.x.amt, 0);
  if (!items().length) {
    $('proj').innerHTML = `<div class="muted">Add your bills and paydays to see where your balance is headed.</div>`;
  } else {
    // little balance line: today, then after each event
    const pts = [T.bal, ...tl.ev.map(e => e.after)], mx = Math.max(...pts, 0), mn = Math.min(...pts, 0), span = mx - mn || 1;
    const xy = pts.map((v, i) => `${(i / Math.max(pts.length - 1, 1)) * 100},${(4 + (mx - v) / span * 48).toFixed(1)}`).join(' ');
    const zero = (4 + mx / span * 48).toFixed(1);
    $('proj').innerHTML = `<div class="muted">Lowest balance in the next 30 days</div>
      <div class="lo money ${tl.low < 0 ? 'late' : ''}">${fmt(tl.low)}</div>
      <div class="muted">${tl.lowAt === today() ? 'That’s today' : 'on ' + esc(short(tl.lowAt))}</div>
      <svg class="spark" viewBox="0 0 100 56" preserveAspectRatio="none" aria-hidden="true">
        ${mn < 0 ? `<line x1="0" x2="100" y1="${zero}" y2="${zero}" stroke="var(--red)" stroke-dasharray="2 2" vector-effect="non-scaling-stroke"/>` : ''}
        <polyline points="${xy}" fill="none" stroke="var(--berry)" stroke-width="2.5" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>
      <div class="split"><span><span class="muted">Bills</span><br><b class="money">−${fmt(sum(bills))}</b></span>
        <span><span class="muted">Income</span><br><b class="money pos">+${fmt(sum(pay))}</b></span>
        <span><span class="muted">In 30 days</span><br><b class="money ${tl.end < 0 ? 'late' : ''}">${fmt(tl.end)}</b></span></div>`;
  }
  document.querySelectorAll('[data-bv]').forEach(b => b.setAttribute('aria-pressed', b.dataset.bv === billView));
  const empty = `<div class="list"><div class="empty">No bills yet.<br><button class="link" data-sheet="bill">Add your first bill</button></div></div>`;
  if (billView === 'up') {
    if (!tl.ev.length) { $('bills').innerHTML = items().length ? '<div class="list"><div class="empty">Nothing due in the next 30 days.</div></div>' : empty; return; }
    let html = '', grp = '';
    for (const e of tl.ev) {
      const g = e.days < 0 ? 'Overdue' : e.days <= 7 ? 'This week' : 'Later';
      if (g !== grp) { if (grp) html += '</div>'; grp = g; html += `<div class="date ${g === 'Overdue' ? 'late' : ''}">${g}</div><div class="list">`; }
      const inc = e.x.kind === 'income', first = e.due === e.x.next;
      html += `<button class="row ${inc ? 'inc' : ''}" data-bill="${esc(e.x.id)}">
        <span class="ic" style="background:${inc ? 'var(--mint)' : e.days < 0 ? 'var(--red)' : '#6b6fd8'}">${parse(e.due).getDate()}</span>
        <span class="mid"><b>${esc(e.x.name)}${e.x.auto ? '<span class="tag">AUTO</span>' : ''}</b><span class="muted ${e.days < 0 ? 'late' : ''}">${esc(short(e.due))} · ${dueTxt(e.days)}${first ? '' : ' · later'}</span></span>
        <span><span class="amt money" style="display:block;text-align:right">${inc ? '+' : ''}${fmt(e.x.amt)}</span><span class="after money ${e.after < 0 ? 'late' : ''}">→ ${fmt(e.after)}</span></span></button>`;
    }
    $('bills').innerHTML = html + '</div>';
  } else {
    const all = (S.bills || []).filter(x => !x.done).sort((a, b) => a.kind.localeCompare(b.kind) || a.next.localeCompare(b.next));
    if (!all.length) { $('bills').innerHTML = empty; return; }
    const sec = (k, t) => { const l = all.filter(x => x.kind === k); return l.length ? `<div class="date">${t}</div><div class="list">` + l.map(x => `<button class="row ${k === 'income' ? 'inc' : ''}" data-bill="${esc(x.id)}">
        <span class="mid"><b>${esc(x.name)}${x.auto ? '<span class="tag">AUTO</span>' : ''}</b><span class="muted">${FREQ[x.freq]}${isPay(x) ? ' · paycheck' : ''} · next ${esc(short(x.next))}</span></span>
        <span class="amt money">${fmt(x.amt)}</span></button>`).join('') + '</div>' : ''; };
    $('bills').innerHTML = sec('bill', 'Bills') + sec('income', 'Income');
  }
}
document.querySelectorAll('[data-bv]').forEach(b => b.onclick = () => { billView = b.dataset.bv; render(); });

function evRow(e) {
  const inc = e.x.kind === 'income';
  return `<button class="row ${inc ? 'inc' : ''}" data-bill="${esc(e.x.id)}">
    <span class="ic" style="background:${inc ? 'var(--mint)' : e.days < 0 ? 'var(--red)' : '#6b6fd8'}">${parse(e.due).getDate()}</span>
    <span class="mid"><b>${esc(e.x.name)}${e.x.auto ? '<span class="tag">AUTO</span>' : ''}</b><span class="muted ${e.days < 0 ? 'late' : ''}">${esc(short(e.due))} · ${dueTxt(e.days)}</span></span>
    <span><span class="amt money" style="display:block;text-align:right">${inc ? '+' : ''}${fmt(e.x.amt)}</span><span class="after money ${e.after < 0 ? 'late' : ''}">→ ${fmt(e.after)}</span></span></button>`;
}
function renderPay() {
  const P = periods();
  if (!P) {
    $('proj').innerHTML = `<div class="muted">Pay periods run from one paycheck to the next.</div>
      <p style="margin:8px 0 4px;font-weight:600">Add your paycheck to see just what's due before payday.</p>
      <button class="link" data-sheet="bill" data-mode="income">+ Add paycheck</button>`;
    $('bills').innerHTML = ''; return;
  }
  payIdx = Math.min(payIdx, P.length - 1);
  const p = P[payIdx], first = payIdx === 0;
  const range = first ? `Now → ${short(p.end)}` : `${short(p.start)} → ${short(p.end)}`;
  $('proj').innerHTML = `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
      <button class="link" id="pPrev" aria-label="Previous pay period" style="font-size:24px;padding:0 10px;${first ? 'opacity:.25' : ''}" ${first ? 'disabled' : ''}>‹</button>
      <div style="text-align:center"><b>${first ? 'This pay period' : 'Pay period'}</b><div class="muted">${esc(range)}</div></div>
      <button class="link" id="pNext" aria-label="Next pay period" style="font-size:24px;padding:0 10px;${payIdx >= P.length - 1 ? 'opacity:.25' : ''}" ${payIdx >= P.length - 1 ? 'disabled' : ''}>›</button></div>
    <div style="text-align:center;margin-top:14px"><div class="muted">Safe to spend${first ? '' : ' that period'}</div>
      <div class="lo money ${p.left - p.other < 0 ? 'late' : ''}" style="font-size:40px">${fmt(p.left - p.other)}</div>
      ${p.other ? `<div class="muted">plus <span class="pos money">${fmt(p.other)}</span> other income expected</div>` : ''}</div>
    <div class="split" style="justify-content:space-between">
      <span><span class="muted">${first ? 'Balance now' : 'Starting'}</span><br><b class="money">${fmt(p.startBal)}</b></span>
      ${p.payIn ? `<span><span class="muted">Paycheck</span><br><b class="money pos">+${fmt(p.payIn)}</b></span>` : ''}
      <span><span class="muted">Bills due</span><br><b class="money">−${fmt(p.billTotal)}</b></span></div>`;
  $('pPrev').onclick = () => { if (payIdx > 0) { payIdx--; renderPay(); } };
  $('pNext').onclick = () => { if (payIdx < P.length - 1) { payIdx++; renderPay(); } };
  const bills = p.ev.filter(e => e.x.kind === 'bill'), other = p.ev.filter(e => e.x.kind === 'income' && !(isPay(e.x) && e.due === p.start));
  let html = bills.length ? `<div class="date">Due before ${esc(short(p.end))} · ${bills.length} bill${bills.length > 1 ? 's' : ''}</div><div class="list">${bills.map(evRow).join('')}</div>`
    : `<div class="list"><div class="empty">No bills due this pay period</div></div>`;
  if (other.length) html += `<div class="date">Other income</div><div class="list">${other.map(evRow).join('')}</div>`;
  $('bills').innerHTML = html;
}

function renderHist() {
  const q = $('q').value.trim().toLowerCase();
  const list = sorted().filter(x => !q || (x.note + ' ' + x.cat).toLowerCase().includes(q));
  if (!list.length) { $('hist').innerHTML = '<div class="list"><div class="empty">No transactions.</div></div>'; return; }
  let html = '', day = '';
  for (const x of list.slice(0, 300)) {
    if (x.date !== day) { if (day) html += '</div>'; day = x.date; html += `<div class="date">${esc(new Date(x.date + 'T12:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }))}</div><div class="list">`; }
    html += txRow(x);
  }
  $('hist').innerHTML = html + '</div>';
}
$('q').oninput = renderHist;

/* ---------- tabs ---------- */
function tab(name) {
  for (const v of ['home', 'bills', 'history']) $('v-' + v).hidden = v !== name;
  document.querySelectorAll('nav [data-tab]').forEach(b => b.dataset.tab === name ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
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
    let cat = 'Food', picked = null;
    const draw = () => {
      openSheet(`<div class="seg"><button data-m="exp" aria-pressed="${mode === 'exp'}">Spent</button><button data-m="inc" aria-pressed="${mode === 'inc'}">Got money</button></div>
        <input class="field" id="aNote" placeholder="${mode === 'exp' ? 'Where / what? e.g. Starbucks' : 'From? e.g. Paycheck'}" autocomplete="off" autocapitalize="words" enterkeyhint="next">
        <div class="sugs" id="aSug"></div>
        <div class="amtIn">$<input id="aAmt" inputmode="decimal" placeholder="0.00" aria-label="Amount" enterkeyhint="done"></div>
        <div class="hint" id="aHint"></div>
        ${mode === 'exp' ? `<div class="chips">${SPEND_CATS.map(c => `<button data-c="${c}" aria-pressed="${c === cat}">${c}</button>`).join('')}</div>` : ''}
        <div class="drow2"><label class="l" for="aDate">Date</label><input class="field" id="aDate" type="date" value="${today()}" max="${today()}"></div>
        <button class="go" id="aGo" disabled>${mode === 'exp' ? 'Add expense' : 'Add to balance'}</button>`, 'aNote');
      const hint = () => {
        const c = toC($('aAmt').value), r = roundUp(c);
        $('aGo').disabled = !c;
        $('aHint').textContent = mode !== 'exp' || !c ? '' : r ? `+${fmt(r)} to your round-up bucket` : 'Even dollar, no round-up';
      };
      const setCat = c => { if (mode !== 'exp' || !SPEND_CATS.includes(c)) return; cat = c; $('sheetBody').querySelectorAll('[data-c]').forEach(z => z.setAttribute('aria-pressed', z.dataset.c === c)); };
      const pick = m => {
        picked = m; $('aNote').value = m.name; setCat(m.cat);
        $('aAmt').value = (m.amt / 100).toFixed(2); hint(); showSug();
        $('aAmt').focus(); $('aAmt').select();
      };
      const showSug = () => {
        const q = $('aNote').value.trim(), list = suggest(mode, q);
        const exact = list.find(m => m.name.toLowerCase() === q.toLowerCase());
        if (exact && picked !== exact) setCat(exact.cat);          // typed a known name: pick its usual category
        $('aSug').innerHTML = (q && exact && list.length === 1) ? '' : list.map((m, i) => `<button class="sg" data-i="${i}"><b>${esc(m.name)}</b><span class="muted">${mode === 'exp' ? esc(m.cat) + ' · ' : ''}<span class="money">${fmt(m.amt)}</span>${m.n > 1 ? ' · ' + m.n + '×' : ''}</span></button>`).join('');
        $('aSug').querySelectorAll('[data-i]').forEach(b => b.onclick = () => pick(list[+b.dataset.i]));
      };
      $('aNote').oninput = () => { picked = null; showSug(); };
      $('aNote').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); const l = suggest(mode, $('aNote').value.trim()); if ($('aNote').value.trim() && l[0] && !$('aAmt').value) pick(l[0]); else $('aAmt').focus(); } };
      $('aAmt').oninput = hint;
      $('aAmt').onkeydown = e => { if (e.key === 'Enter' && !$('aGo').disabled) $('aGo').click(); };
      showSug();
      $('sheetBody').querySelectorAll('[data-m]').forEach(b => b.onclick = () => { mode = b.dataset.m; draw(); });
      $('sheetBody').querySelectorAll('[data-c]').forEach(b => b.onclick = () => setCat(b.dataset.c));
      $('aGo').onclick = () => {
        const c = toC($('aAmt').value); if (!c) return;
        const note = $('aNote').value.trim(), id = uid(), bid = uid(), ts = Date.now();
        const d = /^\d{4}-\d\d-\d\d$/.test($('aDate').value) ? $('aDate').value : today();
        closeSheet();
        if (mode === 'inc') return act(s => { s.tx.push({ id, ts, type: 'inc', amt: c, cat: 'Income', note: note || 'Money in', date: d }); }, `Added ${fmt(c)}`);
        const r = roundUp(c);
        act(s => {
          s.tx.push({ id, ts, type: 'exp', amt: c, cat, note: note || cat, date: d });
          if (r) s.bucket.push({ id: bid, tx: id, amt: r });
        }, r ? `${fmt(c)} spent · ${fmt(r)} to bucket` : `${fmt(c)} spent`);
      };
    };
    draw();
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
      act(s => { s.tx.push({ id, ts, type: 'wd', amt: c, cat: 'Savings', note: 'From savings', date: d }); }, `${fmt(c)} back to balance`);
    };
    $('sG').onclick = () => { const c = toC($('sGoal').value); closeSheet(); act(s => { s.goal = c; }, 'Goal saved'); };
  },
  bill(id, startKind) {
    if (id === 'income') { startKind = 'income'; id = null; }
    const b = S.bills.find(x => x.id === id);
    let kind = b?.kind || (startKind === 'income' ? 'income' : 'bill'), freq = b?.freq || (kind === 'income' ? '2week' : 'month'), auto = !!b?.auto, pay = b ? b.paycheck !== false : true;
    const draw = () => {
      const v = k => $(k) ? $(k).value : null;
      const keep = { n: v('bN') ?? b?.name ?? '', a: v('bA') ?? (b ? b.amt / 100 : ''), d: v('bD') ?? b?.next ?? today() };
      openSheet(`<h3>${b ? 'Edit' : 'New'} ${kind === 'income' ? 'income' : 'bill'}</h3>
        ${b ? '' : `<div class="seg"><button data-k="bill" aria-pressed="${kind === 'bill'}">Bill</button><button data-k="income" aria-pressed="${kind === 'income'}">Income</button></div>`}
        <label class="l" for="bN">Name</label><input class="field" id="bN" value="${esc(keep.n)}" placeholder="${kind === 'income' ? 'Paycheck' : 'Phone'}" autocomplete="off">
        <label class="l" for="bA">${kind === 'income' ? 'Usual amount' : 'Amount (your best guess if it changes)'}</label><input class="field" id="bA" inputmode="decimal" value="${esc(keep.a)}" placeholder="$0.00">
        <label class="l" for="bD">${b ? 'Next due' : 'Next due date'}</label><input class="field" id="bD" type="date" value="${esc(keep.d)}">
        <label class="l">Repeats</label><div class="opts">${Object.entries(FREQ).map(([k, t]) => `<button data-f="${k}" aria-pressed="${k === freq}">${t}</button>`).join('')}</div>
        <button class="tog" id="bAuto" role="switch" aria-checked="${auto}"><span>${kind === 'income' ? 'Add automatically on payday' : 'Autopay'}<br><span class="muted">Marks it ${kind === 'income' ? 'received' : 'paid'} on the due date</span></span><i></i></button>
        ${kind === 'income' ? `<button class="tog" id="bPay" role="switch" aria-checked="${pay}"><span>Counts as a paycheck<br><span class="muted">Starts a new pay period. Turn off for side income, refunds, etc.</span></span><i></i></button>` : ''}
        <button class="go" id="bGo">${b ? 'Save' : 'Add'}</button>
        ${b ? '<button class="go danger" id="bDel">Delete</button>' : ''}`, b ? null : 'bN');
      $('sheetBody').querySelectorAll('[data-k]').forEach(z => z.onclick = () => { kind = z.dataset.k; draw(); });
      $('sheetBody').querySelectorAll('[data-f]').forEach(z => z.onclick = () => { freq = z.dataset.f; $('sheetBody').querySelectorAll('[data-f]').forEach(q => q.setAttribute('aria-pressed', q === z)); });
      $('bAuto').onclick = () => { auto = !auto; $('bAuto').setAttribute('aria-checked', auto); };
      if ($('bPay')) $('bPay').onclick = () => { pay = !pay; $('bPay').setAttribute('aria-checked', pay); };
      $('bGo').onclick = () => {
        const n = $('bN').value.trim(), a = toC($('bA').value), d = $('bD').value;
        if (!n) return $('bN').focus(); if (!a) return $('bA').focus(); if (!/^\d{4}-\d\d-\d\d$/.test(d)) return $('bD').focus();
        closeSheet(); const nid = uid(), anchor = parse(d).getDate();
        act(s => {
          const x = s.bills.find(z => z.id === id);
          if (x) Object.assign(x, { name: n, amt: a, next: d, freq, auto, anchor, paycheck: pay, done: false });
          else s.bills.push({ id: nid, kind, name: n, amt: a, next: d, freq, auto, anchor, paycheck: pay, history: [] });
        }, b ? 'Saved' : `${n} added`);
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
      <button class="go alt" id="pSkip">Skip this one</button>
      <button class="go alt" id="pEdit">Edit ${inc ? 'income' : 'bill'}</button>
      ${hist.length ? `<div class="hist"><div class="muted" style="border:0"><b>History</b></div>${hist.map(h => `<div><span>${esc(short(h.due))}</span><span class="money ${h.skipped ? 'muted' : ''}">${h.skipped ? 'Skipped' : fmt(h.amt)}</span></div>`).join('')}</div>` : ''}`);
    const hint = () => { const c = toC($('pA').value), r = roundUp(c); $('pGo').disabled = !c; $('pHint').textContent = inc || !c ? '' : r ? `+${fmt(r)} to your round-up bucket` : ''; };
    $('pA').oninput = hint; hint();
    const due = x.next;
    $('pGo').onclick = () => { const c = toC($('pA').value); if (!c) return; closeSheet(); const ids = { tx: uid(), b: uid() }; act(s => settle(s, id, due, c, ids), `${x.name} ${inc ? 'received' : 'paid'}`); };
    $('pSkip').onclick = () => { closeSheet(); act(s => skip(s, id, due), `Skipped ${short(due)}`); };
    $('pEdit').onclick = () => SHEETS.bill(id);
  },
  tx(id) {
    const x = S.tx.find(z => z.id === id); if (!x) return;
    const ru = S.bucket.find(b => b.tx === id);
    openSheet(`<h3>${esc(x.note || x.cat)}</h3>
      <p class="muted" style="margin:-8px 0 16px">${esc(x.cat)} · ${esc(short(x.date))} · <span class="money">${fmt(x.amt)}</span>${ru ? ` · ${fmt(ru.amt)} in bucket` : ''}</p>
      <button class="go danger" id="tDel">Delete</button><button class="go alt" id="tClose">Close</button>`);
    $('tClose').onclick = closeSheet;
    $('tDel').onclick = () => { closeSheet(); act(s => { s.tx = s.tx.filter(z => z.id !== id); s.bucket = s.bucket.filter(k => k.tx !== id); if (x.bill) { const b = s.bills.find(z => z.id === x.bill); if (b) {
        b.history = (b.history || []).filter(h => h.tx !== id);
        // if this was the latest payment, put the bill back to due
        if (x.due && (b.done || b.next === advance(b, x.due))) { b.next = x.due; b.done = false; }
      } } }, 'Deleted'); };
  },
  more() {
    openSheet(`<h3>More</h3>
      <a class="go alt" style="display:grid;place-items:center;text-decoration:none" href="api/export">Download backup (JSON)</a>
      <button class="go alt" id="close">Close</button>`);
    $('close').onclick = closeSheet;
  }
};

/* ---------- bucket decisions ---------- */
$('move').onclick = () => {
  const amt = totals().bucket; if (!amt) return;
  const id = uid(), d = today(), n = S.bucket.length, ts = Date.now();
  act(s => { const a = s.bucket.reduce((t, b) => t + b.amt, 0); if (!a) return; s.tx.push({ id, ts, type: 'save', amt: a, cat: 'Savings', note: `Round-ups (${n})`, date: d }); s.bucket = []; }, `${fmt(amt)} moved to savings`);
};
$('cancel').onclick = () => {
  const amt = totals().bucket; if (!amt) return;
  act(s => { s.bucket = []; }, `${fmt(amt)} back to balance`);
};

/* ---------- clicks ---------- */
document.addEventListener('click', e => {
  const t = e.target.closest('button,[data-tab],[data-sheet]'); if (!t) return;
  const d = t.dataset;
  if (d.tab) { closeSheet(); tab(d.tab); }
  else if (d.sheet) SHEETS[d.sheet](d.mode);
  else if (d.tx) SHEETS.tx(d.tx);
  else if (d.bill) SHEETS.billActions(d.bill);
});

render();
pull();
addEventListener('online', push);
document.addEventListener('visibilitychange', () => { if (!document.hidden) pull(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}
