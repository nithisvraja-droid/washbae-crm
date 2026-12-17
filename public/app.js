// Washbae CRM front end: a hash-routed app with no build step.
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const view = $('#view');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const rupees = (p) => '₹' + ((p || 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const IST = { timeZone: 'Asia/Kolkata' };
const fmtDate = (d) => new Date(d).toLocaleDateString('en-IN', { ...IST, weekday: 'short', day: 'numeric', month: 'short' });
const fmtTime = (d) => new Date(d).toLocaleString('en-IN', { ...IST, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const ymd = (d = new Date()) => new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 10);
const todayStart = () => {
  const ist = new Date(Date.now() + 330 * 60000);
  return Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - 330 * 60000;
};
const pieces = (o) => (o.items || []).reduce((n, i) => n + (i.qty || 0), 0);
const amountInput = (p) => (p / 100).toFixed(2).replace(/\.00$/, '');
const STATUS = { received: 'In process', ready: 'Ready', delivered: 'Delivered', cancelled: 'Cancelled' };
const STAGES = [['washing', 'Washing'], ['drycleaning', 'Dry clean'], ['ironing', 'Ironing'], ['packing', 'Packing'], ['shelf', 'Shelf']];
const STAGE_NAME = { received: 'Received', washing: 'Washing', drycleaning: 'Dry clean', ironing: 'Ironing', packing: 'Packing', shelf: 'On shelf' };
const MODES = ['cash', 'upi', 'card'];
const blankDraft = () => ({ name: '', phone: '', adv: '', mode: 'cash', discount: '', address: '', notes: '', verified: false });

const state = {
  user: null, shop: {}, prices: null, group: null, cart: new Map(), draft: blankDraft(), fromJob: null,
  list: { view: 'active', q: '' }, banner: null, busy: false,
};
const isOwner = () => state.user?.role === 'owner';

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method, credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/api/login') {
    state.user = null;
    location.hash = '#/login';
    throw new Error('Please log in again');
  }
  if (!res.ok) throw new Error(data.error || 'Something went wrong');
  return data;
}

let toastTimer;
function toast(msg, err = false) {
  document.querySelector('.toast')?.remove();
  const t = Object.assign(document.createElement('div'), { className: `toast${err ? ' err' : ''}`, textContent: msg });
  document.body.append(t);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), 2800);
}
async function act(fn) {
  if (state.busy) return;
  state.busy = true;
  try { await fn(); } catch (e) { toast(e.message, true); } finally { state.busy = false; }
}
const seg = (id, options, on) => `<div class="seg" id="${id}">${options.map(([v, t]) => `<button type="button" data-v="${v}" class="${v === on ? 'on' : ''}">${t}</button>`).join('')}</div>`;
function bindSeg(id, onPick) {
  const el = $(`#${id}`);
  if (!el) return;
  el.onclick = (e) => {
    const v = e.target.closest('button')?.dataset.v;
    if (!v) return;
    $$('button', el).forEach((b) => b.classList.toggle('on', b.dataset.v === v));
    onPick(v);
  };
}
const waBtn = (href, label) => `<a class="btn wa block" href="${esc(href)}" target="_blank" rel="noopener">${label}</a>`;

// Same maths as the server, to show the total before saving.
function totals(gross, discount) {
  const rate = state.shop.gstRate || 0;
  const net = Math.max(0, gross - discount);
  if (!rate) return { total: net, gst: 0 };
  if (state.shop.gstInclusive !== false) return { total: net, gst: net - Math.round((net * 100) / (100 + rate)) };
  const gst = Math.round((net * rate) / 100);
  return { total: net + gst, gst };
}

const SVG = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  dashboard: SVG('<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>'),
  new: SVG('<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M12 8v6M9 11h6"/>'),
  orders: SVG('<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>'),
  tasks: SVG('<path d="M3 6h11v10H3z"/><path d="M14 9h4l3 3v4h-7"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="18" r="2"/>'),
  facility: SVG('<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>'),
  customers: SVG('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.6 3.4-5.5 6.5-5.5s5.7 1.9 6.5 5.5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18.5 14.8c1.6.8 2.6 2.4 3 5.2"/>'),
  analytics: SVG('<path d="M4 20V11M10 20V4M16 20v-7M2 20h20"/>'),
  dues: SVG('<path d="M3 7h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M3 7l12-4v4"/><circle cx="16.5" cy="13.5" r="1.2"/>'),
  reports: SVG('<path d="M6 3h8l5 5v13H6z"/><path d="M14 3v5h5M9 13h7M9 17h7"/>'),
  prices: SVG('<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.5"/>'),
  staff: SVG('<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="11" r="2.2"/><path d="M5.8 16c.6-1.6 1.8-2.4 3.2-2.4s2.6.8 3.2 2.4M14 10h4M14 14h3"/>'),
  settings: SVG('<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>'),
  setup: SVG('<path d="M9 2v5M15 2v5M6 7h12v4a6 6 0 0 1-12 0z"/><path d="M12 17v5"/>'),
  more: SVG('<circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/>'),
};

// ---------- shell ----------
function shell() {
  const on = !!state.user;
  $('#top').classList.toggle('hidden', !on);
  $('#nav').classList.toggle('hidden', !on);
  document.body.classList.toggle('shell', on);
  if (!on) return;
  $('#role').textContent = state.user.name;
  $('#role').dataset.initials = state.user.name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
  const here = location.hash.split('/')[1] || 'new';
  const alias = { order: 'orders', customer: 'customers' };
  const cur = alias[here] || here;
  // [key, label, where]: 'both' = phone tab bar + sidebar, 'x' = sidebar only, 'm' = phone only; strings starting with '#' are sidebar section titles
  const menu = isOwner()
    ? ['#Operations', ['dashboard', 'Today', 'both'], ['new', 'New bill', 'both'], ['orders', 'Orders', 'both'], ['tasks', 'Tasks', 'both'], ['facility', 'Facility', 'x'],
      '#Customers & money', ['customers', 'Customers', 'x'], ['dues', 'Dues', 'x'], '#Insights', ['analytics', 'Analytics', 'x'], ['reports', 'Reports', 'x'],
      '#Admin', ['prices', 'Prices', 'x'], ['staff', 'Staff', 'x'], ['settings', 'Settings', 'x'], ['setup', 'Connect apps', 'x'], ['more', 'More', 'm']]
    : ['#Operations', ['new', 'New bill', 'both'], ['orders', 'Orders', 'both'], ['tasks', 'Tasks', 'both'], ['facility', 'Facility', 'both'], ['dues', 'Dues', 'x'], ['more', 'More', 'm']];
  const phoneKeys = menu.filter((m) => Array.isArray(m) && m[2] !== 'x').map((m) => m[0]);
  const phoneCur = phoneKeys.includes(cur) ? cur : 'more';
  $('#nav').innerHTML = menu.map((m) => {
    if (typeof m === 'string') return `<div class="sect">${m.slice(1)}</div>`;
    const [k, t, where] = m;
    const on = where === 'x' ? cur === k : where === 'm' ? phoneCur === k : (cur === k);
    return `<a href="#/${k}" class="${on ? 'on' : ''} ${where === 'x' ? 'x' : where === 'm' ? 'm' : ''}">${ICON[k] || ''}<span>${t}</span></a>`;
  }).join('');
}
$('#logout').onclick = () => act(async () => {
  await api('/api/logout', { method: 'POST' });
  state.user = null;
  location.hash = '#/login';
});

const OWNER_ONLY = ['dashboard', 'reports', 'analytics', 'customers', 'customer', 'prices', 'staff', 'settings', 'setup'];
async function route() {
  const [, page, arg] = location.hash.split('/');
  if (!state.user && page !== 'login') return (location.hash = '#/login');
  if (state.user && (page === 'login' || !page)) return (location.hash = isOwner() ? '#/dashboard' : '#/new');
  if (!isOwner() && OWNER_ONLY.includes(page)) return (location.hash = '#/new');
  shell();
  window.scrollTo(0, 0);
  const pages = { login, new: () => newBill(arg), orders, order: () => order(arg), tasks, facility, dues, dashboard, reports, analytics, customers, customer: () => customer(arg), prices, staff, settings, setup, more };
  try { await (pages[page] || newBill)(); } catch (e) { view.innerHTML = `<p class="empty">${esc(e.message)}</p>`; }
}
window.addEventListener('hashchange', route);

// ---------- login ----------
function login() {
  view.innerHTML = `
    <div class="login">
      <h1>Welcome to <b class="p">${esc(state.shop.shopName || 'Washbae')}</b></h1>
      <p class="kicker">Enter your PIN</p>
      <form class="card" id="f">
        <div class="field"><label for="pin">PIN</label><input id="pin" class="pin" type="password" inputmode="numeric" autocomplete="current-password" maxlength="20" required></div>
        <p id="err" class="mono" style="color:var(--warn);font-size:13px;min-height:1em;margin:0 0 10px"></p>
        <button class="btn primary block">Log in</button>
      </form>
    </div>`;
  $('#pin').focus();
  $('#f').onsubmit = (e) => {
    e.preventDefault();
    $('#err').textContent = '';
    act(async () => {
      await api('/api/login', { method: 'POST', body: { pin: $('#pin').value } }).catch((err) => { $('#err').textContent = err.message; throw err; });
      await loadSession();
      location.hash = isOwner() ? '#/dashboard' : '#/new';
    });
  };
}

// ---------- new bill ----------
async function newBill(arg) {
  if (!state.prices) state.prices = await api('/api/prices');
  const groups = [...new Set(state.prices.map((p) => p.group))];
  if (!groups.includes(state.group)) state.group = groups[0];
  const job = arg === 'job' ? state.fromJob : null;
  if (!job) state.fromJob = null;
  const d = state.draft;
  if (job && !d.phone) Object.assign(d, { name: job.customerName, phone: job.customerPhone, address: job.address });
  const canDisc = state.user.canDiscount;
  view.innerHTML = `
    <h1>quick <b class="p">bill</b></h1>
    <p class="kicker">${job ? `Pickup ${esc(job.jobNo)} · billing at the door` : `New order · ${fmtDate(Date.now())}`}</p>
    <div class="card">
      <div class="field"><label for="cphone">Mobile number</label><input id="cphone" type="tel" inputmode="numeric" maxlength="14" placeholder="98429 27474" value="${esc(d.phone)}"></div>
      <div class="field" style="margin:0"><label for="cname">Customer name</label><input id="cname" type="text" autocomplete="off" maxlength="60" value="${esc(d.name)}"></div>
      <p class="mono muted" id="known" style="font-size:12px;margin:8px 0 0"></p>
    </div>
    <h2>Items</h2>
    <div class="chips" id="groups"></div>
    <div class="items" id="items" style="margin-top:10px"></div>
    <h2>Garment check</h2>
    <div class="card">
      <div class="field"><label for="gnotes">Notes (stains, damage, missing buttons, colour bleed)</label><input id="gnotes" type="text" maxlength="300" placeholder="e.g. Blue shirt: ink stain on pocket" value="${esc(d.notes)}"></div>
      <label class="mini"><input id="gver" type="checkbox" ${d.verified ? 'checked' : ''}> Pieces counted and checked with the customer</label>
    </div>
    <h2>Payment now <span class="muted">(optional)</span></h2>
    <div class="card">
      <div class="row">
        <div><label for="adv">Advance ₹</label><input id="adv" type="text" inputmode="decimal" placeholder="0" value="${esc(d.adv)}"></div>
        ${canDisc ? `<div><label for="disc">Discount ₹</label><input id="disc" type="text" inputmode="decimal" placeholder="0" value="${esc(d.discount)}"></div>` : ''}
      </div>
      <div style="margin-top:12px"><label>Paid by</label>${seg('mode', MODES.map((m) => [m, m.toUpperCase()]), d.mode)}</div>
    </div>
    <div class="sum"><div class="in">
      <div class="tot"><span id="cnt"></span><b id="total"></b></div>
      <button class="btn primary" id="save">Save bill</button>
    </div></div>`;

  $('#cname').oninput = (e) => (d.name = e.target.value);
  $('#cphone').oninput = (e) => {
    d.phone = e.target.value;
    if (d.phone.replace(/\D/g, '').length >= 10) lookup(d.phone);
  };
  $('#adv').oninput = (e) => (d.adv = e.target.value);
  $('#gnotes').oninput = (e) => (d.notes = e.target.value);
  $('#gver').onchange = (e) => (d.verified = e.target.checked);
  if (canDisc) $('#disc').oninput = (e) => { d.discount = e.target.value; drawItems(groups); };
  bindSeg('mode', (m) => (d.mode = m));
  $('#groups').onclick = (e) => {
    const g = e.target.closest('button')?.dataset.g;
    if (g) { state.group = g; drawItems(groups); }
  };
  $('#items').onclick = (e) => {
    const b = e.target.closest('button[data-id]');
    if (!b) return;
    const q = (state.cart.get(b.dataset.id) || 0) + Number(b.dataset.d);
    q > 0 ? state.cart.set(b.dataset.id, Math.min(q, 500)) : state.cart.delete(b.dataset.id);
    drawItems(groups);
  };
  $('#save').onclick = () => act(saveBill);
  drawItems(groups);
}

let lookupFor = '';
async function lookup(phone) {
  const digits = phone.replace(/\D/g, '').slice(-10);
  if (digits === lookupFor) return;
  lookupFor = digits;
  const c = await api(`/api/customers/lookup?phone=${digits}`).catch(() => null);
  if (!c || !$('#known')) return;
  $('#known').textContent = `Returning customer: ${c.name}`;
  if (!state.draft.name) {
    state.draft.name = c.name;
    $('#cname').value = c.name;
  }
  if (!state.draft.address) state.draft.address = c.address || '';
}

function drawItems(groups) {
  const countIn = (g) => state.prices.filter((p) => p.group === g).reduce((n, p) => n + (state.cart.get(p._id) || 0), 0);
  $('#groups').innerHTML = groups.map((g) => {
    const n = countIn(g);
    return `<button type="button" data-g="${esc(g)}" class="${g === state.group ? 'on' : ''}">${esc(g)}${n ? ` · ${n}` : ''}</button>`;
  }).join('');
  $('#items').innerHTML = state.prices.filter((p) => p.group === state.group).map((p) => {
    const q = state.cart.get(p._id) || 0;
    return `<div class="item ${q ? 'has' : ''}">
      <div class="nm"><b>${esc(p.name)}</b><span>${rupees(p.pricePaise)} · ${p.days} day${p.days === 1 ? '' : 's'}</span></div>
      <div class="step">${q ? `<button type="button" data-id="${p._id}" data-d="-1" aria-label="Remove one">−</button><output>${q}</output>` : ''}
        <button type="button" class="plus" data-id="${p._id}" data-d="1" aria-label="Add ${esc(p.name)}">+</button></div>
    </div>`;
  }).join('') || '<p class="empty">No items in this service yet.</p>';
  let n = 0, gross = 0;
  for (const p of state.prices) {
    const q = state.cart.get(p._id) || 0;
    n += q;
    gross += q * p.pricePaise;
  }
  const disc = Math.round(Number(state.draft.discount || 0) * 100) || 0;
  const t = totals(gross, Math.min(disc, gross));
  $('#cnt').textContent = `${n} item${n === 1 ? '' : 's'}${t.gst ? ` · GST ${rupees(t.gst)}` : ''}`;
  $('#total').textContent = rupees(t.total);
  $('#save').disabled = n === 0;
}

async function saveBill() {
  const d = state.draft;
  if (d.phone.replace(/\D/g, '').length < 10) throw new Error('Enter a 10-digit mobile number');
  if (!d.name.trim()) throw new Error('Enter the customer name');
  const o = await api('/api/orders', {
    method: 'POST',
    body: {
      customerName: d.name, customerPhone: d.phone, address: d.address, discount: d.discount, notes: d.notes, verified: d.verified,
      items: [...state.cart].map(([code, qty]) => ({ code, qty })),
      payment: d.adv.trim() ? { amount: d.adv.trim(), mode: d.mode } : undefined,
      jobId: state.fromJob?._id,
    },
  });
  state.cart.clear();
  state.draft = blankDraft();
  state.fromJob = null;
  lookupFor = '';
  state.banner = { id: o._id, type: 'saved' };
  location.hash = `#/order/${o._id}`;
}

// ---------- orders list ----------
async function orders() {
  const s = state.list;
  view.innerHTML = `
    <h1>all <b>orders</b></h1>
    <p class="kicker">Search by name, phone or order number</p>
    <input id="q" type="search" placeholder="Search…" value="${esc(s.q)}">
    <div class="chips" id="views" style="margin:12px 0">
      ${[['active', 'In shop'], ['ready', 'Ready'], ['unpaid', 'Unpaid'], ['delivered', 'Delivered'], ['cancelled', 'Cancelled'], ['all', 'All']]
        .map(([k, t]) => `<button type="button" data-v="${k}" class="${s.view === k ? 'on' : ''}">${t}</button>`).join('')}
    </div>
    <div class="list" id="list"><p class="empty">Loading…</p></div>`;
  let t;
  $('#q').oninput = (e) => { s.q = e.target.value; clearTimeout(t); t = setTimeout(drawList, 250); };
  $('#views').onclick = (e) => {
    const v = e.target.dataset.v;
    if (!v) return;
    s.view = v;
    $$('#views button').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
    drawList();
  };
  await drawList();
}
const orderCard = (o) => {
  const late = o.status === 'received' && new Date(o.dueDate).getTime() < todayStart();
  const where = o.status === 'received' && o.stage && o.stage !== 'received' ? ` · ${STAGE_NAME[o.stage]}` : o.status === 'ready' && o.shelf ? ` · Shelf ${esc(o.shelf)}` : '';
  return `<a class="o" href="#/order/${o._id}">
    <div class="l1"><span><span class="no">${esc(o.orderNo)}</span> · ${esc(o.customerName)}</span><span class="pill ${o.status}">${STATUS[o.status]}</span></div>
    <div class="l2"><span>${pieces(o)} pcs · ${rupees(o.totalPaise)}${o.balancePaise > 0 ? ` · <span class="bal">due ${rupees(o.balancePaise)}</span>` : ''}${where}</span>
      <span class="due ${late ? 'late' : ''}">${['delivered', 'cancelled'].includes(o.status) ? '' : (late ? 'Late · ' : 'By ') + fmtDate(o.dueDate)}</span></div>
  </a>`;
};
async function drawList() {
  const { view: v, q } = state.list;
  const rows = await api(`/api/orders?view=${v}&q=${encodeURIComponent(q)}`);
  $('#list').innerHTML = rows.map(orderCard).join('') || '<p class="empty">No orders here yet.</p>';
}

// ---------- one order ----------
const historyText = (h) => {
  const what = h.status === 'received' ? 'Order received'
    : ['washing', 'drycleaning', 'ironing', 'packing'].includes(h.status) ? `Moved to ${STAGE_NAME[h.status]}`
      : `Marked ${(STATUS[h.status] || h.status).toLowerCase()}`;
  return `${what}${h.note ? ` (${h.note})` : ''}${h.by?.name ? ` · ${h.by.name}` : ''}`;
};
async function order(oid) {
  const [o] = await Promise.all([api(`/api/orders/${encodeURIComponent(oid)}`), isOwner() && !state.team ? api('/api/team').then((t) => (state.team = t)) : null]);
  const b = state.banner?.id === o._id ? state.banner.type : null;
  state.banner = null;
  const late = o.status === 'received' && new Date(o.dueDate).getTime() < todayStart();
  const open = ['received', 'ready'].includes(o.status);
  const delivery = (o.jobs || []).find((j) => j.type === 'delivery' && ['open', 'assigned'].includes(j.status));
  const banners = {
    saved: ['Bill saved ✓', `Now send it to ${esc(o.customerName)} on WhatsApp.`, waBtn(o.waBill, 'Send bill on WhatsApp')],
    ready: ['Ready ✓', `Tell ${esc(o.customerName)} it's ready for pickup.`, waBtn(o.waReady, 'Send "ready" on WhatsApp')],
    paid: ['Payment recorded ✓', `Send ${esc(o.customerName)} the receipt.`, o.waReceipt ? waBtn(o.waReceipt, 'Send receipt on WhatsApp') : ''],
  };
  const stageIdx = STAGES.findIndex(([k]) => k === o.stage);
  view.innerHTML = `
    ${b && banners[b] ? `<div class="card dark" style="margin-bottom:14px"><b style="font-size:20px">${banners[b][0]}</b><p class="mono" style="color:#bdbdc4;font-size:12px;margin:6px 0 12px">${banners[b][1]}</p>${banners[b][2]}</div>` : ''}
    <div class="card">
      <div class="ohead"><div><div class="no">${esc(o.orderNo)}</div>
        <div style="margin-top:4px"><b>${esc(o.customerName)}</b> · <a class="mono" href="tel:+91${esc(o.customerPhone)}">${esc(o.customerPhone)}</a></div>
        <div class="mono muted" style="font-size:12px;margin-top:4px">${fmtTime(o.createdAt)}${o.createdBy?.name ? ` · by ${esc(o.createdBy.name)}` : ''}<br>
          <span class="due ${late ? 'late' : ''}">${late ? 'Late, was due' : 'Ready by'} ${fmtDate(o.dueDate)}</span>${o.shelf && o.status === 'ready' ? ` · <b>Shelf ${esc(o.shelf)}</b>` : ''}</div></div>
        <span class="pill ${o.status}">${STATUS[o.status]}</span></div>
      <table class="lines" style="margin-top:12px">${o.items.map((i) => `<tr><td>${esc(i.name)}<br><small>${i.qty} × ${rupees(i.unitPaise)}</small></td><td class="r">${rupees(i.linePaise)}</td></tr>`).join('')}</table>
      ${o.discountPaise ? `<div class="kv"><span>Discount</span><span>− ${rupees(o.discountPaise)}</span></div>` : ''}
      ${o.gstPaise ? `<div class="kv"><span>Taxable</span><span>${rupees(o.taxablePaise)}</span></div><div class="kv"><span>CGST + SGST (${o.gstRate}%)</span><span>${rupees(o.gstPaise)}</span></div>` : ''}
      <div class="kv big"><span>Total</span><b>${rupees(o.totalPaise)}</b></div>
      <div class="kv"><span>Paid</span><span>${rupees(o.paidPaise)}</span></div>
      <div class="kv ${o.balancePaise > 0 ? 'bal' : ''}"><span>Balance</span><span>${rupees(o.balancePaise)}</span></div>
      ${o.notes || o.verified ? `<p class="mono" style="font-size:12px;background:#fff8d6;border-radius:10px;padding:8px 10px;margin:10px 0 0">${o.verified ? '✓ Pieces checked with customer' : ''}${o.notes && o.verified ? '<br>' : ''}${o.notes ? `Notes: ${esc(o.notes)}` : ''}</p>` : ''}
      ${o.feedback?.rating ? `<p class="mono" style="font-size:13px;margin:10px 0 0"><b style="color:var(--pink)">${'★'.repeat(o.feedback.rating)}${'☆'.repeat(5 - o.feedback.rating)}</b>${o.feedback.comment ? ` · “${esc(o.feedback.comment)}”` : ''}</p>` : ''}
      ${o.status === 'cancelled' ? `<p class="mono" style="color:var(--warn);font-size:13px">Cancelled: ${esc(o.cancelReason || '')}</p>` : ''}
      <div class="actions">
        ${o.waFeedback && !o.feedback?.rating ? waBtn(o.waFeedback, 'Ask for a rating on WhatsApp') : b === 'saved' ? '' : waBtn(o.waBill, 'Send bill on WhatsApp')}
        <div class="row"><a class="btn" href="${esc(o.pdfUrl)}" target="_blank" rel="noopener">PDF bill</a><a class="btn" href="${esc(o.tagUrl)}">QR tag</a></div>
        <div class="row"><button class="btn" id="copy">Copy link</button><a class="btn" href="${esc(o.billUrl)}" target="_blank" rel="noopener">Tracking page</a></div>
      </div>
    </div>
    ${o.status === 'received' ? `
    <h2>Facility · now ${STAGE_NAME[o.stage]}</h2>
    <div class="card">
      <div class="row" style="margin-bottom:12px">
        <div><label for="worker">Done by</label>${isOwner() ? `<select id="worker"><option value="">Not assigned</option>${(state.team || []).map((u) => `<option value="${u._id}" ${String(o.worker?.id) === String(u._id) ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select>`
          : `<div class="mono" style="padding:10px 0">${o.worker?.name ? esc(o.worker.name) : '<button class="link" id="takeOrder" type="button">Take this order</button>'}</div>`}</div>
        ${(state.shop.machines || []).length ? `<div><label for="machine">Machine</label><select id="machine"><option value="">—</option>${state.shop.machines.map((m) => `<option ${state.lastMachine === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select></div>` : ''}
      </div>
      <div class="stages">${STAGES.map(([k, t], i) => `<button type="button" data-stage="${k}" class="${k === o.stage ? 'on' : i < stageIdx ? 'past' : ''}">${t}</button>`).join('')}</div>
      <div class="row hidden" id="shelfRow" style="margin-top:12px"><input id="shelf" type="text" maxlength="10" placeholder="Shelf, e.g. A3"><button class="btn primary" id="shelfGo" style="flex:none">Put on shelf</button></div>
    </div>` : ''}
    ${o.balancePaise > 0 && o.status !== 'cancelled' ? `
    <h2>Take payment</h2>
    <div class="card"><div class="row">
      <div><label for="amt">Amount ₹</label><input id="amt" type="text" inputmode="decimal" value="${amountInput(o.balancePaise)}"></div>
      <div><label>Paid by</label>${seg('pmode', MODES.map((m) => [m, m.toUpperCase()]), 'cash')}</div>
    </div><button class="btn black block" id="pay" style="margin-top:12px">Record payment</button></div>` : ''}
    ${open ? `
    <h2>Status</h2>
    <div class="actions" style="margin-top:0">
      ${o.status === 'received' ? '<button class="btn primary block" id="ready">Mark ready (skip stations)</button>' : ''}
      <button class="btn block" id="deliver">Mark delivered</button>
      ${delivery ? `<p class="mono muted" style="font-size:12px;margin:4px 0 0">Delivery ${esc(delivery.jobNo)} ${delivery.assignedTo?.name ? `with ${esc(delivery.assignedTo.name)}` : 'not assigned yet'} · <a href="#/tasks">Tasks</a></p>`
        : `<button class="btn block" id="schedule">Schedule home delivery</button>
      <div class="card hidden" id="delForm" style="margin-top:4px">
        <div class="field"><label for="daddr">Delivery address</label><input id="daddr" type="text" maxlength="200" value="${esc(o.address || '')}"></div>
        <div class="field"><label for="dslot">When</label><input id="dslot" type="text" maxlength="60" placeholder="e.g. Today 6–8 pm"></div>
        <button class="btn black block" id="delGo">Create delivery task</button>
      </div>`}
      ${isOwner() && o.paidPaise === 0 ? '<button class="link" id="cancel" style="justify-self:start;color:var(--warn)">Cancel this order</button>' : ''}
    </div>` : ''}
    ${o.payments.length ? `<h2>Payments</h2><div class="card">${o.payments.map((p) => `<div class="kv"><span>${esc(p.receiptNo || '')} · ${fmtTime(p.at)} · ${p.mode.toUpperCase()}${p.by?.name ? ` · ${esc(p.by.name)}` : ''}</span><span>${rupees(p.amountPaise)}</span></div>`).join('')}
      ${o.waReceipt ? `<a class="link" href="${esc(o.waReceipt)}" target="_blank" rel="noopener">Send last receipt on WhatsApp</a>` : ''}</div>` : ''}
    <h2>History</h2>
    <div class="card"><ul class="timeline">
      ${o.history.map((h) => ({ at: h.at, t: historyText(h) }))
        .concat(o.payments.map((p) => ({ at: p.at, t: `Paid ${rupees(p.amountPaise)} by ${p.mode.toUpperCase()}${p.by?.name ? ` · ${p.by.name}` : ''}` })))
        .sort((a, c) => new Date(a.at) - new Date(c.at))
        .map((e) => `<li>${fmtTime(e.at)} · ${esc(e.t)}</li>`).join('')}
    </ul></div>`;

  const reload = (type) => { state.banner = type ? { id: o._id, type } : null; return order(o._id); };
  $('#copy').onclick = () => act(async () => { await navigator.clipboard.writeText(o.billUrl); toast('Link copied'); });
  $('#worker') && ($('#worker').onchange = (e) => act(async () => {
    await api(`/api/orders/${o._id}/worker`, { method: 'POST', body: { userId: e.target.value || null } });
    toast(e.target.value ? 'Assigned' : 'Unassigned');
  }));
  $('#takeOrder') && ($('#takeOrder').onclick = () => act(async () => {
    await api(`/api/orders/${o._id}/worker`, { method: 'POST', body: {} });
    await reload();
  }));
  let mode = 'cash';
  bindSeg('pmode', (m) => (mode = m));
  $('#pay') && ($('#pay').onclick = () => act(async () => {
    await api(`/api/orders/${o._id}/payments`, { method: 'POST', body: { amount: $('#amt').value.trim(), mode } });
    await reload('paid');
  }));
  $$('[data-stage]').forEach((btn) => (btn.onclick = () => {
    const stage = btn.dataset.stage;
    if (stage === 'shelf') { $('#shelfRow').classList.remove('hidden'); $('#shelf').focus(); return; }
    act(async () => {
      const machine = ['washing', 'drycleaning'].includes(stage) ? ($('#machine')?.value || '') : '';
      if (machine) state.lastMachine = machine;
      await api(`/api/orders/${o._id}/stage`, { method: 'POST', body: { stage, machine } });
      toast(`Moved to ${STAGE_NAME[stage]}${machine ? ` · ${machine}` : ''}`);
      await reload();
    });
  }));
  $('#shelfGo') && ($('#shelfGo').onclick = () => act(async () => {
    await api(`/api/orders/${o._id}/stage`, { method: 'POST', body: { stage: 'shelf', shelf: $('#shelf').value.trim() } });
    await reload('ready');
  }));
  $('#ready') && ($('#ready').onclick = () => act(async () => {
    await api(`/api/orders/${o._id}/status`, { method: 'POST', body: { status: 'ready' } });
    await reload('ready');
  }));
  $('#deliver') && ($('#deliver').onclick = () => act(async () => {
    if (o.balancePaise > 0 && !confirm(`${rupees(o.balancePaise)} is still unpaid. Mark delivered anyway?`)) return;
    await api(`/api/orders/${o._id}/status`, { method: 'POST', body: { status: 'delivered' } });
    toast('Marked delivered');
    await reload();
  }));
  $('#schedule') && ($('#schedule').onclick = () => { $('#delForm').classList.toggle('hidden'); $('#daddr').focus(); });
  $('#delGo') && ($('#delGo').onclick = () => act(async () => {
    await api('/api/jobs', { method: 'POST', body: { type: 'delivery', orderId: o._id, address: $('#daddr').value, slot: $('#dslot').value } });
    toast('Delivery task created');
    await reload();
  }));
  $('#cancel') && ($('#cancel').onclick = () => {
    const reason = prompt('Why is this order being cancelled?');
    if (!reason) return;
    act(async () => {
      await api(`/api/orders/${o._id}/cancel`, { method: 'POST', body: { reason } });
      toast('Order cancelled');
      await reload();
    });
  });
}

// ---------- pickup & delivery tasks ----------
async function tasks() {
  const v = state.tasksView || (isOwner() ? 'open' : 'mine');
  state.tasksView = v;
  const [jobs, team] = await Promise.all([api(`/api/jobs?view=${v}`), isOwner() ? api('/api/staff') : Promise.resolve([])]);
  const staffOpts = team.filter((u) => u.active);
  view.innerHTML = `
    <h1>pickups & <b class="p">deliveries</b></h1>
    <p class="kicker">Tap Navigate to open Google Maps</p>
    <div class="chips" id="tv" style="margin-bottom:12px">
      ${[['mine', 'My tasks'], ['open', 'All open'], ['done', 'Done']].map(([k, t]) => `<button type="button" data-v="${k}" class="${v === k ? 'on' : ''}">${t}</button>`).join('')}
    </div>
    <button class="btn black block" id="newJob">+ New pickup</button>
    <form class="card hidden" id="jobForm" style="margin-top:10px">
      <div class="field"><label for="jphone">Mobile number</label><input id="jphone" type="tel" inputmode="numeric" maxlength="14" required></div>
      <div class="field"><label for="jname">Customer name</label><input id="jname" type="text" maxlength="60" required></div>
      <div class="field"><label for="jaddr">Address</label><input id="jaddr" type="text" maxlength="200" required></div>
      <div class="field"><label for="jslot">When</label><input id="jslot" type="text" maxlength="60" placeholder="e.g. Today 4–6 pm"></div>
      <div class="field"><label for="jnotes">Notes</label><input id="jnotes" type="text" maxlength="200"></div>
      <button class="btn primary block">Create pickup</button>
    </form>
    <div class="list" style="margin-top:12px">${jobs.map((j) => `
      <div class="o job">
        <div class="l1"><span><span class="badge ${j.type}">${j.type.toUpperCase()}</span> <span class="no">${esc(j.jobNo)}</span>${j.orderNo ? ` · <a href="#/order/${j.order}">${esc(j.orderNo)}</a>` : ''}</span>
          <span class="pill ${j.status === 'done' ? 'delivered' : j.status === 'assigned' ? 'ready' : j.status === 'cancelled' ? 'cancelled' : 'received'}">${j.status === 'assigned' ? esc(j.assignedTo?.name || 'Assigned') : j.status}</span></div>
        <div style="margin-top:8px"><b>${esc(j.customerName)}</b> · <a class="mono" href="tel:+91${esc(j.customerPhone)}">${esc(j.customerPhone)}</a>${j.source === 'customer' ? ' <span class="chip" style="font-size:10px">Booked online</span>' : ''}</div>
        <div class="mono muted" style="font-size:12px;margin-top:4px">${esc(j.address)}${j.slot ? `<br>${esc(j.slot)}` : ''}${j.notes ? `<br>Note: ${esc(j.notes)}` : ''}</div>
        ${['open', 'assigned'].includes(j.status) ? `
        <div class="row" style="margin-top:10px"><a class="btn" href="${esc(j.mapsUrl)}" target="_blank" rel="noopener">Navigate</a><a class="btn" href="tel:+91${esc(j.customerPhone)}">Call</a><a class="btn" href="${esc(j.waOnTheWay)}" target="_blank" rel="noopener">On my way</a></div>
        <div class="row" style="margin-top:8px">
          ${isOwner() ? `<select data-assign="${j._id}" aria-label="Assign task"><option value="">Assign to…</option>${staffOpts.map((u) => `<option value="${u._id}" ${String(j.assignedTo?.id) === String(u._id) ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select>`
            : !j.assignedTo?.id ? `<button class="btn" data-take="${j._id}">Take this</button>` : ''}
          ${j.type === 'pickup' ? `<button class="btn primary" data-bill="${j._id}">Picked up → bill</button>` : `<button class="btn primary" data-done="${j._id}">Delivered</button>`}
        </div>
        ${isOwner() ? `<button class="link" data-cancel="${j._id}" style="margin-top:6px">Cancel task</button>` : ''}` : ''}
      </div>`).join('') || '<p class="empty">Nothing here right now.</p>'}</div>`;

  $('#tv').onclick = (e) => {
    const nv = e.target.dataset.v;
    if (nv) { state.tasksView = nv; tasks(); }
  };
  $('#newJob').onclick = () => { $('#jobForm').classList.toggle('hidden'); $('#jphone').focus(); };
  $('#jphone').oninput = async (e) => {
    const digits = e.target.value.replace(/\D/g, '');
    if (digits.length < 10) return;
    const c = await api(`/api/customers/lookup?phone=${digits.slice(-10)}`).catch(() => null);
    if (c) { if (!$('#jname').value) $('#jname').value = c.name; if (!$('#jaddr').value) $('#jaddr').value = c.address || ''; }
  };
  $('#jobForm').onsubmit = (e) => {
    e.preventDefault();
    act(async () => {
      await api('/api/jobs', { method: 'POST', body: { type: 'pickup', customerPhone: $('#jphone').value, customerName: $('#jname').value, address: $('#jaddr').value, slot: $('#jslot').value, notes: $('#jnotes').value } });
      toast('Pickup created');
      state.tasksView = 'open';
      await tasks();
    });
  };
  const byId = (id) => jobs.find((j) => j._id === id);
  $$('[data-assign]').forEach((s) => (s.onchange = () => act(async () => {
    await api(`/api/jobs/${s.dataset.assign}/assign`, { method: 'POST', body: { userId: s.value || null } });
    toast(s.value ? 'Assigned' : 'Unassigned');
    await tasks();
  })));
  $$('[data-take]').forEach((b) => (b.onclick = () => act(async () => {
    await api(`/api/jobs/${b.dataset.take}/assign`, { method: 'POST', body: {} });
    toast('Task is yours');
    await tasks();
  })));
  $$('[data-bill]').forEach((b) => (b.onclick = () => {
    state.fromJob = byId(b.dataset.bill);
    state.draft = blankDraft();
    state.cart.clear();
    location.hash = '#/new/job';
  }));
  $$('[data-done]').forEach((b) => (b.onclick = () => act(async () => {
    const j = byId(b.dataset.done);
    const o = j.order ? await api(`/api/orders/${j.order}`) : null;
    if (o?.balancePaise > 0 && confirm(`${rupees(o.balancePaise)} is still due. Open the order to collect it first?`)) {
      location.hash = `#/order/${o._id}`;
      return;
    }
    await api(`/api/jobs/${j._id}/close`, { method: 'POST', body: { status: 'done' } });
    toast('Delivered');
    await tasks();
  })));
  $$('[data-cancel]').forEach((b) => (b.onclick = () => {
    if (!confirm('Cancel this task?')) return;
    act(async () => {
      await api(`/api/jobs/${b.dataset.cancel}/close`, { method: 'POST', body: { status: 'cancelled' } });
      toast('Task cancelled');
      await tasks();
    });
  }));
}

// ---------- facility board ----------
async function facility() {
  const rows = await api('/api/facility');
  const cols = [['received', 'Received'], ['washing', 'Washing'], ['drycleaning', 'Dry clean'], ['ironing', 'Ironing'], ['packing', 'Packing']];
  const mine = state.facMine && !isOwner();
  const inCol = (k) => rows.filter((o) => (o.stage || 'received') === k && (!mine || String(o.worker?.id) === String(state.user.id)));
  view.innerHTML = `
    <h1>facility <b class="p">board</b></h1>
    <p class="kicker">Scan an order's QR tag with the camera to move it</p>
    ${isOwner() ? '' : seg('fmine', [['all', 'All orders'], ['mine', 'My orders']], mine ? 'mine' : 'all')}
    <div class="tiles" style="margin-bottom:6px">${cols.map(([k, t]) => `<div class="tile"><div class="k">${t}</div><div class="v">${inCol(k).length}</div></div>`).join('')}</div>
    ${cols.map(([k, t]) => {
      const list = inCol(k);
      return list.length ? `<h2>${t} · ${list.length}</h2><div class="list">${list.map((o) => {
        const late = new Date(o.dueDate).getTime() < todayStart();
        return `<a class="o" href="#/order/${o._id}"><div class="l1"><span><span class="no">${esc(o.orderNo)}</span> · ${esc(o.customerName)}</span><span class="due ${late ? 'late' : ''}">${late ? 'Late' : 'By'} ${fmtDate(o.dueDate)}</span></div><div class="l2"><span>${pieces(o)} pcs</span><span>${o.worker?.name ? esc(o.worker.name) : 'Unassigned'}</span></div></a>`;
      }).join('')}</div>` : '';
    }).join('') || '<p class="empty">Nothing in process. All caught up.</p>'}`;
  bindSeg('fmine', (v) => { state.facMine = v === 'mine'; facility(); });
}

// ---------- dues ----------
async function dues() {
  const rows = await api('/api/dues');
  const total = rows.reduce((n, r) => n + r.duePaise, 0);
  view.innerHTML = `
    <h1>pending <b class="p">dues</b></h1>
    <p class="kicker">${rows.length} customer${rows.length === 1 ? '' : 's'} owe ${rupees(total)}</p>
    ${isOwner() && state.shop.integrations?.whatsapp && rows.length ? '<button class="btn black block" id="remindAll" style="margin-bottom:12px">Send automatic reminders to everyone</button>' : ''}
    <div class="list">${rows.map((r) => `
      <div class="o">
        <div class="l1"><span><b>${esc(r.name)}</b> · <a class="mono" href="tel:+91${esc(r.phone)}">${esc(r.phone)}</a></span><span class="bal mono">${rupees(r.duePaise)}</span></div>
        <div class="l2"><span>${r.orders.map((o) => `<a href="#/order/${o.id}">${esc(o.no)}</a>`).join(', ')}</span><span>since ${fmtDate(r.since)}</span></div>
        <a class="btn wa block" style="margin-top:10px" href="${esc(r.waReminder)}" target="_blank" rel="noopener">Send reminder on WhatsApp</a>
      </div>`).join('') || '<p class="empty">No pending dues.</p>'}</div>`;
  $('#remindAll') && ($('#remindAll').onclick = () => act(async () => {
    if (!confirm(`Send a WhatsApp payment reminder to ${rows.length} customer${rows.length === 1 ? '' : 's'}? Anyone reminded in the last 20 hours is skipped.`)) return;
    const r = await api('/api/dues/remind', { method: 'POST' });
    toast(`Sent ${r.sent}${r.failed ? ` · ${r.failed} failed` : ''}${r.skipped ? ` · ${r.skipped} skipped` : ''}`);
  }));
}

// ---------- owner dashboard ----------
async function dashboard() {
  const d = await api('/api/dashboard');
  const days = [...Array(7)].map((_, i) => new Date(todayStart() - (6 - i) * 86400000 + 330 * 60000).toISOString().slice(0, 10));
  const byDay = Object.fromEntries(d.week.map((w) => [w._id, w]));
  const max = Math.max(1, ...d.week.map((w) => w.paise));
  const collected = d.collected.cashPaise + d.collected.upiPaise + (d.collected.cardPaise || 0);
  const stageCols = [['received', 'Received'], ['washing', 'Washing'], ['drycleaning', 'Dry clean'], ['ironing', 'Ironing'], ['packing', 'Packing']];
  const maxStage = Math.max(1, ...Object.values(d.stages || {}));
  view.innerHTML = `
    <h1>Today at <b class="p">${esc(state.shop.shopName || 'Washbae')}</b></h1>
    <p class="kicker">${fmtDate(Date.now())} · <a href="#/reports">daily report</a> · <a href="#/analytics">week &amp; month</a></p>
    <div class="card dark hero">
      <div class="k">Billed today</div>
      <div class="v"><b>${rupees(d.today.billedPaise)}</b></div>
      <div class="mono" style="font-size:12px;color:#bdbdc4">${d.today.bills} bill${d.today.bills === 1 ? '' : 's'} · collected ${rupees(collected)}</div>
    </div>
    <div class="tiles">
      <div class="tile"><div class="k">Cash in</div><div class="v">${rupees(d.collected.cashPaise)}</div></div>
      <div class="tile"><div class="k">UPI / card in</div><div class="v">${rupees(d.collected.upiPaise + (d.collected.cardPaise || 0))}</div></div>
      <a class="tile pink" href="#/dues" style="text-decoration:none"><div class="k">Pending dues</div><div class="v">${rupees(d.pending.paise)}</div><div class="mono" style="font-size:11px">${d.pending.orders} orders</div></a>
      <a class="tile" href="#/orders" data-view="ready" style="text-decoration:none"><div class="k">Ready for pickup</div><div class="v">${d.readyCount}</div></a>
      <a class="tile" href="#/tasks" style="text-decoration:none"><div class="k">Open pickups</div><div class="v">${d.jobs?.pickup || 0}</div></a>
      <a class="tile" href="#/tasks" style="text-decoration:none"><div class="k">Open deliveries</div><div class="v">${d.jobs?.delivery || 0}</div></a>
      <div class="tile"><div class="k">Due today</div><div class="v">${d.dueToday}</div></div>
      <div class="tile"><div class="k">Late</div><div class="v" style="color:${d.overdue.length ? 'var(--warn)' : 'inherit'}">${d.overdue.length}</div></div>
    </div>
    <h2>Cash in hand by staff · today</h2>
    <div class="card">${d.byStaff.length ? `<table class="tbl"><tr><th>Staff</th><th class="r">Cash</th><th class="r">UPI</th><th class="r">Card</th></tr>
      ${d.byStaff.map((s) => `<tr><td>${esc(s.name)}</td><td class="r"><b>${rupees(s.cash)}</b></td><td class="r">${rupees(s.upi)}</td><td class="r">${rupees(s.card)}</td></tr>`).join('')}</table>`
      : '<p class="mono muted" style="margin:0;font-size:13px">No payments yet today.</p>'}</div>
    <h2>In the facility now · <a href="#/facility">board</a></h2>
    <div class="card">${stageCols.map(([k, t]) => `<div class="hbar"><span>${t}</span><i style="width:${((d.stages?.[k] || 0) / maxStage) * 100}%"></i><b>${d.stages?.[k] || 0}</b></div>`).join('')}</div>
    <h2>Last 7 days billed</h2>
    <div class="card"><div class="bars">${days.map((day, i) => {
      const w = byDay[day];
      const label = new Date(day + 'T12:00:00Z').toLocaleDateString('en-IN', { weekday: 'short' });
      return `<div class="${i === 6 ? 'today' : ''}" title="${label}: ${w ? rupees(w.paise) : '₹0'}"><i style="height:${w ? Math.max(3, (w.paise / max) * 100) : 0}%"></i><span>${label}</span></div>`;
    }).join('')}</div></div>
    ${d.overdue.length ? `<h2>Late orders</h2>${state.shop.integrations?.whatsapp ? '<button class="btn block" id="lateMsg" style="margin-bottom:10px">Message late customers on WhatsApp</button>' : ''}<div class="list">${d.overdue.map((o) => `
      <a class="o" href="#/order/${o._id}"><div class="l1"><span><span class="no">${esc(o.orderNo)}</span> · ${esc(o.customerName)}</span><span class="due late">Due ${fmtDate(o.dueDate)}</span></div></a>`).join('')}</div>` : ''}`;
  $$('[data-view]').forEach((a) => (a.onclick = () => (state.list.view = a.dataset.view)));
  $('#lateMsg') && ($('#lateMsg').onclick = () => act(async () => {
    if (!confirm('Send a "taking a little longer" WhatsApp message to every customer with a late order?')) return;
    const r = await api('/api/orders/late/notify', { method: 'POST' });
    toast(`Sent ${r.sent}${r.failed ? ` · ${r.failed} failed` : ''}`);
  }));
}

// ---------- reports ----------
async function reports() {
  const date = state.reportDate || ymd();
  const r = await api(`/api/reports/day?date=${date}`);
  const from = state.exportFrom || `${date.slice(0, 8)}01`;
  view.innerHTML = `
    <h1>daily <b class="p">report</b></h1>
    <p class="kicker">Collections, staff cash and every payment</p>
    <div class="card"><label for="rdate">Date</label><input id="rdate" type="date" value="${date}" max="${ymd()}"></div>
    <div class="tiles">
      <div class="tile"><div class="k">Bills</div><div class="v">${r.bills}</div></div>
      <div class="tile"><div class="k">Billed</div><div class="v">${rupees(r.billedPaise)}</div></div>
      <div class="tile"><div class="k">Discounts</div><div class="v">${rupees(r.discountPaise)}</div></div>
      <div class="tile"><div class="k">GST</div><div class="v">${rupees(r.gstPaise)}</div></div>
      <div class="tile"><div class="k">Cash in</div><div class="v">${rupees(r.collected.cash)}</div></div>
      <div class="tile"><div class="k">UPI / card / online</div><div class="v">${rupees(r.collected.upi + r.collected.card + (r.collected.online || 0))}</div></div>
    </div>
    ${r.cancelled ? `<p class="mono muted" style="font-size:12px">${r.cancelled} bill${r.cancelled === 1 ? '' : 's'} cancelled that day.</p>` : ''}
    <h2>By staff</h2>
    <div class="card">${r.byStaff.length ? `<table class="tbl"><tr><th>Staff</th><th class="r">Cash</th><th class="r">UPI</th><th class="r">Card</th></tr>
      ${r.byStaff.map((s) => `<tr><td>${esc(s.name)}</td><td class="r"><b>${rupees(s.cash)}</b></td><td class="r">${rupees(s.upi)}</td><td class="r">${rupees(s.card)}</td></tr>`).join('')}</table>` : '<p class="mono muted" style="margin:0;font-size:13px">No payments that day.</p>'}</div>
    <h2>Payments · ${r.payments.length}</h2>
    <div class="card">${r.payments.map((p) => `<div class="kv"><span>${new Date(p.at).toLocaleTimeString('en-IN', { ...IST, hour: 'numeric', minute: '2-digit' })} · ${esc(p.orderNo)} · ${p.mode.toUpperCase()}${p.by?.name ? ` · ${esc(p.by.name)}` : ''}</span><span>${rupees(p.amountPaise)}</span></div>`).join('') || '<p class="mono muted" style="margin:0;font-size:13px">None.</p>'}</div>
    <h2>Export for Tally / Excel</h2>
    <div class="card">
      <div class="row"><div><label for="ef">From</label><input id="ef" type="date" value="${from}" max="${ymd()}"></div><div><label for="et">To</label><input id="et" type="date" value="${date}" max="${ymd()}"></div></div>
      <div class="row" style="margin-top:12px"><a class="btn" id="xs" href="#">Sales CSV</a><a class="btn" id="xp" href="#">Payments CSV</a></div>
      <a class="btn ghost block" href="/api/export/backup.json" style="margin-top:10px">Download full backup (JSON)</a>
    </div>`;
  $('#rdate').onchange = (e) => { state.reportDate = e.target.value; reports(); };
  const link = () => {
    state.exportFrom = $('#ef').value;
    const q = `from=${$('#ef').value}&to=${$('#et').value}`;
    $('#xs').href = `/api/export/sales.csv?${q}`;
    $('#xp').href = `/api/export/payments.csv?${q}`;
  };
  $('#ef').onchange = link;
  $('#et').onchange = link;
  link();
}

// ---------- owner: analytics (week, month, any range) ----------
const hrs = (h) => (h == null ? '—' : h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : h < 24 ? `${Math.round(h)} h` : `${(h / 24).toFixed(1)} days`);
function rangeFor(k) {
  const t = ymd();
  const d = (n) => ymd(new Date(Date.now() - n * 86400000));
  if (k === 'today') return [t, t];
  if (k === '7') return [d(6), t];
  if (k === '30') return [d(29), t];
  if (k === 'month') return [`${t.slice(0, 8)}01`, t];
  if (k === 'last') {
    const first = new Date(`${t.slice(0, 8)}01T00:00:00Z`);
    const prevEnd = new Date(first.getTime() - 86400000).toISOString().slice(0, 10);
    return [`${prevEnd.slice(0, 8)}01`, prevEnd];
  }
  return state.aRange || [d(6), t];
}
const dayList = (from, to) => {
  const out = [];
  for (let t = Date.parse(`${from}T00:00:00Z`), end = Date.parse(`${to}T00:00:00Z`); t <= end && out.length < 400; t += 86400000) out.push(new Date(t).toISOString().slice(0, 10));
  return out.slice(-31);
};
async function analytics() {
  const preset = state.aPreset || '7';
  const [from, to] = preset === 'custom' ? state.aRange : rangeFor(preset);
  const a = await api(`/api/analytics?from=${from}&to=${to}`);
  const T = a.totals;
  const maxDay = Math.max(1, ...a.byDay.map((x) => x.paise));
  const maxSvc = Math.max(1, ...a.byService.map((x) => x.paise));
  const STN = { washing: 'Washing', drycleaning: 'Dry clean', ironing: 'Ironing', packing: 'Packing' };
  view.innerHTML = `
    <h1>business <b class="p">analytics</b></h1>
    <p class="kicker">${fmtDate(a.from + 'T12:00:00Z')} – ${fmtDate(a.to + 'T12:00:00Z')}</p>
    ${seg('apreset', [['today', 'Today'], ['7', '7 days'], ['month', 'This month'], ['last', 'Last month'], ['30', '30 days'], ['custom', 'Custom']], preset)}
    <div class="row ${preset === 'custom' ? '' : 'hidden'}" id="acustom" style="margin-top:10px"><div><label for="af">From</label><input id="af" type="date" value="${from}" max="${ymd()}"></div><div><label for="at">To</label><input id="at" type="date" value="${to}" max="${ymd()}"></div></div>
    <div class="card dark hero" style="margin-top:14px">
      <div class="k">Billed</div><div class="v"><b>${rupees(T.billedPaise)}</b></div>
      <div class="mono" style="font-size:12px;color:#bdbdc4">${T.bills} bills · avg ${rupees(T.avgBillPaise)} · collected ${rupees(T.collectedPaise)}</div>
    </div>
    <div class="tiles">
      <div class="tile"><div class="k">Customers</div><div class="v">${T.customers}</div><div class="mono" style="font-size:11px">${T.newCustomers} new · ${T.repeatCustomers} repeat</div></div>
      <div class="tile"><div class="k">Rating</div><div class="v">${a.feedback.avg ? `${a.feedback.avg.toFixed(1)}★` : '—'}</div><div class="mono" style="font-size:11px">${a.feedback.count} ratings</div></div>
      <div class="tile"><div class="k">Bill → ready</div><div class="v">${hrs(a.turnaround.readyHours)}</div><div class="mono" style="font-size:11px">${a.turnaround.onTimePct == null ? '' : `${a.turnaround.onTimePct}% on time`}</div></div>
      <div class="tile"><div class="k">Bill → delivered</div><div class="v">${hrs(a.turnaround.deliveredHours)}</div></div>
      <div class="tile"><div class="k">Discounts</div><div class="v">${rupees(T.discountPaise)}</div></div>
      <div class="tile"><div class="k">Cancelled</div><div class="v">${T.cancelled}</div></div>
    </div>
    <h2>Billed per day</h2>
    <div class="card">${a.byDay.length ? `<div class="bars">${dayList(a.from, a.to).map((day) => { const x = a.byDay.find((y) => y.day === day); return `<div title="${day}: ${x ? `${rupees(x.paise)} · ${x.bills} bills` : '₹0'}"><i style="height:${x ? Math.max(3, (x.paise / maxDay) * 100) : 0}%"></i><span>${Number(day.slice(8))}</span></div>`; }).join('')}</div>` : '<p class="mono muted" style="margin:0;font-size:13px">No bills in this range.</p>'}</div>
    <h2>Services</h2>
    <div class="card">${a.byService.map((x) => `<div class="hbar"><span>${esc(x.name)}</span><i style="width:${(x.paise / maxSvc) * 100}%"></i><b>${rupees(x.paise)}</b></div>`).join('') || '<p class="mono muted" style="margin:0;font-size:13px">—</p>'}
      ${a.topItems.length ? `<p class="mono muted" style="font-size:12px;margin:12px 0 0">Top items: ${a.topItems.map((x) => `${esc(x.name)} (${x.qty})`).join(', ')}</p>` : ''}</div>
    <h2>Staff performance</h2>
    <div class="card" style="overflow-x:auto">${a.staff.length ? `<table class="tbl"><tr><th>Staff</th><th class="r">Bills</th><th class="r">Billed</th><th class="r">Collected</th><th class="r">Tasks</th><th class="r">Station moves</th></tr>
      ${a.staff.map((x) => `<tr><td>${esc(x.name)}</td><td class="r">${x.bills}</td><td class="r">${rupees(x.billedPaise)}</td><td class="r">${rupees(x.collectedPaise)}</td><td class="r">${x.jobsDone}</td><td class="r">${x.stationMoves}</td></tr>`).join('')}</table>` : '<p class="mono muted" style="margin:0;font-size:13px">No activity.</p>'}</div>
    <h2>Facility productivity</h2>
    <div class="card"><table class="tbl"><tr><th>Station</th><th class="r">Orders</th><th class="r">Avg time there</th></tr>
      ${a.stations.map((x) => `<tr><td>${STN[x.stage]}</td><td class="r">${x.moves}</td><td class="r">${hrs(x.avgHours)}</td></tr>`).join('')}</table></div>
    <h2>Machine usage</h2>
    <div class="card">${a.machines.length ? `<table class="tbl"><tr><th>Machine</th><th class="r">Loads</th><th class="r">Pieces</th></tr>${a.machines.map((x) => `<tr><td>${esc(x.name)}</td><td class="r">${x.loads}</td><td class="r">${x.pieces}</td></tr>`).join('')}</table>`
      : `<p class="mono muted" style="margin:0;font-size:13px">${(state.shop.machines || []).length ? 'No machine loads recorded yet. Pick a machine when moving an order to Washing or Dry clean.' : 'Add your machines in <a href="#/settings">Shop settings</a>, then pick one when moving an order to Washing.'}</p>`}</div>
    <h2>Customer ratings</h2>
    <div class="card">${a.feedback.recent.map((f) => `<div class="kv" style="align-items:flex-start"><span><a href="#/order/${f._id}">${esc(f.orderNo)}</a> · ${esc(f.customerName)}${f.comment ? `<br><small style="font-family:var(--sans)">“${esc(f.comment)}”</small>` : ''}</span><b style="color:var(--pink)">${'★'.repeat(f.rating)}</b></div>`).join('') || '<p class="mono muted" style="margin:0;font-size:13px">No ratings in this range.</p>'}</div>
    <p class="mono muted" style="font-size:12px">Need the raw data? <a href="#/reports">Reports &amp; Tally export</a></p>`;
  bindSeg('apreset', (v) => {
    state.aPreset = v;
    if (v === 'custom') state.aRange = [from, to];
    analytics();
  });
  const custom = () => { state.aPreset = 'custom'; state.aRange = [$('#af').value, $('#at').value]; analytics(); };
  $('#af').onchange = custom;
  $('#at').onchange = custom;
}

// ---------- owner: customers ----------
async function customers() {
  const q = state.custQ || '';
  const rows = await api(`/api/customers?q=${encodeURIComponent(q)}`);
  view.innerHTML = `
    <h1>your <b class="p">customers</b></h1>
    <p class="kicker">${rows.length} customer${rows.length === 1 ? '' : 's'}${q ? ` matching “${esc(q)}”` : ''}</p>
    <input id="cq" type="search" placeholder="Search name or mobile" value="${esc(q)}" style="margin-bottom:12px">
    <div class="list">${rows.map((c) => `
      <a class="o" href="#/customer/${esc(c._id)}"><div class="l1"><span><b>${esc(c.name)}</b> · <span class="mono">${esc(c._id)}</span></span><span class="mono">${rupees(c.billedPaise)}</span></div>
        <div class="l2"><span>${c.orders} order${c.orders === 1 ? '' : 's'} · last ${fmtDate(c.lastAt)}${c.portal ? ' · uses app' : ''}</span>${c.duePaise > 0 ? `<span class="bal">${rupees(c.duePaise)} due</span>` : ''}</div></a>`).join('') || '<p class="empty">No customers yet.</p>'}</div>
    <h2>Send an offer on WhatsApp</h2>
    <div class="card">
      <div class="field"><label for="offer">Message</label><input id="offer" type="text" maxlength="400" value="${esc(state.offer || `Hi! ${state.shop.shopName || 'Washbae'} offer: 10% off dry cleaning this week. Book a free pickup: ${location.origin}/my`)}"></div>
      <button class="btn black block" id="prep">Prepare messages</button>
      <div id="offerList" class="list" style="margin-top:12px"></div>
      <p class="mono muted" style="font-size:11px;margin:8px 0 0">Only customers who haven't turned off offers. Tap each one to send from WhatsApp.</p>
    </div>`;
  let t;
  $('#cq').oninput = (e) => { clearTimeout(t); t = setTimeout(() => { state.custQ = e.target.value.trim(); customers().then(() => { const i = $('#cq'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }); }, 350); };
  $('#prep').onclick = () => {
    state.offer = $('#offer').value.trim();
    const list = rows.filter((c) => c.promos);
    $('#offerList').innerHTML = list.map((c) => `<a class="o" href="https://wa.me/91${esc(c._id)}?text=${encodeURIComponent(state.offer.replace(/^Hi!/, `Hi ${c.name}!`))}" target="_blank" rel="noopener" data-sent><div class="l1"><b>${esc(c.name)}</b><span class="mono">Send →</span></div></a>`).join('') || '<p class="empty">No customers to message.</p>';
    $$('[data-sent]').forEach((a) => (a.onclick = () => { a.style.opacity = 0.45; a.querySelector('.mono').textContent = 'Sent ✓'; }));
  };
}
async function customer(phone) {
  const c = await api(`/api/customers/${encodeURIComponent(phone)}`);
  view.innerHTML = `
    <h1>${esc(c.name || 'Customer')}</h1>
    <p class="kicker"><a href="tel:+91${esc(c.phone)}">${esc(c.phone)}</a>${c.since ? ` · customer since ${fmtDate(c.since)}` : ''}${c.portal ? ' · uses the customer app' : ''}</p>
    <div class="tiles">
      <div class="tile"><div class="k">Orders</div><div class="v">${c.orders.length}</div></div>
      <div class="tile"><div class="k">Billed</div><div class="v">${rupees(c.billedPaise)}</div></div>
      <div class="tile ${c.duePaise ? 'pink' : ''}"><div class="k">Due</div><div class="v">${rupees(c.duePaise)}</div></div>
      <div class="tile"><div class="k">Rating</div><div class="v">${c.rating ? `${c.rating.toFixed(1)}★` : '—'}</div></div>
    </div>
    ${c.addresses.length ? `<h2>Addresses</h2><div class="card">${c.addresses.map((a) => `<div class="kv"><span>${esc(a)}</span><a class="link" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(a)}" target="_blank" rel="noopener">Map</a></div>`).join('')}</div>` : ''}
    <p class="mono muted" style="font-size:12px">${c.promos ? 'Happy to get offers on WhatsApp' : 'Turned off offers'}</p>
    <div class="row" style="margin:6px 0 4px"><a class="btn wa" href="https://wa.me/91${esc(c.phone)}" target="_blank" rel="noopener">WhatsApp</a><a class="btn" href="#/new" id="billThem">New bill</a></div>
    <h2>Orders</h2>
    <div class="list">${c.orders.map((o) => `<a class="o" href="#/order/${o._id}"><div class="l1"><span><span class="no">${esc(o.orderNo)}</span> · ${fmtDate(o.createdAt)}</span><span class="pill ${o.status}">${STATUS[o.status]}</span></div>
      <div class="l2"><span>${pieces(o)} pcs · ${rupees(o.totalPaise)}${o.feedback?.rating ? ` · <b style="color:var(--pink)">${'★'.repeat(o.feedback.rating)}</b>` : ''}</span>${o.balancePaise > 0 && o.status !== 'cancelled' ? `<span class="bal">${rupees(o.balancePaise)} due</span>` : ''}</div></a>`).join('') || '<p class="empty">No orders yet.</p>'}</div>`;
  $('#billThem').onclick = () => { state.draft = { ...blankDraft(), name: c.name || '', phone: c.phone, address: c.addresses[0] || '' }; };
}

// ---------- owner: connect WhatsApp, payments and SMS (no Render, no code) ----------
const META = 'https://developers.facebook.com/apps';
async function setup() {
  const v = await api('/api/setup');
  const k = v.keys;
  const field = (name, label, hint, secret) => `<div class="field"><label for="k_${name}">${label}${k[name].set ? ` <span style="color:var(--ok)">· saved ${esc(k[name].value)}</span>` : ''}</label>
    <input id="k_${name}" data-key="${name}" type="${secret ? 'password' : 'text'}" autocomplete="off" spellcheck="false" placeholder="${k[name].set ? 'Leave empty to keep it' : esc(hint)}" ${k[name].source === 'render' ? 'disabled' : ''}></div>`;
  const status = (on, text) => `<span class="pill ${on ? 'delivered' : ''}" style="float:right">${on ? 'ON' : text}</span>`;
  const steps = (list) => `<ol class="steps">${list.map((x) => `<li>${x}</li>`).join('')}</ol>`;
  view.innerHTML = `
    <h1>connect <b class="p">apps</b></h1>
    <p class="kicker">WhatsApp messages, login codes and online payments · about 1 hour, once</p>

    <h2>1 · WhatsApp ${status(v.config.whatsapp, 'Off')}</h2>
    <div class="card">
      <details ${v.config.whatsapp ? '' : 'open'}><summary class="mono" style="cursor:pointer;font-size:13px"><b>How to get these (step by step)</b></summary>
      ${steps([
        'Get a <b>new SIM number</b> that is not used on the WhatsApp app. This becomes the shop\'s official WhatsApp sender.',
        'Open <a href="https://business.facebook.com" target="_blank" rel="noopener">business.facebook.com</a> and create a business portfolio called “Washbae”.',
        `Open <a href="${META}" target="_blank" rel="noopener">developers.facebook.com/apps</a> → <b>Create app</b> → type <b>Business</b> → add the <b>WhatsApp</b> product.`,
        'WhatsApp → <b>API Setup</b> → <b>Add phone number</b>, verify the new SIM by SMS, display name “Washbae”. Copy the <b>Phone number ID</b> and the <b>WhatsApp Business Account ID</b> shown there.',
        'Business settings → Users → <b>System users</b> → Add (Admin) → <b>Generate new token</b> for your app, expiry <b>Never</b>, tick <i>whatsapp_business_messaging</i> and <i>whatsapp_business_management</i>. Copy the token.',
        'In WhatsApp Manager → Payment settings, add a card (Meta charges a small fee per message).',
        'Paste the three values below, tap <b>Save</b>, then <b>Send test</b> and <b>Create message templates</b>.',
      ])}</details>
      ${field('WA_TOKEN', 'Access token (permanent)', 'EAAG…', true)}
      <div class="row">${field('WA_PHONE_ID', 'Phone number ID', '1234567890…')}${field('WA_BUSINESS_ID', 'WhatsApp Business Account ID', '1098765432…')}</div>
      <button class="btn primary block" data-save="WA_TOKEN,WA_PHONE_ID,WA_BUSINESS_ID">Save WhatsApp</button>
      ${v.config.whatsapp ? `
      <div class="row" style="margin-top:12px"><input id="testPhone" type="tel" inputmode="numeric" maxlength="14" placeholder="Your mobile, for a test" aria-label="Mobile for test message"><button class="btn" id="waTest" style="flex:none">Send test</button></div>` : ''}
      ${v.config.templatesManaged ? `
      <h2 style="margin-top:18px">Message templates</h2>
      <p class="mono muted" style="font-size:12px;margin:0 0 10px">Meta must approve each message once. Tap create, then check back in a few hours.</p>
      <div id="tpl" class="mono" style="font-size:12px"></div>
      <div class="row" style="margin-top:10px"><button class="btn black" id="tplCreate">Create message templates</button><button class="btn" id="tplCheck">Check approval</button></div>` : ''}
    </div>

    <h2>2 · Online payments ${status(v.config.payments, 'Off')}</h2>
    <div class="card">
      <details ${v.config.payments ? '' : 'open'}><summary class="mono" style="cursor:pointer;font-size:13px"><b>How to get these (step by step)</b></summary>
      ${steps([
        'Sign up at <a href="https://dashboard.razorpay.com/signup" target="_blank" rel="noopener">razorpay.com</a> with the shop\'s details. Test mode works at once; real payments start after KYC (PAN, bank account, business proof).',
        'Razorpay dashboard → Account &amp; Settings → <b>API Keys</b> → <b>Generate key</b>. Paste the Key ID and Key Secret below and tap <b>Save</b>.',
        'Tap <b>Make webhook secret</b> below. In Razorpay → <b>Webhooks</b> → <b>Add new webhook</b>, paste the URL and the secret shown here and tick the event <b>payment_link.paid</b>.',
        'Tap <b>Test keys</b>. Then open any unpaid bill link and try <b>Pay online</b>.',
      ])}</details>
      <div class="row">${field('RAZORPAY_KEY_ID', 'Key ID', 'rzp_test_…')}${field('RAZORPAY_KEY_SECRET', 'Key Secret', '••••', true)}</div>
      <button class="btn primary block" data-save="RAZORPAY_KEY_ID,RAZORPAY_KEY_SECRET">Save Razorpay</button>
      <div class="kv" style="margin-top:14px"><span>Webhook URL</span><button class="link" data-copy="${esc(v.webhookUrl)}">Copy</button></div>
      <p class="mono" style="font-size:12px;word-break:break-all;margin:0">${esc(v.webhookUrl)}</p>
      <div class="kv" style="margin-top:8px"><span>Webhook secret ${k.RAZORPAY_WEBHOOK_SECRET.set ? '<b style="color:var(--ok)">· saved</b>' : ''}</span><button class="link" id="mkSecret">${k.RAZORPAY_WEBHOOK_SECRET.set ? 'Make a new one' : 'Make webhook secret'}</button></div>
      <p class="mono" id="secretOut" style="font-size:12px;word-break:break-all;margin:0"></p>
      ${v.config.payments ? '<button class="btn block" id="rzpTest" style="margin-top:12px">Test keys</button>' : ''}
    </div>

    <h2>3 · SMS login codes <span class="muted">(optional)</span> ${status(v.config.sms, 'Off')}</h2>
    <div class="card">
      <p class="mono muted" style="font-size:12px;margin:0 0 10px">Not needed if WhatsApp is on: login codes go by WhatsApp. SMS is a backup. It needs MSG91 plus DLT registration (TRAI rule), which takes a few days.</p>
      <div class="row">${field('MSG91_AUTH_KEY', 'MSG91 auth key', '••••', true)}${field('MSG91_OTP_TEMPLATE_ID', 'OTP template ID', '64f…')}</div>
      <button class="btn block" data-save="MSG91_AUTH_KEY,MSG91_OTP_TEMPLATE_ID">Save SMS</button>
    </div>
    <p class="mono muted" style="font-size:11px">Keys are stored on the shop's server and never shown again in full. Customer login codes switch on by themselves once WhatsApp or SMS is on.</p>`;

  $$('[data-save]').forEach((b) => (b.onclick = () => act(async () => {
    const body = {};
    b.dataset.save.split(',').forEach((name) => { const v2 = $(`#k_${name}`).value.trim(); if (v2) body[name] = v2; });
    if (!Object.keys(body).length) throw new Error('Paste at least one value first');
    await api('/api/setup', { method: 'PATCH', body });
    toast('Saved');
    await loadSession();
    await setup();
  })));
  $$('[data-copy]').forEach((b) => (b.onclick = () => act(async () => { await navigator.clipboard.writeText(b.dataset.copy); toast('Copied'); })));
  $('#mkSecret').onclick = () => act(async () => {
    if (k.RAZORPAY_WEBHOOK_SECRET.set && !confirm('Make a new secret? You must paste the new one into Razorpay again.')) return;
    const r = await api('/api/setup', { method: 'PATCH', body: { generateWebhookSecret: true } });
    $('#secretOut').innerHTML = `${esc(r.newWebhookSecret)} <button class="link" id="cpSecret">Copy</button><br><span style="color:var(--warn)">Paste this into Razorpay now. It won't be shown again.</span>`;
    $('#cpSecret').onclick = () => act(async () => { await navigator.clipboard.writeText(r.newWebhookSecret); toast('Copied'); });
  });
  $('#waTest') && ($('#waTest').onclick = () => act(async () => {
    await api('/api/setup/whatsapp/test', { method: 'POST', body: { phone: $('#testPhone').value } });
    toast('Test sent. Check WhatsApp on that phone.');
  }));
  $('#rzpTest') && ($('#rzpTest').onclick = () => act(async () => {
    const r = await api('/api/setup/razorpay/test', { method: 'POST' });
    toast(`Razorpay keys work (${r.mode} mode)`);
  }));
  const STATUS = { APPROVED: ['Approved', 'var(--ok)'], PENDING: ['Waiting for Meta', 'var(--muted)'], REJECTED: ['Rejected', 'var(--warn)'], MISSING: ['Not created', 'var(--muted)'] };
  const drawTpl = (list) => {
    $('#tpl').innerHTML = list.map((t) => { const [label, color] = STATUS[t.status] || [t.status, 'var(--muted)']; return `<div class="kv"><span>${esc(t.name)}${t.reason && t.reason !== 'NONE' ? `<br><small>${esc(t.reason)}</small>` : ''}</span><b style="color:${color}">${label}</b></div>`; }).join('');
  };
  if ($('#tpl')) {
    api('/api/setup/whatsapp/templates').then(drawTpl).catch((e) => { $('#tpl').textContent = e.message; });
    $('#tplCheck').onclick = () => act(async () => drawTpl(await api('/api/setup/whatsapp/templates')));
    $('#tplCreate').onclick = () => act(async () => {
      const r = await api('/api/setup/whatsapp/templates', { method: 'POST' });
      const bad = r.filter((x) => !x.ok);
      toast(bad.length ? `${bad.length} failed: ${bad[0].error}` : 'Templates sent to Meta for approval');
      drawTpl(await api('/api/setup/whatsapp/templates'));
    });
  }
}

// ---------- owner: price list ----------
async function prices() {
  const all = await api('/api/prices?all=1');
  const groups = [...new Set(all.map((p) => p.group))];
  view.innerHTML = `
    <h1>price <b class="p">list</b></h1>
    <p class="kicker">Changes apply to new bills only</p>
    ${groups.map((g) => `<h2>${esc(g)}</h2><div class="card" style="padding:4px 14px">
      <div class="prow" style="padding-bottom:4px"><span class="mono muted" style="font-size:11px">ITEM</span><span class="mono muted" style="font-size:11px">PRICE ₹</span><span class="mono muted" style="font-size:11px">DAYS</span><span class="mono muted" style="font-size:11px">ON</span></div>
      ${all.filter((p) => p.group === g).map((p) => `
        <div class="prow ${p.active ? '' : 'off'}" data-id="${p._id}">
          <div class="nm"><b>${esc(p.name)}</b></div>
          <input type="text" inputmode="decimal" data-f="price" value="${p.pricePaise / 100}" aria-label="Price of ${esc(p.name)}">
          <input type="number" min="0" max="30" data-f="days" value="${p.days}" aria-label="Days for ${esc(p.name)}">
          <button type="button" class="sw ${p.active ? 'on' : ''}" data-f="active" aria-label="Show ${esc(p.name)} on bills"></button>
        </div>`).join('')}
    </div>`).join('')}
    <h2>Add an item</h2>
    <form class="card" id="add">
      <div class="row"><div class="field"><label for="ng">Service</label><input id="ng" type="text" list="glist" required placeholder="Wash & Iron"><datalist id="glist">${groups.map((g) => `<option value="${esc(g)}">`).join('')}</datalist></div>
        <div class="field"><label for="nn">Item</label><input id="nn" type="text" required placeholder="Kurta"></div></div>
      <div class="row"><div class="field"><label for="np">Price ₹</label><input id="np" type="text" inputmode="decimal" required></div>
        <div class="field"><label for="nd">Days</label><input id="nd" type="number" min="0" max="30" value="2" required></div></div>
      <button class="btn primary block">Add to price list</button>
    </form>`;
  const save = (row, body) => act(async () => {
    await api(`/api/prices/${row.dataset.id}`, { method: 'PATCH', body });
    state.prices = null;
    toast('Saved');
  });
  $$('.prow[data-id] input').forEach((inp) => (inp.onchange = () => save(inp.closest('.prow'), { [inp.dataset.f]: inp.value.trim() })));
  $$('.prow[data-id] .sw').forEach((b) => (b.onclick = async () => {
    const row = b.closest('.prow');
    const on = !b.classList.contains('on');
    await save(row, { active: on });
    b.classList.toggle('on', on);
    row.classList.toggle('off', !on);
  }));
  $('#add').onsubmit = (e) => {
    e.preventDefault();
    act(async () => {
      await api('/api/prices', { method: 'POST', body: { group: $('#ng').value, name: $('#nn').value, price: $('#np').value.trim(), days: Number($('#nd').value) } });
      state.prices = null;
      toast('Item added');
      await prices();
    });
  };
}

// ---------- owner: staff ----------
async function staff() {
  const team = await api('/api/staff');
  view.innerHTML = `
    <h1>your <b class="p">team</b></h1>
    <p class="kicker">Each person logs in with their own PIN</p>
    <div class="card" style="padding:4px 14px">${team.map((u) => `
      <div class="srow ${u.active ? '' : 'off'}">
        <div class="nm"><b>${esc(u.name)}</b><span class="mono muted">${u.role === 'owner' ? 'Owner' : 'Staff'}${u.builtIn ? ' · PIN set in Render' : ''}</span></div>
        ${u.role === 'owner' ? '' : `
        <span class="mini"><button type="button" class="sw ${u.canDiscount ? 'on' : ''}" data-disc="${u._id}" aria-label="Allow discounts for ${esc(u.name)}"></button>Discount</span>
        <span class="mini"><button type="button" class="sw ${u.active ? 'on' : ''}" data-active="${u._id}" aria-label="${esc(u.name)} can log in"></button>Active</span>
        ${u.builtIn ? '' : `<button class="link" data-pin="${u._id}">New PIN</button>`}`}
      </div>`).join('')}</div>
    <h2>Add staff</h2>
    <form class="card" id="add">
      <div class="row"><div class="field"><label for="sn">Name</label><input id="sn" type="text" maxlength="40" required></div>
        <div class="field"><label for="sp">PIN (4–8 digits)</label><input id="sp" type="password" inputmode="numeric" maxlength="8" required autocomplete="new-password"></div></div>
      <label class="mini" style="margin-bottom:12px"><input id="sd" type="checkbox"> Can give discounts</label>
      <button class="btn primary block">Add staff member</button>
    </form>`;
  const patch = (id, body, msg) => act(async () => { await api(`/api/staff/${id}`, { method: 'PATCH', body }); toast(msg); await staff(); });
  $$('[data-disc]').forEach((b) => (b.onclick = () => patch(b.dataset.disc, { canDiscount: !b.classList.contains('on') }, 'Saved')));
  $$('[data-active]').forEach((b) => (b.onclick = () => patch(b.dataset.active, { active: !b.classList.contains('on') }, 'Saved')));
  $$('[data-pin]').forEach((b) => (b.onclick = () => {
    const pin = prompt('New PIN for this person (4–8 digits):');
    if (pin) patch(b.dataset.pin, { pin }, 'PIN changed');
  }));
  $('#add').onsubmit = (e) => {
    e.preventDefault();
    act(async () => {
      await api('/api/staff', { method: 'POST', body: { name: $('#sn').value, pin: $('#sp').value, canDiscount: $('#sd').checked } });
      toast('Staff member added');
      await staff();
    });
  };
}

// ---------- owner: shop settings ----------
async function settings() {
  const s = await api('/api/settings');
  const bookUrl = `${location.origin}/book`;
  view.innerHTML = `
    <h1>shop <b class="p">settings</b></h1>
    <p class="kicker">Printed on every bill</p>
    <form class="card" id="f">
      <div class="field"><label for="sname">Shop name</label><input id="sname" type="text" maxlength="60" value="${esc(s.shopName)}" required></div>
      <div class="field"><label for="saddr">Address</label><input id="saddr" type="text" maxlength="200" value="${esc(s.address)}"></div>
      <div class="row"><div class="field"><label for="sphone">Shop phone</label><input id="sphone" type="tel" maxlength="20" value="${esc(s.phone)}"></div>
        <div class="field"><label for="supi">UPI ID</label><input id="supi" type="text" maxlength="60" placeholder="washbae@okaxis" value="${esc(s.upiId)}"></div></div>
      <div class="field"><label for="sgstin">GSTIN (leave empty if not registered)</label><input id="sgstin" type="text" maxlength="15" value="${esc(s.gstin)}" style="text-transform:uppercase"></div>
      <div class="row"><div class="field"><label for="srate">GST rate</label><select id="srate">${[0, 5, 12, 18].map((r) => `<option value="${r}" ${r === s.gstRate ? 'selected' : ''}>${r ? `${r}%` : 'No GST'}</option>`).join('')}</select></div>
        <div class="field"><label for="sincl">Prices</label><select id="sincl"><option value="1" ${s.gstInclusive !== false ? 'selected' : ''}>Include GST</option><option value="0" ${s.gstInclusive === false ? 'selected' : ''}>GST added on top</option></select></div></div>
      <div class="field"><label for="salert">Alert numbers (WhatsApp, up to 3, comma separated)</label><input id="salert" type="text" inputmode="tel" maxlength="60" placeholder="98429 27474" value="${esc((s.alertPhones || []).join(', '))}"></div>
      <p class="mono muted" style="font-size:11px;margin:-6px 0 12px">These numbers get a WhatsApp alert for every new pickup booking, bill and online payment.</p>
      <div class="field"><label for="smach">Machines (comma separated, for usage tracking)</label><input id="smach" type="text" maxlength="400" placeholder="Washer 1, Washer 2, Dry clean machine" value="${esc((s.machines || []).join(', '))}"></div>
      <div class="field"><label for="sfoot">Bill footer</label><input id="sfoot" type="text" maxlength="200" value="${esc(s.billFooter)}"></div>
      <button class="btn primary block">Save settings</button>
    </form>
    <h2>Automation &amp; payments</h2>
    <div class="card" id="integ"><p class="mono muted" style="margin:0;font-size:13px">Checking…</p></div>
    <h2>Customer links</h2>
    <div class="card">
      <p class="mono" style="margin:0 0 10px;font-size:13px;word-break:break-all">${esc(bookUrl)}</p>
      <p class="mono muted" style="margin:0 0 10px;font-size:12px">Customers log in at ${esc(location.origin)}/my with their mobile and any bill number.</p>
      <div class="row"><button class="btn" id="copyBook">Copy link</button><a class="btn wa" href="https://wa.me/?text=${encodeURIComponent(`Book a free laundry pickup from ${s.shopName}: ${bookUrl}`)}" target="_blank" rel="noopener">Share on WhatsApp</a></div>
    </div>`;
  $('#copyBook').onclick = () => act(async () => { await navigator.clipboard.writeText(bookUrl); toast('Link copied'); });
  drawIntegrations(s);
  $('#f').onsubmit = (e) => {
    e.preventDefault();
    act(async () => {
      state.shop = await api('/api/settings', { method: 'PATCH', body: {
        shopName: $('#sname').value, address: $('#saddr').value, phone: $('#sphone').value, upiId: $('#supi').value,
        gstin: $('#sgstin').value, gstRate: Number($('#srate').value), gstInclusive: $('#sincl').value === '1', billFooter: $('#sfoot').value, machines: $('#smach').value, alertPhones: $('#salert').value,
      } });
      state.prices = null;
      toast('Settings saved');
    });
  };
}

const KIND = { order_received: 'Bill', processing: 'In process', order_ready: 'Ready', out_for_delivery: 'Out for delivery', payment_receipt: 'Receipt',
  payment_reminder: 'Reminder', feedback_request: 'Rating request', pickup_confirmed: 'Pickup booked', shop_alert: 'Shop alert', order_delayed: 'Running late' };
async function drawIntegrations(s) {
  const n = await api('/api/notices').catch(() => null);
  const box = $('#integ');
  if (!n || !box) return;
  const i = n.integrations;
  const row = (on, name, off) => `<div class="kv"><span>${name}</span><b style="color:${on ? 'var(--ok)' : 'var(--muted)'}">${on ? 'ON' : off}</b></div>`;
  box.innerHTML = `
    ${row(i.whatsapp, 'Automatic WhatsApp messages', 'Not set up')}
    ${row(n.otp, `Customer login codes${n.otp ? (i.whatsapp ? ' (WhatsApp)' : ' (SMS)') : ''}`, 'Not set up')}
    ${row(i.payments, 'Online payments (Razorpay)', 'Not set up')}
    ${i.payments && !i.webhook ? '<p class="mono" style="font-size:12px;color:var(--warn);margin:6px 0 0">Add the Razorpay webhook secret so payments are recorded even if the customer closes the page.</p>' : ''}
    ${i.whatsapp ? `<label class="mini" style="margin:12px 0 4px"><input type="checkbox" id="autoWa" ${s.autoWhatsApp !== false ? 'checked' : ''}> Send messages automatically</label>` : ''}
    <p class="mono muted" style="font-size:11px;margin:10px 0 0">${i.whatsapp && i.payments && n.otp ? 'All set.' : 'Until these are on, the one-tap WhatsApp buttons and UPI links work as before.'}</p>
    <a class="btn black block" href="#/setup" style="margin-top:10px">Connect WhatsApp &amp; payments</a>
    ${n.recent.length ? `<h2 style="margin-top:16px">Recent messages</h2>${n.recent.map((m) => `<div class="kv"><span>${fmtTime(m.at)} · ${esc(KIND[m.kind] || m.kind)} · ${esc(m.phone)}${m.ok ? '' : `<br><small style="color:var(--warn)">${esc(m.error || 'Failed')}</small>`}</span><b style="color:${m.ok ? 'var(--ok)' : 'var(--warn)'}">${m.ok ? 'Sent' : 'Failed'}</b></div>`).join('')}` : ''}`;
  $('#autoWa') && ($('#autoWa').onchange = (e) => act(async () => {
    state.shop = await api('/api/settings', { method: 'PATCH', body: { autoWhatsApp: e.target.checked } });
    toast(e.target.checked ? 'Automatic messages on' : 'Automatic messages off');
  }));
}

// ---------- more ----------
// ---------- install as an app ----------
let installEvt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
function installCard() {
  if (installed()) return '';
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  return `<div class="card install" style="margin-bottom:12px"><b>Install Washbae as an app</b>
    <p class="mono muted" style="font-size:12px;margin:6px 0 10px">Opens full screen from the home screen or desktop, like a store app.</p>
    ${installEvt ? '<button class="btn primary block" id="installBtn">Install app</button>'
      : `<p class="mono" style="font-size:12px;margin:0">${ios ? 'iPhone: tap Share, then “Add to Home Screen”.' : 'Android or laptop: open the browser menu (⋮) and choose “Install app”.'}</p>`}</div>`;
}

function more() {
  const items = isOwner()
    ? [['setup', 'Connect WhatsApp & payments', 'Automatic messages, login codes, online payments'], ['facility', 'Facility board', 'Orders by station: washing, ironing, packing'], ['dues', 'Pending dues', 'Who owes money, with WhatsApp reminders'],
      ['analytics', 'Week & month analytics', 'Trends, services, staff performance, machines, ratings'],
      ['customers', 'Customers', 'Customer list, history, WhatsApp offers'],
      ['reports', 'Reports & exports', 'Daily collections, staff cash, Tally CSV'], ['prices', 'Price list', 'Prices and ready-by days'],
      ['staff', 'Staff', 'Add staff, PINs, discount permission'], ['settings', 'Shop settings', 'GST, UPI, bill details, booking link']]
    : [['dues', 'Pending dues', 'Who owes money, with WhatsApp reminders'], ['facility', 'Facility board', 'Orders by station']];
  view.innerHTML = `
    <h1>more <b class="p">tools</b></h1>
    <p class="kicker">Logged in as ${esc(state.user.name)}</p>
    ${installCard()}
    <div class="list">${items.map(([k, t, d]) => `<a class="o" href="#/${k}"><div class="l1"><b>${t}</b><span>→</span></div><div class="l2"><span>${d}</span></div></a>`).join('')}
      <a class="o" href="/my" target="_blank" rel="noopener"><div class="l1"><b>Customer account page</b><span>↗</span></div><div class="l2"><span>Customers track orders, pay, rate and book</span></div></a>
      <a class="o" href="/book" target="_blank" rel="noopener"><div class="l1"><b>Customer booking page</b><span>↗</span></div><div class="l2"><span>What customers see when they book a pickup</span></div></a>
    </div>`;
  $('#installBtn') && ($('#installBtn').onclick = async () => { installEvt.prompt(); await installEvt.userChoice.catch(() => {}); installEvt = null; more(); });
}

// ---------- start ----------
async function loadSession() {
  const s = await api('/api/session');
  state.user = s.user;
  state.shop = s.shop || {};
  state.prices = null;
}
(async () => {
  try { await loadSession(); } catch { /* stay logged out */ }
  route();
})();
