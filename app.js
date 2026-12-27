'use strict';
/* Every record lives in db[id] = {id, t: type, u: last change, ...}. Deleted ones stay as {del:1},
   so merging another phone's copy can't bring them back. Data leaves the phone only through a backup or, once
   connected, the private repository the two phones share. */

// ---------- storage ----------
const KEY = 'nomadfinds-finance', RKEY = 'nomadfinds-finance-rate', LKEY = 'nomadfinds-finance-link', WKEY = 'nomadfinds-finance-dash';
let canSave = true;
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { canSave = false; return d; } };
const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { canSave = false; return false; } };
const DEFAULTS = [
  { id: 'm-revolut', t: 'method', name: 'Revolut', kind: 'eu', fee: 0 },
  { id: 'm-her', t: 'method', name: 'Her Egyptian card', kind: 'eg', fee: 0 },
  { id: 'm-his', t: 'method', name: 'His Egyptian card', kind: 'eg', fee: 0 },
  { id: 'm-cash', t: 'method', name: 'Cash in Europe', kind: 'eu', fee: 0 },
  { id: 'c-home', t: 'cat', name: 'Home & family' },
  { id: 'c-stock', t: 'cat', name: 'New stock' },
  { id: 'c-save', t: 'cat', name: 'Savings' },
  { id: 'c-other', t: 'cat', name: 'Other' }];
let db = load(KEY, {}), link = load(LKEY, {}); // link: {repo, token, me}, kept out of backups
for (const d of DEFAULTS) if (!db[d.id]) db[d.id] = { ...d, u: 0 };
const all = t => Object.values(db).filter(r => r.t === t && !r.del);
const get = id => (db[id] && !db[id].del ? db[id] : null);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
function put(r) { r.id = r.id || uid(); r.u = Date.now(); if (link.me) r.by = link.me; db[r.id] = r; save(); return r; }
function kill(id) {
  const r = db[id]; if (!r) return;
  db[id] = { id, t: r.t, del: 1, u: Date.now() };
  if (r.t === 'order') all('pay').filter(p => p.order === id).forEach(p => kill(p.id));
  if (r.t === 'pay' || r.t === 'xfer') all('alloc').filter(a => a.from === id).forEach(a => kill(a.id));
  save();
}
function save() { if (!store(KEY, db)) toast('Not saved: this browser is blocking storage'); syncSoon(); }
// Assignments whose payment is still there (another phone may have deleted it).
const allocs = () => all('alloc').filter(a => get(a.from));
const inOrder = l => l.sort((a, b) => (a.ord || 99) - (b.ord || 99));

// ---------- helpers ----------
const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const pad = n => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
const thisMonth = () => today().slice(0, 7);
const addMonth = (m, n) => { const d = new Date(+m.slice(0, 4), +m.slice(5) - 1 + n, 1); return d.getFullYear() + '-' + pad(d.getMonth() + 1); };
const mName = m => new Date(+m.slice(0, 4), +m.slice(5) - 1, 1).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });
const dName = s => s ? new Date(s + 'T12:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
const sum = (a, f) => a.reduce((n, x) => n + f(x), 0);
const r2 = n => Math.round(n * 100) / 100;
function fmt(n, cur) {
  n = cur === 'EGP' ? Math.round(n) : r2(n);
  if (!n) n = 0;
  const s = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: cur === 'EGP' || n % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 });
  return (n < 0 ? '−' : '') + (cur === 'EUR' ? '€' + s : s + ' EGP');
}
const both = v => fmt(v.egp, 'EGP') + ' <small>' + fmt(v.eur, 'EUR') + '</small>';
const tone = n => (n < 0 ? 'bad' : 'good');
// Understands 1250.5, 1,250.50, 1.250,50, 12,5 and Arabic digits. Three digits after a lone separator
// mean thousands for money, decimals for a rate.
function num(s, rate) {
  s = String(s == null ? '' : s).trim().replace(/[٠-٩]/g, c => c.charCodeAt(0) - 0x660).replace(/٫/g, '.').replace(/[٬\s'’]/g, '');
  if (!s) return 0;
  const c = s.lastIndexOf(','), d = s.lastIndexOf('.');
  if (c >= 0 && d >= 0) s = c > d ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (!rate && /^\d{1,3}([.,]\d{3})+$/.test(s)) s = s.replace(/[.,]/g, '');
  else s = s.replace(',', '.');
  return /^\d*\.?\d*$/.test(s) && s !== '.' ? parseFloat(s) : NaN;
}
let tt; function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => t.classList.remove('on'), 2800); }

// ---------- exchange rate (EGP for 1 EUR) ----------
let rate = load(RKEY, {}); // {live, at, src, manual, on, checked}
const now = () => (rate.on && rate.manual) || rate.live || rate.manual || 0;
const SOURCES = [
  ['ExchangeRate-API', 'https://open.er-api.com/v6/latest/EUR', j => [j.rates.EGP, j.time_last_update_unix * 1000]],
  ['Currency-API', 'https://latest.currency-api.pages.dev/v1/currencies/eur.min.json', j => [j.eur.egp, Date.parse(j.date)]],
  ['Currency-API', 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/eur.min.json', j => [j.eur.egp, Date.parse(j.date)]]];
let fetching = false, failed = false;
async function refresh(force) {
  if (fetching || (!force && rate.live && Date.now() - rate.checked < 36e5)) return;
  fetching = true; failed = false; drawRate();
  let ok = false;
  for (const [src, url, read] of SOURCES) {
    try {
      const c = new AbortController(), t = setTimeout(() => c.abort(), 9000);
      const res = await fetch(url, { signal: c.signal, cache: 'no-store' });
      const j = await res.json(); clearTimeout(t);
      const [v, at] = read(j);
      if (!(v > 1 && v < 10000) || !(at > 0)) continue;
      Object.assign(rate, { live: v, at, src, checked: Date.now() }); store(RKEY, rate); ok = true; break;
    } catch (e) { /* try the next source */ }
  }
  fetching = false; failed = !ok; drawRate();
  if (!$('#sheet').open) draw();
}
function rateNote() {
  if (rate.on && rate.manual) return 'Set by you' + (rate.live ? ' · online ' + rate.live.toFixed(2) : '');
  if (fetching) return 'Updating…';
  if (!rate.live) return 'Tap to set it';
  const old = Date.now() - rate.at > 3 * 864e5;
  return (failed ? 'Couldn’t update · ' : 'Online rate · ') + new Date(rate.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) + (old ? ' (old)' : '');
}
function drawRate() {
  $('#rate').innerHTML = `<button data-act="rate" aria-label="Exchange rate, tap to change"><b>${now() ? '€1 = ' + now().toFixed(2) + ' EGP' : 'No exchange rate yet'}</b><span class="${rate.on || failed ? 'warn' : ''}">${rateNote()}</span></button>`;
}

// ---------- the maths ----------
const conv = (n, cur, r) => (cur === 'EUR' ? { eur: n, egp: n * r } : { egp: n, eur: r ? n / r : 0 });
const plus = (...v) => ({ eur: sum(v, x => x.eur), egp: sum(v, x => x.egp) });
const times = (v, k) => ({ eur: v.eur * k, egp: v.egp * k });
// One rate per item turns every amount into both currencies, so profit agrees in EUR and EGP.
function calc(o) {
  const c = (n, cur) => conv(n || 0, cur, o.rate);
  const buy = c(o.buy, o.buyCur), fee = times(buy, (o.fee || 0) / 100), extra = c(o.extra, o.extraCur), tax = c(o.tax, o.taxCur), sell = c(o.sell, o.sellCur);
  const cost = plus(buy, fee, extra), base = plus(sell, times(cost, -1));
  return { buy, fee, extra, tax, sell, cost, base, profit: plus(base, tax) };
}
const pays = id => all('pay').filter(p => p.order === id);
const payV = p => conv(p.amount, p.cur, p.rate);
// What the buyer still owes, in the currency of the selling price.
function owed(o) {
  const k = o.sellCur === 'EUR' ? 'eur' : 'egp';
  const left = r2(o.sell - sum(pays(o.id), p => payV(p)[k]));
  return left > (k === 'eur' ? .01 : 1) ? left : 0;
}
// Money that arrived in Egypt: buyers paying there, and transfers.
const sources = () => [
  ...all('pay').filter(p => p.where === 'eg').map(p => ({ id: p.id, kind: 'sale', date: p.date, egp: payV(p).egp, name: (get(p.order) || {}).name || 'Sale' })),
  ...all('xfer').map(x => ({ id: x.id, kind: 'xfer', date: x.date, egp: x.egp, name: x.eur ? 'Transfer ' + fmt(x.eur, 'EUR') : x.how }))
].sort((a, b) => (a.date < b.date ? 1 : -1));
const used = (id, not) => sum(allocs().filter(a => a.from === id && a.id !== not), a => a.egp);
const kindOf = a => ((get(a.from) || {}).t === 'xfer' ? 'xfer' : 'sale');
const billOn = (b, m) => {
  if (m < b.start || (b.end && m > b.end)) return false;
  const gap = (+m.slice(0, 4) - +b.start.slice(0, 4)) * 12 + +m.slice(5) - +b.start.slice(5);
  return gap % (b.every || 1) === 0;
};
const billEgp = b => conv(b.amount, b.cur, now()).egp;
const toBill = (b, m) => allocs().filter(a => a.to === b.id && a.month === m);
// Every time an installment falls due between two months, with what's covered.
function dues(from, to) {
  const l = [];
  for (const b of all('bill')) for (let m = b.start > from ? b.start : from, n = 0; m <= to && n < 600; m = addMonth(m, 1), n++) if (billOn(b, m)) {
    const need = billEgp(b), got = sum(toBill(b, m), a => a.egp);
    l.push({ b, m, need, got, left: Math.max(0, need - got) });
  }
  return l.sort((x, y) => (x.m + pad(x.b.day) < y.m + pad(y.b.day) ? -1 : 1));
}
const nextDue = b => (dues(b.start, addMonth(thisMonth(), 60)).find(d => d.b.id === b.id && d.left > 1) || {}).m || thisMonth();
const pending = o => (o.status === 'sold' ? conv(owed(o), o.sellCur, o.sellCur === 'EUR' ? now() || o.rate : o.rate).egp : 0);
// Cash expected in Egypt up to month m, and what has to come out of it.
function forecast(m) {
  const src = sources(), rest = k => sum(src.filter(z => z.kind === k), z => z.egp - used(z.id)), tot = k => sum(src.filter(z => z.kind === k), z => z.egp);
  const f = { paid: rest('sale'), paidAll: tot('sale'), sent: rest('xfer'), sentAll: tot('xfer') };
  f.wait = sum(all('order').filter(o => o.payIn !== 'eu'), pending);
  f.plans = all('plan').filter(x => !x.done && x.month <= m);
  f.plan = sum(f.plans, x => conv(x.amount, x.cur, now()).egp);
  f.total = f.paid + f.sent + f.wait + f.plan;
  f.bills = sum(dues('0000-01', m), d => d.left);
  f.cards = sum(cards(), c => Math.max(0, c.left));
  f.gap = f.bills + f.cards - f.total;
  return f;
}
const cards = () => all('method').filter(m => m.kind === 'eg').map(m => {
  const spent = sum(all('order').filter(o => o.method === m.id), o => { const c = calc(o); return c.buy.egp + c.fee.egp; });
  const back = sum(allocs().filter(a => a.to === m.id), a => a.egp);
  return { m, spent, back, left: spent - back };
});
const destName = id => { const r = db[id]; return !r || r.del ? 'Removed item' : r.t === 'method' ? 'Repay ' + r.name : r.name; };

// ---------- screens ----------
let tab = 'home', month = thisMonth(), scope = 'month', filter = 'all';
const TABS = [['home', 'Dashboard'], ['sales', 'Items'], ['egypt', 'Egypt'], ['more', 'Settings']];
const row = (act, id, l, r) => `<button class="row" data-act="${act}" data-id="${esc(id)}"><span>${l}</span><span>${r}</span></button>`;
const line = (l, r, c) => `<div class="line"><span>${l}</span><span class="${c || ''}">${r}</span></div>`;
const monthPick = () => `<div class="month"><button data-act="prev" aria-label="Previous month">‹</button><b>${mName(month)}</b><button data-act="next" aria-label="Next month">›</button></div>`;

// The dashboard is made of these blocks; each phone keeps its own choice and order.
const count = n => n + ' item' + (n === 1 ? '' : 's');
const inScope = () => all('order').filter(o => o.status === 'sold' && (scope === 'all' || o.sellDate.slice(0, 7) === month));
const card = (title, body) => `<h2>${title}</h2><div class="card">${body || '<span class="mute">Nothing yet.</span>'}</div>`;
const total = (l, k) => plus(...l.map(o => calc(o)[k]));
const BLOCKS = {
  profit: ['Total profit', () => { const l = inScope(), p = total(l, 'profit'); return `<div class="card"><div class="mute">Total profit, ${count(l.length)} sold</div><div class="hero ${tone(p.egp)}">${fmt(p.egp, 'EGP')}</div><div class="num ${tone(p.eur)}">${fmt(p.eur, 'EUR')}</div></div>`; }],
  forecast: ['Cash forecast for Egypt', () => forecastCard(egyptMonth())],
  due: ['Next installments', () => { const l = dues('0000-01', addMonth(thisMonth(), 12)).filter(d => d.left > 1).slice(0, 5); return '<h2>Next installments</h2>' + dueList(l); }],
  adds: ['How profit adds up', () => {
    const l = inScope(), T = k => total(l, k), pend = plus(...l.filter(o => o.tax && !o.taxIn).map(o => calc(o).tax));
    return card('How profit adds up', line('Sold for', both(T('sell'))) + line('Bought for', both(times(T('buy'), -1))) + line('Card fees', both(times(T('fee'), -1))) + line('Other costs', both(times(T('extra'), -1))) + line('<b>Profit on sales</b>', both(T('base'))) + line('Tax free' + (pend.eur ? `<small>${fmt(pend.eur, 'EUR')} not refunded yet</small>` : ''), both(T('tax'))));
  }],
  now: ['Buyers and stock', () => {
    const stock = all('order').filter(o => o.status === 'stock'), debt = all('order').filter(o => o.status === 'sold' && owed(o));
    return card('Buyers and stock', line(`Buyers still owe<small>${count(debt.length)}</small>`, both(plus(...debt.map(o => conv(owed(o), o.sellCur, o.rate))))) + line(`Not sold yet<small>${count(stock.length)}, at cost</small>`, both(total(stock, 'cost'))));
  }],
  owing: ['Who still owes', () => card('Who still owes', group(all('order').filter(o => o.status === 'sold' && owed(o)), o => o.buyer || 'No buyer name', o => conv(owed(o), o.sellCur, o.rate)))],
  method: ['Profit by payment method', () => card('Profit by payment method', group(inScope(), o => (db[o.method] || {}).name || 'Removed method', o => calc(o).profit))],
  buyers: ['Best buyers', () => card('Best buyers', group(inScope(), o => o.buyer || 'No buyer name', o => calc(o).profit, 5))],
  months: ['Profit by month', () => card('Profit by month', group(all('order').filter(o => o.status === 'sold'), o => o.sellDate.slice(0, 7), o => calc(o).profit, 6, true))],
  cards: ['Egyptian cards', cardsCard],
  spent: ['Where money in Egypt goes', () => spentCard('0000-01', '9999-12', 'All time')]
};
function group(l, key, value, max, byKey) {
  const g = new Map(); l.forEach(o => { const k = key(o); g.set(k, [...(g.get(k) || []), o]); });
  return [...g].map(([k, os]) => ({ k, n: os.length, v: plus(...os.map(value)) })).sort((a, b) => (byKey ? (a.k < b.k ? 1 : -1) : b.v.egp - a.v.egp)).slice(0, max || 99)
    .map(x => line(esc(byKey ? mName(x.k) : x.k) + `<small>${count(x.n)}</small>`, both(x.v))).join('');
}
const START = ['profit', 'forecast', 'due', 'adds', 'now'];
let dash = load(WKEY, null); // block ids shown, in order
const shown = () => (Array.isArray(dash) ? dash : START).filter(k => BLOCKS[k]);
function home() {
  return `<div class="top"><h1>Dashboard</h1><button class="btn alt" data-act="custom">Customize</button></div>
  ${all('order').length ? '' : '<div class="card empty" style="margin-bottom:12px"><h2>Add the first item</h2><p>Enter what it cost, how it was paid for and what it sold for. Profit appears here in EUR and EGP.</p><button class="btn" data-act="order">Add an item</button></div>'}
  <div class="top"><div class="chips" style="margin:0"><button data-act="scope" data-id="month" aria-pressed="${scope === 'month'}">Month</button><button data-act="scope" data-id="all" aria-pressed="${scope === 'all'}">All time</button></div>${scope === 'month' ? monthPick() : ''}</div>
  ${shown().map(k => `<section>${BLOCKS[k][1]()}</section>`).join('') || '<div class="card"><span class="mute">Tap Customize to choose what to see here.</span></div>'}`;
}
function customize() {
  const on = shown(), off = Object.keys(BLOCKS).filter(k => !on.includes(k));
  sheet('Customize dashboard', `<p class="mute" style="margin-bottom:12px">Only this phone changes. Each of you can have your own.</p><div class="list">${[...on, ...off].map((k, i) => `<div class="row"><label class="check" style="margin:0"><input type="checkbox" data-act="block" data-id="${k}" ${on.includes(k) ? 'checked' : ''}>${BLOCKS[k][0]}</label><span class="move">${on.includes(k) ? `<button data-act="up" data-id="${k}" aria-label="Move ${BLOCKS[k][0]} up" ${i ? '' : 'disabled'}>↑</button><button data-act="down" data-id="${k}" aria-label="Move ${BLOCKS[k][0]} down" ${i < on.length - 1 ? '' : 'disabled'}>↓</button>` : ''}</span></div>`).join('')}</div><div class="btns"><button class="btn alt" data-act="resetdash">Back to the original</button></div>`);
}
function setDash(l) { const d = $('#sheet'), y = d.scrollTop; dash = l; store(WKEY, l); customize(); d.scrollTop = y; draw(); }
function moveBlock(k, n) { const l = shown(), i = l.indexOf(k); l.splice(i, 1); l.splice(i + n, 0, k); setDash(l); }

function sales() {
  const F = { all: 'All', stock: 'Not sold', owed: 'Owes money', tax: 'Tax free due' };
  const l = all('order').filter(o => filter === 'all' || (filter === 'stock' && o.status === 'stock') || (filter === 'owed' && o.status === 'sold' && owed(o)) || (filter === 'tax' && o.tax && !o.taxIn))
    .sort((a, b) => ((a.sellDate || a.buyDate) < (b.sellDate || b.buyDate) ? 1 : -1));
  return `<div class="top"><h1>Items</h1><button class="btn" data-act="order">Add item</button></div>
  <div class="chips">${Object.keys(F).map(k => `<button data-act="filter" data-id="${k}" aria-pressed="${filter === k}">${F[k]}</button>`).join('')}</div>
  ${l.length ? `<div class="list">${l.map(o => {
    const c = calc(o), left = o.status === 'sold' && owed(o);
    return row('show', o.id, `<b>${esc(o.name)}</b><small>${o.status === 'sold' ? 'Sold ' + dName(o.sellDate) : 'Bought ' + dName(o.buyDate)}${o.buyer ? ' · ' + esc(o.buyer) : ''}</small>${left ? `<small class="warn">${fmt(left, o.sellCur)} to collect</small>` : ''}`,
      o.status === 'sold' ? `<b class="${tone(c.profit.egp)}">${fmt(c.profit.egp, 'EGP')}</b><small>${fmt(c.profit.eur, 'EUR')} profit</small>` : `${fmt(o.buy, o.buyCur)}<small>not sold</small>`);
  }).join('')}</div>` : '<div class="card empty"><p>Nothing here.</p></div>'}`;
}

let em = ''; // the month chosen on the Egypt screen; until then, the next one with an installment to cover
const egyptMonth = () => em || (dues(thisMonth(), addMonth(thisMonth(), 12)).find(d => d.left > 1) || {}).m || thisMonth();
const dueList = l => (l.length ? `<div class="list">${l.map(d => row('billpay', d.b.id + '|' + d.m, `<b>${esc(d.b.name)}</b><small>${dName(d.m + '-' + pad(Math.min(d.b.day, new Date(+d.m.slice(0, 4), +d.m.slice(5), 0).getDate())))}</small>`, `${fmt(d.b.amount, d.b.cur)}<small class="${d.left > 1 ? 'warn' : 'good'}">${d.left > 1 ? fmt(d.left, 'EGP') + ' left' : 'Covered'}</small>`)).join('')}</div>` : '<div class="card"><span class="mute">None due.</span></div>');
function forecastCard(m) {
  const f = forecast(m), short = f.gap > 1, part = n => (f.total > 0 ? Math.max(0, n) / f.total * 100 : 0);
  return `<div class="card"><div class="mute">Forecast cash in Egypt, to end of ${mName(m)}</div><div class="hero">${fmt(f.total, 'EGP')}</div><div class="num mute">${now() ? 'about ' + fmt(f.total / now(), 'EUR') : ''}</div>
  <div class="bar"><i class="s" style="width:${part(f.paid + f.sent)}%"></i><i class="x" style="width:${part(f.wait)}%"></i><i class="p" style="width:${part(f.plan)}%"></i></div>
  <div class="key"><span><i class="s"></i>In Egypt</span><span><i class="x"></i>Buyers still to pay</span><span><i class="p"></i>Planned</span></div>
  <div style="margin-top:12px">${line(`Already paid by buyers<small>not assigned yet, of ${fmt(f.paidAll, 'EGP')} received</small>`, fmt(f.paid, 'EGP'))}${line(`Already transferred<small>not assigned yet, of ${fmt(f.sentAll, 'EGP')} received</small>`, fmt(f.sent, 'EGP'))}${line('Still to receive from buyers', fmt(f.wait, 'EGP'))}${line('Planned from other sources', fmt(f.plan, 'EGP'))}
  ${line('Installments not covered', fmt(-f.bills, 'EGP'))}${line('Owed on Egyptian cards', fmt(-f.cards, 'EGP'))}${line(`<b>${short ? 'Still to find' : 'Left over'}</b>`, `<b>${fmt(Math.abs(f.gap), 'EGP')}</b>` + (now() ? `<small>${fmt(Math.abs(f.gap) / now(), 'EUR')}</small>` : ''), short ? 'warn' : 'good')}</div>
  ${short ? `<div class="btns"><button class="btn" data-act="plan" data-gap="${Math.round(f.gap)}" data-month="${m}">Choose where it comes from</button></div>` : ''}</div>`;
}
function spentCard(a, b, when) {
  const dest = {}; allocs().filter(x => x.month >= a && x.month <= b).forEach(x => { const d = dest[x.to] = dest[x.to] || { sale: 0, xfer: 0 }; d[kindOf(x)] += x.egp; });
  return card(`Where money goes <small>${when}</small>`, Object.keys(dest).sort((x, y) => dest[y].sale + dest[y].xfer - dest[x].sale - dest[x].xfer).map(k => line(esc(destName(k)) + `<small>${[dest[k].sale && 'sales ' + fmt(dest[k].sale, 'EGP'), dest[k].xfer && 'transfers ' + fmt(dest[k].xfer, 'EGP')].filter(Boolean).join(' · ')}</small>`, fmt(dest[k].sale + dest[k].xfer, 'EGP'))).join(''));
}
function cardsCard() {
  return card('Egyptian cards', cards().filter(c => c.spent || c.back).map(c => line(esc(c.m.name) + `<small>spent ${fmt(c.spent, 'EGP')} · repaid ${fmt(c.back, 'EGP')}</small>`, c.left > 1 ? fmt(c.left, 'EGP') + ' owed' : 'Repaid', c.left > 1 ? 'warn' : 'good')).join(''));
}
function egypt() {
  const m = egyptMonth(), a = m < thisMonth() ? m : thisMonth(), when = a === m ? mName(m) : mName(a) + ' to ' + mName(m), src = sources();
  const list = dues('0000-01', m).filter(d => d.m >= a || (d.left > 1 && m >= thisMonth()));
  const inn = src.filter(z => z.date.slice(0, 7) >= a && z.date.slice(0, 7) <= m);
  const egCard = z => (db[(get((get(z.id) || {}).order) || {}).method] || {}).kind === 'eg';
  const add = f => sum(inn.filter(f), z => z.egp), viaEu = add(z => z.kind === 'sale' && !egCard(z)), viaEg = add(z => z.kind === 'sale' && egCard(z)), viaX = add(z => z.kind === 'xfer');
  const plans = all('plan').filter(x => !x.done).sort((x, y) => (x.month < y.month ? -1 : 1));
  return `<div class="top"><h1>Egypt</h1><div class="month"><button data-act="eprev" aria-label="Previous month">‹</button><b>${mName(m)}</b><button data-act="enext" aria-label="Next month">›</button></div></div>
  ${forecastCard(m)}
  <div class="btns"><button class="btn" data-act="alloc">Assign money</button><button class="btn alt" data-act="xfer">Add transfer</button></div>
  <h2>Where the rest will come from</h2>${plans.length ? `<div class="list">${plans.map(x => row('plan', x.id, `<b>${esc(x.from)}</b><small>Expected ${mName(x.month)}${x.note ? ' · ' + esc(x.note) : ''}</small>`, `${fmt(x.amount, x.cur)}<small>planned</small>`)).join('')}</div>` : '<div class="card"><span class="mute">No planned money yet.</span></div>'}
  <div class="btns" style="margin-top:12px"><button class="btn alt" data-act="plan" data-month="${m}">Add planned money</button></div>
  <h2>Installments <small>${when}</small></h2>${dueList(list)}
  <div class="btns" style="margin-top:12px"><button class="btn alt" data-act="bill">Add installment</button></div>
  ${card(`How money reached Egypt <small>${when}</small>`, line('Sales of items bought with European money<small>Works like a transfer, without sending cash</small>', fmt(viaEu, 'EGP')) + line('Sales of items bought on Egyptian cards', fmt(viaEg, 'EGP')) + line('Transfers and other money', fmt(viaX, 'EGP')) + line('<b>Total in</b>', '<b>' + fmt(viaEu + viaEg + viaX, 'EGP') + '</b>'))}
  ${spentCard(a, m, when)}${cardsCard()}
  <h2>Every payment into Egypt</h2>
  ${src.length ? `<div class="list">${src.map(z => { const f = z.egp - used(z.id); return row('source', z.id, `<b>${esc(z.name)}</b><small>${dName(z.date)} · ${z.kind === 'sale' ? 'buyer paid' : 'transfer'}</small>`, `${fmt(z.egp, 'EGP')}<small class="${f > 1 ? 'warn' : ''}">${f > 1 ? fmt(f, 'EGP') + ' free' : f < -1 ? 'over-assigned' : 'all assigned'}</small>`); }).join('')}</div>` : '<div class="card"><span class="mute">Buyer payments made in Egypt and your transfers show up here.</span></div>'}`;
}

function more() {
  return `<div class="top"><h1>Settings</h1></div>
  <h2>Payment methods</h2><div class="list">${inOrder(all('method')).map(m => row('method', m.id, `<b>${esc(m.name)}</b><small>${m.kind === 'eg' ? 'Egyptian card, repaid in EGP' : 'European money'}</small>`, `${m.fee || 0}%<small>fee</small>`)).join('')}</div>
  <div class="btns" style="margin-top:12px"><button class="btn alt" data-act="method">Add method</button></div>
  <h2>All installments</h2>${all('bill').length ? `<div class="list">${all('bill').map(b => row('bill', b.id, `<b>${esc(b.name)}</b><small>From ${mName(b.start)}${b.end ? ' to ' + mName(b.end) : ''}</small>`, fmt(b.amount, b.cur))).join('')}</div>` : '<div class="card"><span class="mute">None yet.</span></div>'}
  <div class="btns" style="margin-top:12px"><button class="btn alt" data-act="bill">Add installment</button></div>
  <h2>Spending categories</h2><div class="list">${inOrder(all('cat')).map(c => row('cat', c.id, `<b>${esc(c.name)}</b>`, '')).join('')}</div>
  <div class="btns" style="margin-top:12px"><button class="btn alt" data-act="cat">Add category</button></div>
  <h2>Use it together</h2><div class="card">${link.token ? `<p><b>${syncErr ? 'Not syncing' : 'Connected'}</b> as ${esc(link.me)}</p><p class="${syncErr ? 'bad' : 'mute'}">${esc(syncErr || (syncAt ? 'Last synced ' + new Date(syncAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : 'Syncing…'))}</p><div class="btns"><button class="btn" data-act="syncnow">Sync now</button><button class="btn alt" data-act="link">Change</button><button class="btn del" data-act="unlink">Disconnect</button></div>` : '<p class="mute">Two phones can share the same records, and both can add, edit and delete everything. They meet in a private GitHub repository only you two can open.</p><div class="btns"><button class="btn" data-act="link">Connect this phone</button></div>'}</div>
  <h2>Backup</h2><div class="card"><p class="mute">${link.token ? 'Your records are on this phone and in your private repository. A backup is an extra copy.' : 'Everything is kept on this phone only. Save a backup often: deleting the app deletes its data.'} Opening a backup from another phone adds its changes to yours; for the same record, the newest change wins.</p>
  <div class="btns"><button class="btn" data-act="export">Save or send backup</button><button class="btn alt" data-act="import">Open backup</button><button class="btn alt" data-act="csv">Export for Excel</button></div><input type="file" id="file" accept=".json,application/json" hidden></div>
  <h2>Exchange rates</h2><div class="card"><p class="mute">Online rates are market rates, updated once a day. Banks and cards add their own margin. <a href="https://www.exchangerate-api.com" target="_blank" rel="noopener">Rates By Exchange Rate API</a>, with Currency-API as backup.</p></div>`;
}

function draw() {
  drawRate();
  $('#view').innerHTML = (canSave ? '' : '<div class="card warn" style="margin-bottom:16px">Preview only: nothing you enter here will be kept.</div>') + { home, sales, egypt, more }[tab]();
  const b = ([k, n]) => `<button data-act="tab" data-id="${k}" ${tab === k ? 'aria-current="page"' : ''}>${n}</button>`;
  $('#tabs').innerHTML = b(TABS[0]) + b(TABS[1]) + '<button class="add" data-act="add" aria-label="Add">+</button>' + b(TABS[2]) + b(TABS[3]);
}

// ---------- sheets and forms ----------
let form = null; // {save(values), live(values)}
function sheet(title, body, f) {
  form = f || null;
  const d = $('#sheet');
  d.innerHTML = `<div class="head"><h1>${title}</h1><button data-act="close">Close</button></div><div class="body">${body}${f ? '<div id="live"></div><p class="err" id="err" role="alert"></p><button class="btn" style="width:100%" data-act="save">Save</button>' : ''}${f && f.del ? `<button class="btn del" style="width:100%;margin-top:8px" data-act="kill" data-id="${esc(f.del)}">Delete</button>` : ''}</div>`;
  if (!d.open) d.showModal();
  d.scrollTop = 0; live();
}
const close = () => { $('#sheet').close(); form = null; draw(); };
const val = v => (v == null || v === 0 ? '' : esc(v));
const text = (n, l, v, x) => `<label>${l}<input name="${n}" value="${esc(v)}" autocomplete="off" ${x || ''}></label>`;
const number = (n, l, v) => `<label>${l}<input name="${n}" value="${val(v)}" inputmode="decimal" autocomplete="off" placeholder="0"></label>`;
const date = (n, l, v) => `<label>${l}<input type="date" name="${n}" value="${esc(v)}"></label>`;
const pick = (n, l, opts, v) => `<label>${l}<select name="${n}">${opts.map(([k, t]) => `<option value="${esc(k)}" ${k === v ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;
const money = (n, l, v, cur) => `<div class="lab">${l}<div class="money"><input name="${n}" aria-label="${l}" value="${val(v)}" inputmode="decimal" autocomplete="off" placeholder="0"><select name="${n}Cur" aria-label="${l} currency"><option ${cur === 'EUR' ? 'selected' : ''}>EUR</option><option ${cur === 'EGP' ? 'selected' : ''}>EGP</option></select></div></div>`;
const check = (n, l, v) => `<label class="check"><input type="checkbox" name="${n}" ${v ? 'checked' : ''}>${l}</label>`;
const vals = () => { const o = {}; $('#sheet').querySelectorAll('[name]').forEach(e => { o[e.name] = e.type === 'checkbox' ? e.checked : e.value.trim(); }); return o; };
const el = n => $(`#sheet [name="${n}"]`);
function live() { if (form && form.live) $('#live').innerHTML = form.live(vals()) || ''; }
const need = (ok, m) => { if (!ok) throw new Error(m); };
const amount = (s, l) => { const n = num(s); need(n >= 0, l + ' isn’t a number'); return r2(n); };

const safeLink = u => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) && x.hostname.includes('.') ? x.href : ''; } catch (e) { return ''; } };
// Names used before that contain what's being typed, the most recent first.
function suggest(field) {
  $('#sheet').querySelectorAll('.sug').forEach(x => { x.innerHTML = ''; });
  const box = $('#sug-' + field); if (!box) return;
  const q = el(field).value.trim().toLowerCase(); if (!q) return;
  const seen = new Map();
  all('order').sort((a, b) => b.u - a.u).forEach(o => { const k = (o[field] || '').toLowerCase(); if (k.includes(q) && k !== q && !seen.has(k)) seen.set(k, o[field]); });
  box.innerHTML = [...seen.values()].sort((a, b) => b.toLowerCase().startsWith(q) - a.toLowerCase().startsWith(q)).slice(0, 5).map(n => `<button type="button" data-act="fill" data-field="${field}" data-id="${esc(n)}">${esc(n)}</button>`).join('');
}

function orderForm(id) {
  const old = get(id), ms = all('method');
  const o = old || { name: '', buyDate: today(), buyCur: 'EUR', method: ms[0] && ms[0].id, fee: ms[0] ? ms[0].fee : 0, extraCur: 'EUR', taxCur: 'EUR', status: 'stock', sellCur: 'EGP', sellDate: today(), rate: r2(now()) };
  if (o.method && !ms.some(m => m.id === o.method) && db[o.method]) ms.push({ id: o.method, name: 'Removed method' });
  const read = v => ({ name: v.name, buyer: v.buyer, link: v.link && !/^[a-z]+:/i.test(v.link) ? 'https://' + v.link : v.link, buyDate: v.buyDate, buy: amount(v.buy, 'Buying price'), buyCur: v.buyCur, method: v.method, fee: amount(v.fee, 'Card fee'), extra: amount(v.extra, 'Other costs'), extraCur: v.extraCur,
    tax: amount(v.tax, 'Tax free'), taxCur: v.taxCur, taxIn: v.taxIn, status: v.sold ? 'sold' : 'stock', payIn: v.payIn, sell: amount(v.sell, 'Selling price'), sellCur: v.sellCur, sellDate: v.sold ? v.sellDate : '', rate: num(v.rate, true) });
  sheet(old ? 'Edit item' : 'New item',
    text('name', 'Item name', o.name, 'placeholder="Gucci Marmont bag" autocorrect="off"') + '<div class="sug" id="sug-name"></div>' +
    text('buyer', 'Buyer name', o.buyer || '', 'autocorrect="off" autocapitalize="words"') + '<div class="sug" id="sug-buyer"></div>' +
    text('link', 'Product link (optional)', o.link || '', 'type="url" inputmode="url" autocapitalize="off" placeholder="https://"') +
    '<h2>Bought</h2>' + money('buy', 'Buying price', o.buy, o.buyCur) +
    pick('method', 'Paid with', ms.map(m => [m.id, m.name]), o.method) + '<div class="two">' + number('fee', 'Card fee %', o.fee) + date('buyDate', 'Date bought', o.buyDate) + '</div>' +
    money('extra', 'Other costs (shipping, customs)', o.extra, o.extraCur) +
    '<h2>Tax free</h2>' + money('tax', 'Tax free refund', o.tax, o.taxCur) + check('taxIn', 'Refund received', o.taxIn) +
    '<h2>Sold</h2>' + money('sell', 'Selling price', o.sell, o.sellCur) + check('sold', 'This item is sold', o.status === 'sold') + date('sellDate', 'Date sold', o.sellDate || today()) +
    (old && old.status === 'sold' ? '' : check('paidNow', 'Buyer already paid in full', false)) + pick('payIn', 'Buyer pays in', [['eg', 'Egypt'], ['eu', 'Europe']], o.payIn || 'eg') +
    '<h2>Exchange rate for this item</h2>' + number('rate', 'EGP for €1', o.rate) + (now() ? `<button class="btn alt" type="button" data-act="userate">Use today’s ${now().toFixed(2)}</button>` : ''),
    {
      del: old && old.id,
      live(v) {
        let c; try { c = calc(read(v)); } catch (e) { return ''; }
        if (!(num(v.rate, true) > 0)) return '';
        return `<div class="calc" style="margin-top:16px">${line('Total cost', both(c.cost))}${c.sell.egp ? line('Profit on sale', both(c.base), tone(c.base.egp)) + line('Tax free', both(c.tax)) + line('<b>Total profit</b>', `<b>${both(c.profit)}</b>`, tone(c.profit.egp)) : ''}</div>`;
      },
      save(v) {
        const n = read(v), paid = v.paidNow;
        need(n.name, 'Give the item a name'); need(!n.link || safeLink(n.link), 'That product link doesn’t look right'); need(n.buy > 0, 'Enter the buying price'); need(n.rate > 0, 'Enter the exchange rate'); need(n.buyDate, 'Choose the date bought');
        if (paid) n.status = 'sold', n.sellDate = v.sellDate;
        if (n.status === 'sold') { need(n.sell > 0, 'Enter the selling price'); need(n.sellDate, 'Choose the date sold'); }
        const r = put({ ...(old || {}), ...n, t: 'order' });
        if (paid && owed(r)) put({ t: 'pay', order: r.id, amount: owed(r), cur: r.sellCur, date: r.sellDate, where: r.payIn, rate: r.rate });
        showOrder(r.id); toast('Saved'); return true;
      }
    });
}

function showOrder(id) {
  const o = get(id); if (!o) return close();
  const c = calc(o), ps = pays(id), left = owed(o);
  sheet(esc(o.name), `<div class="card">${line('Bought for', both(c.buy))}${c.fee.egp ? line(`Card fee ${o.fee}%`, both(c.fee)) : ''}${c.extra.egp ? line('Other costs', both(c.extra)) : ''}${c.sell.egp ? line(o.status === 'sold' ? 'Sold for' : 'Asking price', both(c.sell)) + line(o.status === 'sold' ? 'Profit on sale' : 'Expected profit', both(c.base), tone(c.base.egp)) : ''}${o.tax ? line('Tax free' + `<small>${o.taxIn ? 'Received' : 'Not refunded yet'}</small>`, both(c.tax)) : ''}${c.sell.egp ? line('<b>Total profit</b>', `<b>${both(c.profit)}</b>`, tone(c.profit.egp)) : ''}</div>
  <div class="card">${line('Paid with', esc((db[o.method] || {}).name || 'Removed method'))}${line('Bought', dName(o.buyDate))}${o.status === 'sold' ? line('Sold', dName(o.sellDate)) : ''}${o.buyer ? line('Buyer', esc(o.buyer)) : ''}${safeLink(o.link) ? line('Product', `<a href="${esc(safeLink(o.link))}" target="_blank" rel="noopener noreferrer">Open link</a>`) : ''}${line('Exchange rate', '€1 = ' + o.rate.toFixed(2) + ' EGP')}${o.by ? line('Last changed by', esc(o.by)) : ''}</div>
  <div class="btns"><button class="btn alt" data-act="order" data-id="${esc(id)}">${o.status === 'sold' ? 'Edit' : 'Edit or mark sold'}</button></div>
  <h2>Buyer payments</h2>${ps.length ? `<div class="list">${ps.map(p => row('source', p.id, `<b>${fmt(p.amount, p.cur)}</b><small>${dName(p.date)} · ${p.where === 'eg' ? 'in Egypt' : 'in Europe'}</small>`, p.where === 'eg' ? 'Where it went ›' : 'Edit ›')).join('')}</div>` : '<div class="card"><span class="mute">No payments yet.</span></div>'}
  ${left ? `<p class="warn" style="margin-top:10px">${fmt(left, o.sellCur)} still to collect</p>` : ''}<div class="btns" style="margin-top:12px"><button class="btn" data-act="pay" data-order="${esc(id)}">Add payment</button></div>`);
}

function payForm(id, order) {
  const old = get(id), o = get(old ? old.order : order);
  const p = old || { amount: owed(o), cur: o.sellCur, date: today(), where: o.payIn || 'eg', rate: r2(now()) || o.rate };
  sheet(old ? 'Edit payment' : 'Buyer payment', money('amount', 'Amount received', p.amount, p.cur) + pick('where', 'Received in', [['eg', 'Egypt'], ['eu', 'Europe']], p.where) + date('date', 'Date', p.date) + number('rate', 'EGP for €1 that day', p.rate), {
    del: old && old.id,
    save(v) {
      const n = { ...p, t: 'pay', order: o.id, amount: amount(v.amount, 'Amount'), cur: v.amountCur, date: v.date, where: v.where, rate: num(v.rate, true) };
      need(n.amount > 0, 'Enter the amount'); need(n.date, 'Choose the date'); need(n.rate > 0, 'Enter the exchange rate');
      if (old) need((n.where === 'eg' ? payV(n).egp : 0) >= used(old.id) - 1, fmt(used(old.id), 'EGP') + ' of this payment is already assigned. Remove that first.');
      const r = put(n); r.where === 'eg' ? showSource(r.id) : showOrder(o.id); toast('Saved'); return true;
    }
  });
}

const PLACES = ['Bank transfer', 'Revolut', 'Cash from Europe', 'Transfer service', 'Savings in Egypt', 'Salary in Egypt', 'Other'];
// Money that isn't in Egypt yet: where it should come from, and when.
function planForm(id, gap, m) {
  const old = get(id), x = old || { from: PLACES[0], amount: +gap || 0, cur: 'EGP', month: m || egyptMonth() };
  sheet(old ? 'Planned money' : 'Where will it come from?', pick('from', 'Comes from', PLACES.map(z => [z, z]), x.from) + money('amount', 'Amount', x.amount, x.cur) + text('month', 'Expected in', x.month, 'type="month"') + text('note', 'Note (optional)', x.note || '') + (old ? `<button class="btn alt" style="width:100%" data-act="arrived" data-id="${esc(id)}">It arrived in Egypt</button>` : '<p class="mute">You can split the amount: save one source, then add another.</p>'), {
    del: old && old.id,
    save(v) {
      const n = { ...x, t: 'plan', from: v.from, amount: amount(v.amount, 'Amount'), cur: v.amountCur, month: v.month, note: v.note };
      need(n.amount > 0, 'Enter the amount'); need(/^\d{4}-\d{2}$/.test(n.month), 'Choose the month, like 2027-01');
      put(n); close(); toast('Saved'); return true;
    }
  });
}

function xferForm(id, plan) {
  const old = get(id), pl = get(plan), v0 = pl && conv(pl.amount, pl.cur, now()), local = pl && / in Egypt$/.test(pl.from);
  const x = old || { date: today(), how: pl ? pl.from : PLACES[0], ...(pl ? { eur: local ? 0 : r2(v0.eur), egp: Math.round(v0.egp), note: pl.note } : {}) };
  sheet(old ? 'Edit transfer' : 'Transfer to Egypt', number('eur', 'Sent from Europe (EUR, empty if none)', x.eur) + number('fee', 'Transfer fee (EUR)', x.fee) + number('egp', 'Arrived in Egypt (EGP)', x.egp) +
    (now() ? '<button class="btn alt" type="button" data-act="fillegp" style="margin-bottom:14px">Fill in at today’s rate</button>' : '') +
    pick('how', 'How', [...new Set([...PLACES, x.how])].map(z => [z, z]), x.how) + date('date', 'Date', x.date) + text('note', 'Note (optional)', x.note || ''), {
    del: old && old.id,
    live(v) { const e = num(v.eur), g = num(v.egp), f = num(v.fee) || 0; return e > 0 && g > 0 ? `<div class="calc">${line('Rate you got', '€1 = ' + (g / e).toFixed(2) + ' EGP')}${line('After the fee', '€1 = ' + (g / (e + f)).toFixed(2) + ' EGP')}</div>` : ''; },
    save(v) {
      const n = { ...x, t: 'xfer', eur: amount(v.eur, 'Amount sent'), fee: amount(v.fee, 'Fee'), egp: amount(v.egp, 'Amount arrived'), how: v.how, date: v.date, note: v.note };
      need(n.egp > 0, 'Enter the amount that arrived'); need(n.date, 'Choose the date');
      if (old) need(n.egp >= used(old.id) - 1, fmt(used(old.id), 'EGP') + ' of this transfer is already assigned. Remove that first.');
      if (pl) put({ ...pl, done: 1 });
      showSource(put(n).id); toast('Saved'); return true;
    }
  });
}

// One payment or transfer into Egypt, and everything it paid for.
function showSource(id) {
  const r = get(id); if (!r) return close();
  if (r.t === 'pay' && r.where !== 'eg') return payForm(id);
  const z = sources().find(q => q.id === id), as = allocs().filter(a => a.from === id), f = z.egp - used(id);
  let split = '';
  if (r.t === 'pay' && get(r.order)) {
    const o = get(r.order), c = calc(o);
    if (c.sell.egp) { const k = z.egp / c.sell.egp; split = line('Covers what the item cost', fmt(c.cost.egp * k, 'EGP')) + line('Profit in this payment<small>without tax free</small>', fmt(c.base.egp * k, 'EGP'), tone(c.base.egp)); }
  }
  sheet(esc(z.name), `<div class="card"><div class="mute">${z.kind === 'sale' ? 'Buyer paid' : esc(r.how)} · ${dName(z.date)}</div><div class="hero">${fmt(z.egp, 'EGP')}</div>${r.note ? `<p>${esc(r.note)}</p>` : ''}<div style="margin-top:10px">${split}${line('Assigned', fmt(used(id), 'EGP'))}${line('<b>No job yet</b>', `<b>${fmt(f, 'EGP')}</b>`, f > 1 ? 'warn' : '')}</div></div>
  <h2>Where it went</h2>${as.length ? `<div class="list">${as.map(a => row('editalloc', a.id, `<b>${esc(destName(a.to))}</b><small>For ${mName(a.month)}${a.note ? ' · ' + esc(a.note) : ''}</small>`, fmt(a.egp, 'EGP'))).join('')}</div>` : '<div class="card"><span class="mute">Not assigned yet.</span></div>'}
  <div class="btns">${f > 1 ? `<button class="btn" data-act="alloc" data-from="${esc(id)}">Assign money</button>` : ''}<button class="btn alt" data-act="${r.t === 'pay' ? 'pay' : 'xfer'}" data-id="${esc(id)}">Edit ${r.t === 'pay' ? 'payment' : 'transfer'}</button></div>`);
}

function allocForm(id, from, to, mm0) {
  const old = get(id), src = sources().map(z => ({ ...z, free: z.egp - used(z.id, id) })).filter(z => z.free > 1 || (old && z.id === old.from));
  if (!src.length) return sheet('Assign money', '<div class="card empty"><h2>No money to assign</h2><p>Add a buyer payment made in Egypt, or a transfer, and you can choose where it goes.</p><button class="btn" data-act="xfer">Add transfer</button></div>');
  const due = t => { const b = get(t); return b && b.t === 'bill' ? nextDue(b) : thisMonth(); };
  const dests = inOrder([...all('bill'), ...all('cat'), ...all('method').filter(x => x.kind === 'eg')]).map(x => [x.id, destName(x.id)]);
  if (old && !dests.some(d => d[0] === old.to)) dests.push([old.to, destName(old.to)]);
  const a = old || { from: from || src[0].id, to: to || (dests[0] || [])[0] };
  const m = old ? old.month : mm0 || due(a.to);
  // What an installment still needs, up to what the chosen payment has left.
  const suggest = (f, t, mm) => { const b = get(t), z = src.find(q => q.id === f) || src[0]; return b && b.t === 'bill' ? r2(Math.min(z.free, Math.max(0, billEgp(b) - sum(toBill(b, mm), q => q.egp)))) : 0; };
  const start = old ? old.egp : suggest(a.from, a.to, m);
  sheet(old ? 'Edit' : 'Assign money', pick('from', 'Take from', src.map(z => [z.id, `${z.name} · ${fmt(z.free, 'EGP')} free`]), a.from) + pick('to', 'Spend on', dests, a.to) + number('egp', 'Amount (EGP)', r2(start)) + text('month', 'For month', m, 'type="month"') + text('note', 'Note (optional)', a.note || ''), {
    del: old && old.id,
    changed(n) { if (!old && ['from', 'to', 'month'].includes(n)) { if (n === 'to') el('month').value = due(el('to').value); const v = vals(); el('egp').value = val(suggest(v.from, v.to, v.month)); } },
    live(v) {
      const z = src.find(q => q.id === v.from), n = num(v.egp) || 0, t = get(v.to); let h = line('Left in this payment', fmt(z.free - n, 'EGP'), z.free - n < -1 ? 'bad' : '');
      if (t && t.t === 'bill' && v.month) h += line('Left on ' + esc(t.name), fmt(Math.max(0, billEgp(t) - sum(toBill(t, v.month).filter(q => q.id !== id), q => q.egp) - n), 'EGP'));
      if (t && t.t === 'method') h += line('Owed on this card', fmt(cards().find(c => c.m.id === t.id).left + (old && old.to === t.id ? old.egp : 0) - n, 'EGP'));
      return `<div class="calc">${h}</div>`;
    },
    save(v) {
      const z = src.find(q => q.id === v.from), n = amount(v.egp, 'Amount'), t = get(v.to);
      need(n > 0, 'Enter the amount'); need(n <= z.free + 1, 'Only ' + fmt(z.free, 'EGP') + ' is free in this payment'); need(/^\d{4}-\d{2}$/.test(v.month), 'Choose the month, like 2026-12');
      need(!t || t.t !== 'bill' || billOn(t, v.month), t && t.name + ' isn’t due in ' + mName(v.month) + '. Next is ' + mName(nextDue(t)));
      put({ ...(old || {}), t: 'alloc', from: v.from, to: v.to, egp: n, month: v.month, note: v.note });
      from || old ? showSource(v.from) : close(); toast('Assigned'); return true;
    }
  });
}

function billForm(id) {
  const old = get(id), b = old || { cur: 'EGP', day: 1, start: thisMonth(), every: 1 };
  sheet(old ? 'Edit installment' : 'New installment', text('name', 'Name', b.name || '', 'placeholder="Apartment installment"') + money('amount', 'Amount each time', b.amount, b.cur) +
    '<div class="two">' + number('day', 'Due day', b.day) + pick('every', 'Repeats', [['1', 'Every month'], ['3', 'Every 3 months'], ['6', 'Every 6 months'], ['12', 'Every year']], String(b.every)) + text('start', 'First month', b.start, 'type="month"') + text('end', 'Last month (optional)', b.end || '', 'type="month"') + '</div>', {
    del: old && old.id,
    save(v) {
      const n = { ...b, t: 'bill', name: v.name, amount: amount(v.amount, 'Amount'), cur: v.amountCur, day: num(v.day), every: +v.every, start: v.start, end: v.end };
      need(n.name, 'Give it a name'); need(n.amount > 0, 'Enter the amount'); need(n.day >= 1 && n.day <= 31 && n.day % 1 === 0, 'Due day is 1 to 31');
      need(/^\d{4}-\d{2}$/.test(n.start), 'Choose the first month, like 2026-12'); need(!n.end || (/^\d{4}-\d{2}$/.test(n.end) && n.end >= n.start), 'The last month must be after the first');
      put(n); close(); toast('Saved'); return true;
    }
  });
}
function billPay(key) {
  const [id, month] = key.split('|'), b = get(id), as = toBill(b, month), d = billEgp(b) - sum(as, a => a.egp);
  sheet(esc(b.name), `<div class="card">${line('Due', `${b.day} ${mName(month)}`)}${line('Amount', fmt(b.amount, b.cur))}${line('<b>Still to cover</b>', `<b>${fmt(Math.max(0, d), 'EGP')}</b>`, d > 1 ? 'warn' : 'good')}</div>
  <h2>Paid from</h2>${as.length ? `<div class="list">${as.map(a => row('editalloc', a.id, `<b>${esc((sources().find(z => z.id === a.from) || {}).name || 'Removed')}</b><small>${kindOf(a) === 'sale' ? 'Sale' : 'Transfer'}</small>`, fmt(a.egp, 'EGP'))).join('')}</div>` : '<div class="card"><span class="mute">Nothing yet.</span></div>'}
  <div class="btns">${d > 1 ? `<button class="btn" data-act="alloc" data-to="${esc(id)}" data-month="${esc(month)}">Assign money</button>` : ''}<button class="btn alt" data-act="bill" data-id="${esc(id)}">Edit installment</button></div>`);
}
function methodForm(id) {
  const old = get(id), m = old || { kind: 'eu', fee: 0 };
  sheet(old ? 'Edit method' : 'New payment method', text('name', 'Name', m.name || '') + pick('kind', 'Type', [['eu', 'European money'], ['eg', 'Egyptian card, repaid in EGP']], m.kind) + number('fee', 'Fee %, added to new items', m.fee) + '<p class="mute">Egyptian banks usually add a fee to purchases abroad. Check a card statement for the real figure.</p>', {
    del: old && !all('order').some(o => o.method === id) && id,
    save(v) { need(v.name, 'Give it a name'); put({ ...m, t: 'method', name: v.name, kind: v.kind, fee: amount(v.fee, 'Fee') }); close(); return true; }
  });
}
function catForm(id) {
  const old = get(id);
  sheet(old ? 'Edit category' : 'New category', text('name', 'Name', old ? old.name : ''), { del: old && !allocs().some(a => a.to === id) && id, save(v) { need(v.name, 'Give it a name'); put({ ...(old || {}), t: 'cat', name: v.name }); close(); return true; } });
}
function rateForm() {
  sheet('Exchange rate', `<div class="card">${line('Online rate', rate.live ? '€1 = ' + rate.live.toFixed(2) + ' EGP' : 'Not available')}${rate.live ? line('Published', new Date(rate.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })) + line('Source', esc(rate.src)) : ''}</div><div class="btns" style="margin-bottom:18px"><button class="btn alt" data-act="refresh">Update now</button></div>` +
    check('on', 'Use my own rate', rate.on) + number('manual', 'My rate: EGP for €1', rate.manual || r2(now())) + '<p class="mute">Items already saved keep the rate they were saved with.</p>', {
    save(v) { const n = num(v.manual, true), on = v.on || !rate.live; need(!on || n > 0, 'Enter a rate'); rate.on = on; if (on) rate.manual = n; store(RKEY, rate); close(); return true; }
  });
}

// ---------- backup ----------
async function give(name, type, data) {
  const f = new File([data], name, { type });
  if (navigator.canShare && navigator.canShare({ files: [f] })) { try { await navigator.share({ files: [f] }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 6e4);
}
const TYPES = ['order', 'pay', 'xfer', 'alloc', 'bill', 'method', 'cat', 'plan'];
const DATE = /^\d{4}-\d{2}-\d{2}$/, MON = /^\d{4}-\d{2}$/, CUR = c => c === 'EUR' || c === 'EGP', N = n => typeof n === 'number' && isFinite(n) && n >= 0;
const VALID = {
  order: r => N(r.buy) && N(r.sell) && N(r.rate) && r.rate > 0 && CUR(r.buyCur) && CUR(r.sellCur) && DATE.test(r.buyDate) && (r.status === 'stock' || (r.status === 'sold' && DATE.test(r.sellDate))),
  pay: r => N(r.amount) && CUR(r.cur) && N(r.rate) && r.rate > 0 && DATE.test(r.date), xfer: r => N(r.eur) && N(r.egp) && DATE.test(r.date),
  alloc: r => N(r.egp) && MON.test(r.month), bill: r => N(r.amount) && CUR(r.cur) && N(r.day) && N(r.every) && MON.test(r.start), method: r => N(r.fee), cat: () => true, plan: r => N(r.amount) && CUR(r.cur) && MON.test(r.month) };
function merge(map) {
  let n = 0, bad = 0;
  for (const [id, r] of Object.entries(map)) {
    if (!r || r.id !== id || !TYPES.includes(r.t) || !(r.u >= 0) || !(r.del || VALID[r.t](r))) { bad++; continue; }
    if (!db[id] || r.u > db[id].u) { db[id] = r; n++; }
  }
  return { n, bad };
}
async function importFile(f) {
  try {
    const j = JSON.parse(await f.text()); need(j.app === 'nomadfinds-finance' && j.db, 'x');
    const { n, bad } = merge(j.db);
    // A setup file may also rename or reorder what's there, and drop starter categories nobody used.
    for (const [id, x] of Object.entries(j.set || {})) if (get(id)) put({ ...get(id), name: String(x.name), ord: +x.ord });
    for (const id of j.remove || []) if ((get(id) || {}).t === 'cat' && !allocs().some(a => a.to === id)) kill(id);
    save(); draw(); toast(`${n} record${n === 1 ? '' : 's'} updated${bad ? `, ${bad} unreadable skipped` : ''}`);
  } catch (e) { toast('That isn’t a NomadFinds-Finance backup'); }
}
function csv() {
  const q = v => '"' + String(v == null ? '' : v).replace(/^[=+@]/, "'$&").replace(/"/g, '""') + '"';
  const rows = [['Item', 'Buyer', 'Link', 'Bought', 'Sold', 'Paid with', 'EGP per EUR', 'Buying price', 'Currency', 'Selling price', 'Currency', 'Cost EUR', 'Cost EGP', 'Tax free EUR', 'Tax free received', 'Profit EUR', 'Profit EGP', 'Still owed', 'Currency']];
  for (const o of all('order')) { const c = calc(o), s = o.status === 'sold'; rows.push([o.name, o.buyer, o.link, o.buyDate, o.sellDate, (db[o.method] || {}).name, o.rate, o.buy, o.buyCur, o.sell || '', o.sellCur, r2(c.cost.eur), r2(c.cost.egp), r2(c.tax.eur), o.tax ? (o.taxIn ? 'yes' : 'no') : '', s ? r2(c.profit.eur) : '', s ? r2(c.profit.egp) : '', s ? owed(o) : '', o.sellCur]); }
  give('nomadfinds-finance-' + today() + '.csv', 'text/csv', '\ufeff' + rows.map(r => r.map(q).join(',')).join('\r\n'));
}

// ---------- sharing between two phones ----------
// One file in a private GitHub repository. Each phone merges it with its own records (newest change wins) and
// writes back only when it has something newer; the file's sha stops one phone overwriting the other.
let syncing = false, again = false, syncAt = 0, syncErr = '', isPrivate = '', st;
const api = (path, o) => fetch('https://api.github.com/repos/' + link.repo + path, { cache: 'no-store', ...o, headers: { Authorization: 'Bearer ' + link.token, Accept: 'application/vnd.github+json' } });
const to64 = t => { let b = ''; new TextEncoder().encode(t).forEach(c => { b += String.fromCharCode(c); }); return btoa(b); };
const from64 = t => new TextDecoder().decode(Uint8Array.from(atob(t.replace(/\s/g, '')), c => c.charCodeAt(0)));
const why = s => (s === 401 ? 'GitHub refused the token. It may have expired.' : s === 403 ? 'The token can’t write there. It needs Contents: Read and write.' : s === 404 ? 'That repository wasn’t found. Check its name, and that the token was given access to it.' : 'GitHub answered with error ' + s + '.');
function syncSoon() { if (!link.token) return; clearTimeout(st); st = setTimeout(sync, 1500); }
async function sync() {
  if (!link.token) return false;
  if (syncing) { again = true; return false; }
  syncing = true; again = false; let changed = false;
  try {
    if (isPrivate !== link.repo) {
      const res = await api(''); if (!res.ok) throw new Error(why(res.status));
      if ((await res.json()).private !== true) throw new Error('That repository is public. Make it private first: nothing was sent.');
      isPrivate = link.repo;
    }
    for (let i = 0; ; i++) {
      let sha, there = {};
      const res = await api('/contents/data.json');
      if (res.ok) {
        const f = await res.json(); sha = f.sha; let c = f.content;
        if (!c) { const big = await api('/git/blobs/' + sha); if (!big.ok) throw new Error(why(big.status)); c = (await big.json()).content; }
        const j = JSON.parse(from64(c)); if (j.app !== 'nomadfinds-finance') throw new Error('That repository holds something else.');
        there = j.db;
      } else if (res.status !== 404) throw new Error(why(res.status));
      if (merge(there).n) { changed = true; store(KEY, db); }
      if (!Object.values(db).some(r => r.u > 0 && (!there[r.id] || r.u > there[r.id].u))) break;
      const put = await api('/contents/data.json', { method: 'PUT', body: JSON.stringify({ message: 'Update', sha, content: to64(JSON.stringify({ app: 'nomadfinds-finance', v: 1, db: { ...there, ...db } })) }) });
      if (put.ok) break;
      if ((put.status !== 409 && put.status !== 422) || i > 3) throw new Error(why(put.status));
    }
    syncErr = ''; syncAt = Date.now();
  } catch (e) { syncErr = e instanceof TypeError ? 'No connection. It will sync when you’re back online.' : e.message; }
  syncing = false;
  if (!$('#sheet').open && (changed || tab === 'more')) draw();
  if (again) syncSoon();
  return !syncErr;
}
function linkForm() {
  sheet('Use it together', text('me', 'Your name, shown on what you change', link.me || '') + text('repo', 'Private repository: your GitHub username, a slash, then its name', link.repo || '', 'placeholder="username/my-private-data" autocapitalize="off" autocorrect="off"') + text('token', 'Access token', '', `type="password" autocapitalize="off" placeholder="${link.token ? 'Saved. Leave empty to keep it' : 'github_pat_…'}"`) + '<p class="mute">The token stays on this phone and is sent only to GitHub. Never share it in a chat.</p>', {
    async save(v) {
      const repo = v.repo.replace(/^https:\/\/github\.com\//, '').replace(/(\.git)?\/*$/, '');
      need(v.me, 'Enter your name'); need(/^[\w.-]+\/[\w.-]+$/.test(repo), 'Write your GitHub username, a slash, then the repository’s name'); need(v.token || link.token, 'Paste the token');
      const before = link; link = { me: v.me, repo, token: v.token || link.token }; isPrivate = '';
      $('#err').textContent = 'Connecting…';
      while (syncing) await new Promise(f => setTimeout(f, 100));
      if (!await sync()) { link = before; const m = syncErr; syncErr = ''; throw new Error(m); }
      store(LKEY, link); close(); toast('Connected'); return true;
    }
  });
}

// ---------- taps ----------
const ACT = {
  tab: d => { tab = d.id; draw(); scrollTo(0, 0); }, close, prev: () => { month = addMonth(month, -1); draw(); }, next: () => { month = addMonth(month, 1); draw(); },
  scope: d => { scope = d.id; draw(); }, filter: d => { filter = d.id; draw(); },
  add: () => sheet('Add', '<div class="list">' + row('order', '', '<b>Item</b><small>Something bought or sold</small>', '›') + row('xfer', '', '<b>Transfer to Egypt</b><small>Money sent from Europe</small>', '›') + row('alloc', '', '<b>Assign money</b><small>Choose what a payment is spent on</small>', '›') + row('plan', '', '<b>Planned money</b><small>Where the rest will come from</small>', '›') + row('bill', '', '<b>Installment</b><small>Something you pay regularly in Egypt</small>', '›') + '</div>'),
  order: d => orderForm(d.id), show: d => showOrder(d.id), pay: d => payForm(d.id, d.order), xfer: d => xferForm(d.id), source: d => showSource(d.id),
  alloc: d => allocForm('', d.from, d.to, d.month), editalloc: d => allocForm(d.id), bill: d => billForm(d.id), billpay: d => billPay(d.id), method: d => methodForm(d.id), cat: d => catForm(d.id), rate: rateForm,
  eprev: () => { em = addMonth(egyptMonth(), -1); draw(); }, enext: () => { em = addMonth(egyptMonth(), 1); draw(); },
  custom: customize, block: d => setDash(shown().includes(d.id) ? shown().filter(k => k !== d.id) : [...shown(), d.id]), up: d => moveBlock(d.id, -1), down: d => moveBlock(d.id, 1), resetdash: () => setDash(START),
  plan: d => planForm(d.id, d.gap, d.month), arrived: d => xferForm('', d.id),
  link: linkForm, syncnow: async () => { toast('Syncing…'); toast(await sync() ? 'Up to date' : syncErr || 'Still syncing'); }, unlink: () => { if (confirm('Stop syncing this phone? Its records stay here.')) { link = {}; store(LKEY, link); syncErr = ''; draw(); } },
  save: async () => { try { await form.save(vals()); } catch (e) { $('#err').textContent = e.message; $('#err').scrollIntoView({ block: 'center' }); } },
  kill: d => { const r = get(d.id), more = r.t === 'order' ? ' Its payments, and what they were assigned to, go too.' : r.t === 'pay' || r.t === 'xfer' ? ' What it was assigned to goes too.' : ''; if (confirm('Delete this?' + more)) { kill(d.id); close(); toast('Deleted'); } },
  // Picking an item she has sold before brings its link along, unless one is already there.
  fill: d => { el(d.field).value = d.id; if (d.field === 'name' && !el('link').value) { const o = all('order').filter(x => x.name === d.id && x.link).sort((a, b) => b.u - a.u)[0]; if (o) el('link').value = o.link; } suggest(''); live(); },
  userate: () => { el('rate').value = r2(now()); live(); }, fillegp: () => { const e = num(el('eur').value); if (e > 0) { el('egp').value = Math.round(e * now()); live(); } },
  refresh: async () => { toast('Updating…'); await refresh(true); if (form) rateForm(); toast(failed ? 'Couldn’t reach the rate source' : 'Rate updated'); },
  export: () => give('nomadfinds-finance-' + today() + '.json', 'application/json', JSON.stringify({ app: 'nomadfinds-finance', v: 1, db })), import: () => $('#file').click(), csv
};
document.addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (b) ACT[b.dataset.act](b.dataset); });
document.addEventListener('change', e => {
  if (e.target.id === 'file' && e.target.files[0]) { importFile(e.target.files[0]); e.target.value = ''; return; }
  if (e.target.name === 'method' && el('fee')) el('fee').value = (get(e.target.value) || {}).fee || '';
  // An item sold now is worth today's rate, not the one from the day it was bought.
  if (e.target.name === 'sold' && e.target.checked && now()) { el('rate').value = r2(now()); toast('Using today’s exchange rate'); }
  if (form && form.changed) form.changed(e.target.name);
  live();
});
document.addEventListener('input', e => { live(); if (['name', 'buyer'].includes(e.target.name)) suggest(e.target.name); });
document.addEventListener('focusin', e => { if (e.target.matches('#sheet input, #sheet select')) suggest(e.target.name); });
$('#sheet').addEventListener('cancel', e => { e.preventDefault(); close(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) { refresh(); sync(); } });
setInterval(() => { if (!document.hidden) sync(); }, 6e4);
window.addEventListener('online', () => { refresh(); sync(); });

draw(); refresh(); sync();
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
