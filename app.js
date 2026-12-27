'use strict';
/* Every record lives in db[id] = {id, t: type, u: last change, ...}. Deleted ones stay as {del:1},
   so merging a backup from another phone can't bring them back. Nothing leaves the phone. */

// ---------- storage ----------
const KEY = 'nomadfinds-finance', RKEY = 'nomadfinds-finance-rate';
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
let db = load(KEY, {});
for (const d of DEFAULTS) if (!db[d.id]) db[d.id] = { ...d, u: 0 };
const all = t => Object.values(db).filter(r => r.t === t && !r.del);
const get = id => (db[id] && !db[id].del ? db[id] : null);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
function put(r) { r.id = r.id || uid(); r.u = Date.now(); db[r.id] = r; save(); return r; }
function kill(id) {
  const r = db[id]; if (!r) return;
  db[id] = { id, t: r.t, del: 1, u: Date.now() };
  if (r.t === 'order') all('pay').filter(p => p.order === id).forEach(p => kill(p.id));
  if (r.t === 'pay' || r.t === 'xfer') all('alloc').filter(a => a.from === id).forEach(a => kill(a.id));
  save();
}
function save() { if (!store(KEY, db)) toast('Not saved: this browser is blocking storage'); }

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
  ...all('xfer').map(x => ({ id: x.id, kind: 'xfer', date: x.date, egp: x.egp, name: 'Transfer ' + fmt(x.eur, 'EUR') }))
].sort((a, b) => (a.date < b.date ? 1 : -1));
const used = (id, not) => sum(all('alloc').filter(a => a.from === id && a.id !== not), a => a.egp);
const kindOf = a => ((get(a.from) || {}).t === 'xfer' ? 'xfer' : 'sale');
const billOn = (b, m) => {
  if (m < b.start || (b.end && m > b.end)) return false;
  const gap = (+m.slice(0, 4) - +b.start.slice(0, 4)) * 12 + +m.slice(5) - +b.start.slice(5);
  return gap % (b.every || 1) === 0;
};
const billEgp = b => conv(b.amount, b.cur, now()).egp;
const toBill = (b, m) => all('alloc').filter(a => a.to === b.id && a.month === m);
const cards = () => all('method').filter(m => m.kind === 'eg').map(m => {
  const spent = sum(all('order').filter(o => o.method === m.id), o => { const c = calc(o); return c.buy.egp + c.fee.egp; });
  const back = sum(all('alloc').filter(a => a.to === m.id), a => a.egp);
  return { m, spent, back, left: spent - back };
});
const destName = id => { const r = db[id]; return !r || r.del ? 'Removed item' : r.t === 'method' ? 'Repay ' + r.name : r.name; };

// ---------- screens ----------
let tab = 'home', month = thisMonth(), scope = 'month', filter = 'all';
const TABS = [['home', 'Profit'], ['sales', 'Items'], ['egypt', 'Egypt'], ['more', 'Settings']];
const row = (act, id, l, r) => `<button class="row" data-act="${act}" data-id="${esc(id)}"><span>${l}</span><span>${r}</span></button>`;
const line = (l, r, c) => `<div class="line"><span>${l}</span><span class="${c || ''}">${r}</span></div>`;
const monthPick = () => `<div class="month"><button data-act="prev" aria-label="Previous month">‹</button><b>${mName(month)}</b><button data-act="next" aria-label="Next month">›</button></div>`;

function home() {
  const orders = all('order'), sold = orders.filter(o => o.status === 'sold' && (scope === 'all' || o.sellDate.slice(0, 7) === month));
  if (!orders.length) return `<div class="top"><h1>Profit</h1></div><div class="card empty"><h2>Add the first item</h2><p>Enter what it cost, how it was paid for and what it sold for. Profit appears here in EUR and EGP.</p><button class="btn" data-act="order">Add an item</button></div>`;
  const cs = sold.map(calc), T = k => plus(...cs.map(c => c[k]));
  const p = T('profit'), sell = T('sell'), tax = T('tax');
  const pend = plus(...sold.filter(o => o.tax && !o.taxIn).map(o => calc(o).tax));
  const stock = orders.filter(o => o.status === 'stock'), debt = orders.filter(o => o.status === 'sold' && owed(o));
  const debtV = plus(...debt.map(o => conv(owed(o), o.sellCur, o.rate)));
  const by = all('method').map(m => ({ m, l: sold.filter(o => o.method === m.id) })).filter(x => x.l.length);
  return `<div class="top"><h1>Profit</h1>${scope === 'month' ? monthPick() : ''}</div>
  <div class="chips"><button data-act="scope" data-id="month" aria-pressed="${scope === 'month'}">By month</button><button data-act="scope" data-id="all" aria-pressed="${scope === 'all'}">All time</button></div>
  <div class="card"><div class="mute">Total profit, ${sold.length} item${sold.length === 1 ? '' : 's'} sold</div>
  <div class="hero ${tone(p.egp)}">${fmt(p.egp, 'EGP')}</div><div class="num ${tone(p.eur)}">${fmt(p.eur, 'EUR')}</div></div>
  <h2>How it adds up</h2><div class="card">
  ${line('Sold for', both(sell))}${line('Bought for', both(times(T('buy'), -1)))}${line('Card fees', both(times(T('fee'), -1)))}${line('Other costs', both(times(T('extra'), -1)))}
  ${line('<b>Profit on sales</b>', both(T('base')))}${line('Tax free' + (pend.eur ? `<small>${fmt(pend.eur, 'EUR')} not refunded yet</small>` : ''), both(tax))}</div>
  ${by.length ? `<h2>Profit by payment method</h2><div class="card">${by.map(x => line(esc(x.m.name) + `<small>${x.l.length} item${x.l.length === 1 ? '' : 's'}</small>`, both(plus(...x.l.map(o => calc(o).profit))))).join('')}</div>` : ''}
  <h2>Right now</h2><div class="card">${line('Buyers still owe' + `<small>${debt.length} item${debt.length === 1 ? '' : 's'}</small>`, both(debtV))}${line('Not sold yet' + `<small>${stock.length} item${stock.length === 1 ? '' : 's'}, at cost</small>`, both(plus(...stock.map(o => calc(o).cost))))}</div>`;
}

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

function egypt() {
  const src = sources(), bills = all('bill').filter(b => billOn(b, month)).sort((a, b) => a.day - b.day);
  const need = sum(bills, billEgp), al = all('alloc').filter(a => a.month === month);
  const onBills = al.filter(a => bills.some(b => b.id === a.to));
  const from = k => sum(onBills.filter(a => kindOf(a) === k), a => a.egp);
  const s = from('sale'), x = from('xfer');
  const left = sum(bills, b => Math.max(0, billEgp(b) - sum(toBill(b, month), a => a.egp)));
  const free = sum(src, z => z.egp - used(z.id)), send = Math.max(0, left - Math.max(0, free));
  const inn = src.filter(z => z.date.slice(0, 7) === month);
  const euPaid = p => { const o = get((get(p.id) || {}).order), m = o && db[o.method]; return !m || m.kind !== 'eg'; };
  const viaEu = sum(inn.filter(z => z.kind === 'sale' && euPaid(z)), z => z.egp), viaEg = sum(inn.filter(z => z.kind === 'sale' && !euPaid(z)), z => z.egp), viaX = sum(inn.filter(z => z.kind === 'xfer'), z => z.egp);
  const dest = {}; al.forEach(a => { const d = dest[a.to] = dest[a.to] || { sale: 0, xfer: 0 }; d[kindOf(a)] += a.egp; });
  const w = n => (need ? Math.min(100, n / need * 100) : 0);
  const cs = cards().filter(c => c.spent || c.back);
  return `<div class="top"><h1>Egypt</h1>${monthPick()}</div>
  <div class="card"><div class="mute">Still to send from Europe for ${mName(month)}</div><div class="hero">${fmt(send, 'EGP')}</div><div class="num mute">${now() ? 'about ' + fmt(send / now(), 'EUR') : ''}</div>
  <div class="bar"><i class="s" style="width:${w(s)}%"></i><i class="x" style="width:${w(x)}%"></i></div>
  <div class="key"><span><i class="s"></i>From sales ${fmt(s, 'EGP')}</span><span><i class="x"></i>From transfers ${fmt(x, 'EGP')}</span></div>
  <div style="margin-top:12px">${line('Installments this month', fmt(need, 'EGP'))}${line('Not covered yet', fmt(left, 'EGP'))}${line('Money in Egypt with no job yet', fmt(free, 'EGP'), free < -1 ? 'bad' : '')}</div>
  <div class="btns"><button class="btn" data-act="alloc">Assign money</button><button class="btn alt" data-act="xfer">Add transfer</button></div></div>
  <h2>Installments</h2>
  ${bills.length ? `<div class="list">${bills.map(b => { const n = billEgp(b), g = sum(toBill(b, month), a => a.egp), d = n - g; return row('billpay', b.id, `<b>${esc(b.name)}</b><small>Due day ${b.day}</small>`, `${fmt(b.amount, b.cur)}<small class="${d > 1 ? 'warn' : 'good'}">${d > 1 ? fmt(d, 'EGP') + ' left' : 'Covered'}</small>`); }).join('')}</div>` : '<div class="card"><span class="mute">None due this month.</span></div>'}
  <div class="btns" style="margin-top:12px"><button class="btn alt" data-act="bill">Add installment</button></div>
  <h2>How money reached Egypt</h2><div class="card">
  ${line('Sales of items bought with European money<small>Works like a transfer, without sending cash</small>', fmt(viaEu, 'EGP'))}${line('Sales of items bought on Egyptian cards', fmt(viaEg, 'EGP'))}${line('Transfers', fmt(viaX, 'EGP'))}${line('<b>Total in</b>', '<b>' + fmt(viaEu + viaEg + viaX, 'EGP') + '</b>')}</div>
  <h2>Where it was spent</h2>
  ${al.length ? `<div class="card">${Object.keys(dest).sort((a, b) => dest[b].sale + dest[b].xfer - dest[a].sale - dest[a].xfer).map(k => line(esc(destName(k)) + `<small>${[dest[k].sale && 'sales ' + fmt(dest[k].sale, 'EGP'), dest[k].xfer && 'transfers ' + fmt(dest[k].xfer, 'EGP')].filter(Boolean).join(' · ')}</small>`, fmt(dest[k].sale + dest[k].xfer, 'EGP'))).join('')}</div>` : '<div class="card"><span class="mute">Nothing assigned for this month.</span></div>'}
  ${cs.length ? `<h2>Egyptian cards</h2><div class="card">${cs.map(c => line(esc(c.m.name) + `<small>spent ${fmt(c.spent, 'EGP')} · repaid ${fmt(c.back, 'EGP')}</small>`, c.left > 1 ? fmt(c.left, 'EGP') + ' owed' : 'Repaid', c.left > 1 ? 'warn' : 'good')).join('')}</div>` : ''}
  <h2>Every payment into Egypt</h2>
  ${src.length ? `<div class="list">${src.map(z => { const f = z.egp - used(z.id); return row('source', z.id, `<b>${esc(z.name)}</b><small>${dName(z.date)} · ${z.kind === 'sale' ? 'buyer paid' : 'transfer'}</small>`, `${fmt(z.egp, 'EGP')}<small class="${f > 1 ? 'warn' : ''}">${f > 1 ? fmt(f, 'EGP') + ' free' : f < -1 ? 'over-assigned' : 'all assigned'}</small>`); }).join('')}</div>` : '<div class="card"><span class="mute">Buyer payments made in Egypt and your transfers show up here.</span></div>'}`;
}

function more() {
  return `<div class="top"><h1>Settings</h1></div>
  <h2>Payment methods</h2><div class="list">${all('method').map(m => row('method', m.id, `<b>${esc(m.name)}</b><small>${m.kind === 'eg' ? 'Egyptian card, repaid in EGP' : 'European money'}</small>`, `${m.fee || 0}%<small>fee</small>`)).join('')}</div>
  <div class="btns" style="margin-top:12px"><button class="btn alt" data-act="method">Add method</button></div>
  <h2>All installments</h2>${all('bill').length ? `<div class="list">${all('bill').map(b => row('bill', b.id, `<b>${esc(b.name)}</b><small>From ${mName(b.start)}${b.end ? ' to ' + mName(b.end) : ''}</small>`, fmt(b.amount, b.cur))).join('')}</div>` : '<div class="card"><span class="mute">None yet.</span></div>'}
  <div class="btns" style="margin-top:12px"><button class="btn alt" data-act="bill">Add installment</button></div>
  <h2>Spending categories</h2><div class="list">${all('cat').map(c => row('cat', c.id, `<b>${esc(c.name)}</b>`, '')).join('')}</div>
  <div class="btns" style="margin-top:12px"><button class="btn alt" data-act="cat">Add category</button></div>
  <h2>Backup and sharing</h2><div class="card"><p class="mute">Everything is kept on this phone only. Save a backup often: deleting the app deletes its data. Opening a backup from another phone adds its changes to yours; for the same record, the newest change wins.</p>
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
    tax: amount(v.tax, 'Tax free'), taxCur: v.taxCur, taxIn: v.taxIn, status: v.sold ? 'sold' : 'stock', sell: amount(v.sell, 'Selling price'), sellCur: v.sellCur, sellDate: v.sold ? v.sellDate : '', rate: num(v.rate, true) });
  sheet(old ? 'Edit item' : 'New item',
    text('name', 'Item name', o.name, 'placeholder="Gucci Marmont bag" autocorrect="off"') + '<div class="sug" id="sug-name"></div>' +
    text('buyer', 'Buyer name', o.buyer || '', 'autocorrect="off" autocapitalize="words"') + '<div class="sug" id="sug-buyer"></div>' +
    text('link', 'Product link (optional)', o.link || '', 'type="url" inputmode="url" autocapitalize="off" placeholder="https://"') +
    '<h2>Bought</h2>' + money('buy', 'Buying price', o.buy, o.buyCur) +
    pick('method', 'Paid with', ms.map(m => [m.id, m.name]), o.method) + '<div class="two">' + number('fee', 'Card fee %', o.fee) + date('buyDate', 'Date bought', o.buyDate) + '</div>' +
    money('extra', 'Other costs (shipping, customs)', o.extra, o.extraCur) +
    '<h2>Tax free</h2>' + money('tax', 'Tax free refund', o.tax, o.taxCur) + check('taxIn', 'Refund received', o.taxIn) +
    '<h2>Sold</h2>' + money('sell', 'Selling price', o.sell, o.sellCur) + check('sold', 'This item is sold', o.status === 'sold') + date('sellDate', 'Date sold', o.sellDate || today()) +
    (old && old.status === 'sold' ? '' : check('paidNow', 'Buyer already paid in full, in Egypt', false)) +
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
        if (paid && owed(r)) put({ t: 'pay', order: r.id, amount: owed(r), cur: r.sellCur, date: r.sellDate, where: 'eg', rate: r.rate });
        showOrder(r.id); toast('Saved'); return true;
      }
    });
}

function showOrder(id) {
  const o = get(id); if (!o) return close();
  const c = calc(o), ps = pays(id), left = owed(o);
  sheet(esc(o.name), `<div class="card">${line('Bought for', both(c.buy))}${c.fee.egp ? line(`Card fee ${o.fee}%`, both(c.fee)) : ''}${c.extra.egp ? line('Other costs', both(c.extra)) : ''}${c.sell.egp ? line(o.status === 'sold' ? 'Sold for' : 'Asking price', both(c.sell)) + line(o.status === 'sold' ? 'Profit on sale' : 'Expected profit', both(c.base), tone(c.base.egp)) : ''}${o.tax ? line('Tax free' + `<small>${o.taxIn ? 'Received' : 'Not refunded yet'}</small>`, both(c.tax)) : ''}${c.sell.egp ? line('<b>Total profit</b>', `<b>${both(c.profit)}</b>`, tone(c.profit.egp)) : ''}</div>
  <div class="card">${line('Paid with', esc((db[o.method] || {}).name || 'Removed method'))}${line('Bought', dName(o.buyDate))}${o.status === 'sold' ? line('Sold', dName(o.sellDate)) : ''}${o.buyer ? line('Buyer', esc(o.buyer)) : ''}${safeLink(o.link) ? line('Product', `<a href="${esc(safeLink(o.link))}" target="_blank" rel="noopener noreferrer">Open link</a>`) : ''}${line('Exchange rate', '€1 = ' + o.rate.toFixed(2) + ' EGP')}</div>
  <div class="btns"><button class="btn alt" data-act="order" data-id="${esc(id)}">${o.status === 'sold' ? 'Edit' : 'Edit or mark sold'}</button></div>
  <h2>Buyer payments</h2>${ps.length ? `<div class="list">${ps.map(p => row('source', p.id, `<b>${fmt(p.amount, p.cur)}</b><small>${dName(p.date)} · ${p.where === 'eg' ? 'in Egypt' : 'in Europe'}</small>`, p.where === 'eg' ? 'Where it went ›' : 'Edit ›')).join('')}</div>` : '<div class="card"><span class="mute">No payments yet.</span></div>'}
  ${left ? `<p class="warn" style="margin-top:10px">${fmt(left, o.sellCur)} still to collect</p>` : ''}<div class="btns" style="margin-top:12px"><button class="btn" data-act="pay" data-order="${esc(id)}">Add payment</button></div>`);
}

function payForm(id, order) {
  const old = get(id), o = get(old ? old.order : order);
  const p = old || { amount: owed(o), cur: o.sellCur, date: today(), where: 'eg', rate: r2(now()) || o.rate };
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

function xferForm(id) {
  const old = get(id), x = old || { date: today(), how: 'Bank transfer' };
  sheet(old ? 'Edit transfer' : 'Transfer to Egypt', number('eur', 'Sent from Europe (EUR)', x.eur) + number('fee', 'Transfer fee (EUR)', x.fee) + number('egp', 'Arrived in Egypt (EGP)', x.egp) +
    (now() ? '<button class="btn alt" type="button" data-act="fillegp" style="margin-bottom:14px">Fill in at today’s rate</button>' : '') +
    pick('how', 'How', ['Bank transfer', 'Revolut', 'Cash carried', 'Transfer service', 'Other'].map(z => [z, z]), x.how) + date('date', 'Date', x.date) + text('note', 'Note (optional)', x.note || ''), {
    del: old && old.id,
    live(v) { const e = num(v.eur), g = num(v.egp), f = num(v.fee) || 0; return e > 0 && g > 0 ? `<div class="calc">${line('Rate you got', '€1 = ' + (g / e).toFixed(2) + ' EGP')}${line('After the fee', '€1 = ' + (g / (e + f)).toFixed(2) + ' EGP')}</div>` : ''; },
    save(v) {
      const n = { ...x, t: 'xfer', eur: amount(v.eur, 'Amount sent'), fee: amount(v.fee, 'Fee'), egp: amount(v.egp, 'Amount arrived'), how: v.how, date: v.date, note: v.note };
      need(n.eur > 0, 'Enter the amount sent'); need(n.egp > 0, 'Enter the amount that arrived'); need(n.date, 'Choose the date');
      if (old) need(n.egp >= used(old.id) - 1, fmt(used(old.id), 'EGP') + ' of this transfer is already assigned. Remove that first.');
      showSource(put(n).id); toast('Saved'); return true;
    }
  });
}

// One payment or transfer into Egypt, and everything it paid for.
function showSource(id) {
  const r = get(id); if (!r) return close();
  if (r.t === 'pay' && r.where !== 'eg') return payForm(id);
  const z = sources().find(q => q.id === id), as = all('alloc').filter(a => a.from === id), f = z.egp - used(id);
  let split = '';
  if (r.t === 'pay' && get(r.order)) {
    const o = get(r.order), c = calc(o);
    if (c.sell.egp) { const k = z.egp / c.sell.egp; split = line('Covers what the item cost', fmt(c.cost.egp * k, 'EGP')) + line('Profit in this payment<small>without tax free</small>', fmt(c.base.egp * k, 'EGP'), tone(c.base.egp)); }
  }
  sheet(esc(z.name), `<div class="card"><div class="mute">${z.kind === 'sale' ? 'Buyer paid' : esc(r.how)} · ${dName(z.date)}</div><div class="hero">${fmt(z.egp, 'EGP')}</div>${r.note ? `<p>${esc(r.note)}</p>` : ''}<div style="margin-top:10px">${split}${line('Assigned', fmt(used(id), 'EGP'))}${line('<b>No job yet</b>', `<b>${fmt(f, 'EGP')}</b>`, f > 1 ? 'warn' : '')}</div></div>
  <h2>Where it went</h2>${as.length ? `<div class="list">${as.map(a => row('editalloc', a.id, `<b>${esc(destName(a.to))}</b><small>For ${mName(a.month)}${a.note ? ' · ' + esc(a.note) : ''}</small>`, fmt(a.egp, 'EGP'))).join('')}</div>` : '<div class="card"><span class="mute">Not assigned yet.</span></div>'}
  <div class="btns">${f > 1 ? `<button class="btn" data-act="alloc" data-from="${esc(id)}">Assign money</button>` : ''}<button class="btn alt" data-act="${r.t === 'pay' ? 'pay' : 'xfer'}" data-id="${esc(id)}">Edit ${r.t === 'pay' ? 'payment' : 'transfer'}</button></div>`);
}

function allocForm(id, from, to) {
  const old = get(id), src = sources().map(z => ({ ...z, free: z.egp - used(z.id, id) })).filter(z => z.free > 1 || (old && z.id === old.from));
  if (!src.length) return sheet('Assign money', '<div class="card empty"><h2>No money to assign</h2><p>Add a buyer payment made in Egypt, or a transfer, and you can choose where it goes.</p><button class="btn" data-act="xfer">Add transfer</button></div>');
  const m = old ? old.month : month;
  const dests = [...all('bill').filter(b => billOn(b, m) || b.id === (old && old.to) || b.id === to).map(b => [b.id, b.name]), ...all('method').filter(x => x.kind === 'eg').map(x => [x.id, 'Repay ' + x.name]), ...all('cat').map(c => [c.id, c.name])];
  if (old && !dests.some(d => d[0] === old.to)) dests.push([old.to, destName(old.to)]);
  const a = old || { from: from || src[0].id, to: to || (dests[0] || [])[0], month: m };
  // What an installment still needs, up to what the chosen payment has left.
  const suggest = (f, t, mm) => { const b = get(t), z = src.find(q => q.id === f) || src[0]; return b && b.t === 'bill' ? r2(Math.min(z.free, Math.max(0, billEgp(b) - sum(toBill(b, mm), q => q.egp)))) : 0; };
  const start = old ? old.egp : suggest(a.from, a.to, m);
  sheet(old ? 'Edit' : 'Assign money', pick('from', 'Take from', src.map(z => [z.id, `${z.name} · ${fmt(z.free, 'EGP')} free`]), a.from) + pick('to', 'Spend on', dests, a.to) + number('egp', 'Amount (EGP)', r2(start)) + text('month', 'For month', a.month, 'type="month"') + text('note', 'Note (optional)', a.note || ''), {
    del: old && old.id,
    changed(n) { if (!old && ['from', 'to', 'month'].includes(n)) { const v = vals(); el('egp').value = val(suggest(v.from, v.to, v.month)); } },
    live(v) {
      const z = src.find(q => q.id === v.from), n = num(v.egp) || 0, t = get(v.to); let h = line('Left in this payment', fmt(z.free - n, 'EGP'), z.free - n < -1 ? 'bad' : '');
      if (t && t.t === 'bill' && v.month) h += line('Left on ' + esc(t.name), fmt(Math.max(0, billEgp(t) - sum(toBill(t, v.month).filter(q => q.id !== id), q => q.egp) - n), 'EGP'));
      if (t && t.t === 'method') h += line('Owed on this card', fmt(cards().find(c => c.m.id === t.id).left + (old && old.to === t.id ? old.egp : 0) - n, 'EGP'));
      return `<div class="calc">${h}</div>`;
    },
    save(v) {
      const z = src.find(q => q.id === v.from), n = amount(v.egp, 'Amount'), t = get(v.to);
      need(n > 0, 'Enter the amount'); need(n <= z.free + 1, 'Only ' + fmt(z.free, 'EGP') + ' is free in this payment'); need(/^\d{4}-\d{2}$/.test(v.month), 'Choose the month, like 2026-12');
      need(!t || t.t !== 'bill' || billOn(t, v.month), 'That installment isn’t due in ' + v.month);
      put({ ...(old || {}), t: 'alloc', from: v.from, to: v.to, egp: n, month: v.month, note: v.note });
      from || old ? showSource(v.from) : close(); toast('Assigned'); return true;
    }
  });
}

function billForm(id) {
  const old = get(id), b = old || { cur: 'EGP', day: 1, start: month, every: 1 };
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
function billPay(id) {
  const b = get(id), as = toBill(b, month), d = billEgp(b) - sum(as, a => a.egp);
  sheet(esc(b.name), `<div class="card">${line('Due', `${b.day} ${mName(month)}`)}${line('Amount', fmt(b.amount, b.cur))}${line('<b>Still to cover</b>', `<b>${fmt(Math.max(0, d), 'EGP')}</b>`, d > 1 ? 'warn' : 'good')}</div>
  <h2>Paid from</h2>${as.length ? `<div class="list">${as.map(a => row('editalloc', a.id, `<b>${esc((sources().find(z => z.id === a.from) || {}).name || 'Removed')}</b><small>${kindOf(a) === 'sale' ? 'Sale' : 'Transfer'}</small>`, fmt(a.egp, 'EGP'))).join('')}</div>` : '<div class="card"><span class="mute">Nothing yet.</span></div>'}
  <div class="btns">${d > 1 ? `<button class="btn" data-act="alloc" data-to="${esc(id)}">Assign money</button>` : ''}<button class="btn alt" data-act="bill" data-id="${esc(id)}">Edit installment</button></div>`);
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
  sheet(old ? 'Edit category' : 'New category', text('name', 'Name', old ? old.name : ''), { del: old && !all('alloc').some(a => a.to === id) && id, save(v) { need(v.name, 'Give it a name'); put({ ...(old || {}), t: 'cat', name: v.name }); close(); return true; } });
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
const TYPES = ['order', 'pay', 'xfer', 'alloc', 'bill', 'method', 'cat'];
const DATE = /^\d{4}-\d{2}-\d{2}$/, MON = /^\d{4}-\d{2}$/, CUR = c => c === 'EUR' || c === 'EGP', N = n => typeof n === 'number' && isFinite(n) && n >= 0;
const VALID = {
  order: r => N(r.buy) && N(r.sell) && N(r.rate) && r.rate > 0 && CUR(r.buyCur) && CUR(r.sellCur) && DATE.test(r.buyDate) && (r.status === 'stock' || (r.status === 'sold' && DATE.test(r.sellDate))),
  pay: r => N(r.amount) && CUR(r.cur) && N(r.rate) && r.rate > 0 && DATE.test(r.date), xfer: r => N(r.eur) && N(r.egp) && DATE.test(r.date),
  alloc: r => N(r.egp) && MON.test(r.month), bill: r => N(r.amount) && CUR(r.cur) && N(r.day) && N(r.every) && MON.test(r.start), method: r => N(r.fee), cat: () => true };
async function importFile(f) {
  try {
    const j = JSON.parse(await f.text()); need(j.app === 'nomadfinds-finance' && j.db, 'x');
    let n = 0, bad = 0;
    for (const [id, r] of Object.entries(j.db)) {
      if (!r || r.id !== id || !TYPES.includes(r.t) || !(r.u >= 0) || !(r.del || VALID[r.t](r))) { bad++; continue; }
      if (!db[id] || r.u > db[id].u) { db[id] = r; n++; }
    }
    save(); draw(); toast(`${n} record${n === 1 ? '' : 's'} updated${bad ? `, ${bad} unreadable skipped` : ''}`);
  } catch (e) { toast('That isn’t a NomadFinds-Finance backup'); }
}
function csv() {
  const q = v => '"' + String(v == null ? '' : v).replace(/^[=+@]/, "'$&").replace(/"/g, '""') + '"';
  const rows = [['Item', 'Buyer', 'Link', 'Bought', 'Sold', 'Paid with', 'EGP per EUR', 'Buying price', 'Currency', 'Selling price', 'Currency', 'Cost EUR', 'Cost EGP', 'Tax free EUR', 'Tax free received', 'Profit EUR', 'Profit EGP', 'Still owed', 'Currency']];
  for (const o of all('order')) { const c = calc(o), s = o.status === 'sold'; rows.push([o.name, o.buyer, o.link, o.buyDate, o.sellDate, (db[o.method] || {}).name, o.rate, o.buy, o.buyCur, o.sell || '', o.sellCur, r2(c.cost.eur), r2(c.cost.egp), r2(c.tax.eur), o.tax ? (o.taxIn ? 'yes' : 'no') : '', s ? r2(c.profit.eur) : '', s ? r2(c.profit.egp) : '', s ? owed(o) : '', o.sellCur]); }
  give('nomadfinds-finance-' + today() + '.csv', 'text/csv', '\ufeff' + rows.map(r => r.map(q).join(',')).join('\r\n'));
}

// ---------- taps ----------
const ACT = {
  tab: d => { tab = d.id; draw(); scrollTo(0, 0); }, close, prev: () => { month = addMonth(month, -1); draw(); }, next: () => { month = addMonth(month, 1); draw(); },
  scope: d => { scope = d.id; draw(); }, filter: d => { filter = d.id; draw(); },
  add: () => sheet('Add', '<div class="list">' + row('order', '', '<b>Item</b><small>Something bought or sold</small>', '›') + row('xfer', '', '<b>Transfer to Egypt</b><small>Money sent from Europe</small>', '›') + row('alloc', '', '<b>Assign money</b><small>Choose what a payment is spent on</small>', '›') + row('bill', '', '<b>Installment</b><small>Something you pay regularly in Egypt</small>', '›') + '</div>'),
  order: d => orderForm(d.id), show: d => showOrder(d.id), pay: d => payForm(d.id, d.order), xfer: d => xferForm(d.id), source: d => showSource(d.id),
  alloc: d => allocForm('', d.from, d.to), editalloc: d => allocForm(d.id), bill: d => billForm(d.id), billpay: d => billPay(d.id), method: d => methodForm(d.id), cat: d => catForm(d.id), rate: rateForm,
  save: () => { try { form.save(vals()); } catch (e) { $('#err').textContent = e.message; $('#err').scrollIntoView({ block: 'center' }); } },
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
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
window.addEventListener('online', () => refresh());

draw(); refresh();
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
