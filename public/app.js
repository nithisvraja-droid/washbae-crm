// Washbae CRM front end: a hash-routed app with no build step.
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const view = $('#view');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const rupees = (p) => ((p || 0) < 0 ? '−₹' : '₹') + (Math.abs(p || 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });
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
const STAGES = [['washing', 'Washing'], ['drycleaning', 'Dry clean'], ['drying', 'Drying'], ['ironing', 'Ironing'], ['packing', 'Packing'], ['shelf', 'Shelf']];
const STAGE_NAME = { received: 'Received', washing: 'Washing', drycleaning: 'Dry clean', drying: 'Drying', ironing: 'Ironing', packing: 'Packing', shelf: 'On shelf' };
const MODES = ['cash', 'upi', 'card'];
const blankDraft = () => ({ email: '', link: '', lang: '', photos: [], gstin: '', name: '', phone: '', adv: '', mode: 'cash', discount: '', address: '', notes: '', verified: false });

const state = {
  user: null, shop: {}, prices: null, group: null, cart: new Map(), draft: blankDraft(), fromJob: null,
  list: { view: 'active', q: '' }, banner: null, busy: false,
  branch: null, allowed: [], branches: [{ code: 'erode', name: 'Erode', bill: 'WB' }, { code: 'tiruppur', name: 'Tiruppur', bill: 'WT' }],
};
const branchName = (code) => (code === 'all' ? 'Both branches' : state.branches.find((b) => b.code === code)?.name || '');
const allBranches = () => state.branch === 'all';
const inBoth = (doc) => (allBranches() ? ` · ${branchName(doc.branch || 'erode')}` : ''); // names the branch when both are on screen
const isOwner = () => state.user?.role === 'owner';
const logoSrc = () => (state.shop.logoV > 1 ? `/logo?v=${state.shop.logoV}` : /^washbae\b/i.test(state.shop.shopName || 'Washbae') ? '/brand/washbae-wordmark.png' : '');
// Small device storage helper: never throws (private mode, full storage).
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);

// Bumped on every page change. Data a page asked for after the user has already moved on is
// dropped, so a slow screen (the dashboard on a busy day) can't draw over the one now open.
let pageSeq = 0;
const stale = () => new Promise(() => {});

async function api(path, { method = 'GET', body, branch } = {}) {
  const seq = pageSeq;
  const leftPage = () => method === 'GET' && seq !== pageSeq;
  let res;
  try {
    res = await fetch(path, {
      method, credentials: 'same-origin',
      // Says which branch this screen shows, so two tabs, or a bill saved offline, can never land in the wrong one.
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(branch || state.branch ? { 'X-Branch': branch || state.branch } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    if (leftPage()) return stale();
    const err = new Error('No internet connection. Check the Wi-Fi or mobile data.');
    err.offline = true;
    throw err;
  }
  const data = await res.json().catch(() => ({}));
  if (leftPage()) return stale();
  if (data.denied === 'branch' && !branch) { // the owner moved this person to another branch
    state.branch = null;
    location.reload();
    return stale();
  }
  if (res.status === 401 && !path.startsWith('/api/login')) {
    state.user = null;
    state.branch = null;
    location.hash = '#/login';
    throw new Error('Please log in again');
  }
  if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong'), { status: res.status, branch: data.branch });
  return data;
}
// Files are plain links: they need the branch in the address.
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a[href^="/api/"]');
  if (!a || !state.branch) return;
  const u = new URL(a.href);
  u.searchParams.set('branch', state.branch);
  a.href = u.pathname + u.search;
}, true);

let toastTimer;
function toast(msg, err = false) {
  document.querySelector('.toast')?.remove();
  const t = Object.assign(document.createElement('div'), { className: `toast${err ? ' err' : ''}`, textContent: msg });
  document.body.append(t);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), 2800);
}
// One press at a time, per page. A page left while it was still loading never finishes (see stale), so the
// lock belongs to the page it was taken on: otherwise every button would stay dead until a reload.
let actLock = null;
async function act(fn) {
  if (actLock?.page === pageSeq) return;
  const mine = { page: pageSeq };
  actLock = mine;
  try { await fn(); } catch (e) { toast(e.message, true); } finally { if (actLock === mine) actLock = null; }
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
  camera: SVG('<path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.5"/>'),
  golive: SVG('<path d="M5 19c1-3 2-4 4-5M9 14l-2-2c1-5 5-9 12-9 0 7-4 11-9 12z"/><circle cx="14.5" cy="8.5" r="1.5"/>'),
  expenses: SVG('<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18M7 15h4"/>'),
  system: SVG('<path d="M3 12h4l3-7 4 14 3-7h4"/>'),
  activity: SVG('<path d="M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7z"/><path d="M9 12l2 2 4-4"/>'),
  issues: SVG('<circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16.5v.5"/>'),
  reconcile: SVG('<path d="M9 11l3 3 8-8"/><path d="M20 12v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9"/>'),
  cashbook: SVG('<path d="M4 5h13a3 3 0 0 1 3 3v11H7a3 3 0 0 1-3-3z"/><path d="M4 5v11M15 12h5"/>'),
  suppliers: SVG('<path d="M3 7h11v9H3zM14 10h4l3 3v3h-7"/><circle cx="7" cy="18" r="1.6"/><circle cx="17" cy="18" r="1.6"/>'),
  stock: SVG('<path d="M12 3 3 7.5l9 4.5 9-4.5z"/><path d="M3 12l9 4.5 9-4.5M3 16.5 12 21l9-4.5"/>'),
  books: SVG('<path d="M5 4h10a4 4 0 0 1 4 4v12H9a4 4 0 0 1-4-4z"/><path d="M9 9h6M9 13h6"/>'),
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
  const sel = $('#brsel');
  sel.innerHTML = state.allowed.map((c) => `<option value="${c}" ${c === state.branch ? 'selected' : ''}>${c === 'all' ? 'Both' : esc(branchName(c))}</option>`).join('');
  sel.disabled = state.allowed.length < 2;
  sel.parentElement.classList.toggle('one', state.allowed.length < 2);
  sel.parentElement.classList.toggle('hidden', !state.allowed.length);
  $('#role').textContent = state.user.name;
  $('#role').dataset.initials = state.user.name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
  const here = location.hash.split('/')[1] || 'new';
  const alias = { order: 'orders', customer: 'customers' };
  const cur = alias[here] || here;
  // [key, label, where]: 'both' = phone tab bar + sidebar, 'x' = sidebar only, 'm' = phone only; strings starting with '#' are sidebar section titles
  const menu = isOwner()
    ? ['#Operations', ['dashboard', 'Today', 'both'], ['new', 'New bill', 'both'], ['orders', 'Orders', 'both'], ['tasks', 'Tasks', 'both'], ['facility', 'Facility', 'x'],
      '#Customers & money', ['customers', 'Customers', 'x'], ['dues', 'Dues', 'x'], '#Insights', ['analytics', 'Analytics', 'x'], ['reports', 'Reports', 'x'],
      '#Accounts', ['expenses', 'Expenses', 'x'], ['cashbook', 'Cash & bank', 'x'], ['reconcile', 'Payments check', 'x'], ['suppliers', 'Suppliers', 'x'], ['stock', 'Stock', 'x'], ['books', 'Books & GST', 'x'],
      '#Admin', ['golive', 'Go live', 'x'], ['prices', 'Prices', 'x'], ['staff', 'Staff', 'x'], ['settings', 'Settings', 'x'], ['setup', 'Connect apps', 'x'], ['system', 'System health', 'x'], ['activity', 'Activity log', 'x'], ['issues', 'Customer issues', 'x'], ['more', 'More', 'm']]
    : ['#Operations', ['new', 'New bill', 'both'], ['orders', 'Orders', 'both'], ['tasks', 'Tasks', 'both'], ['facility', 'Facility', 'both'], ['dues', 'Dues', 'x'],
      '#Shop', ['expenses', 'Expenses', 'x'], ['stock', 'Stock', 'x'], ['issues', 'Customer issues', 'x'], ['more', 'More', 'm']];
  const phoneKeys = menu.filter((m) => Array.isArray(m) && m[2] !== 'x').map((m) => m[0]);
  const phoneCur = phoneKeys.includes(cur) ? cur : 'more';
  const initials = $('#role').dataset.initials;
  $('#nav').innerHTML = `<a class="sbrand" href="#/${isOwner() ? 'dashboard' : 'new'}"><img src="${logoSrc() || '/brand/washbae-wordmark.png'}" alt="${esc(state.shop.shopName || 'Washbae')}"></a>
    <div class="sshop"><b>${esc(state.shop.shopName || 'Washbae')}</b><span>${esc(state.branch ? (allBranches() ? 'Both branches' : `${branchName(state.branch)} branch`) : 'Laundry & dry clean')}</span></div>`
    + menu.map((m) => {
      if (typeof m === 'string') return `<div class="sect">${m.slice(1)}</div>`;
      const [k, t, where] = m;
      const on = where === 'x' ? cur === k : where === 'm' ? phoneCur === k : (cur === k);
      return `<a href="#/${k}" class="${on ? 'on' : ''} ${where === 'x' ? 'x' : where === 'm' ? 'm' : ''}">${ICON[k] || ''}<span>${t}</span></a>`;
    }).join('')
    + `<div class="sfoot"><span class="av">${esc(initials)}</span><span><b>${esc(state.user.name)}</b><small>${isOwner() ? 'Owner' : 'Staff'}${state.user.twoStep ? ' · 2-step on' : ''}</small></span></div>`;
  $('#bell').classList.toggle('hidden', !isOwner());
  $('#today').textContent = new Date().toLocaleDateString('en-IN', { ...IST, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  if (isOwner() && !state.bellAt || Date.now() - (state.bellAt || 0) > 120000) {
    state.bellAt = Date.now();
    if (isOwner()) api('/api/dashboard').then((d) => {
      const n = (d.latePickups?.length || 0) + (d.uncollected?.length || 0) + (d.openIssues || 0) + (d.overdue?.length || 0);
      $('#bellN').textContent = n > 99 ? '99+' : String(n);
      $('#bellN').classList.toggle('hidden', !n);
    }).catch(() => {});
  }
}
/** Shows another branch. Prices and garment lists differ, so a bill being written cannot come along. */
async function switchBranch(code) {
  if (state.cart.size && !confirm(`Leave the bill you are writing and open ${branchName(code)}?`)) return shell();
  await api('/api/branch', { method: 'POST', body: { branch: code } });
  state.branch = code;
  state.cart.clear(); state.draft = blankDraft(); state.fromJob = null; state.bellAt = 0; lookupFor = '';
  store.set('wb-branch', code);
  await loadSession();
}
$('#brsel').onchange = (e) => act(async () => {
  await switchBranch(e.target.value);
  // One bill or customer belongs to the branch that was open: go to the list instead.
  if (/^#\/(order|customer)\//.test(location.hash)) location.hash = location.hash.startsWith('#/order') ? '#/orders' : '#/customers'; else await route();
}).finally(() => { if (state.user) shell(); });
// Search from anywhere: bill number, customer name or phone. Press / to jump to it.
$('#gsearch').onsubmit = (e) => {
  e.preventDefault();
  const q = $('#gq').value.trim();
  if (!q) return;
  state.list.q = q;
  state.list.view = 'all';
  $('#gq').blur();
  if (location.hash === '#/orders') orders(); else location.hash = '#/orders';
};
document.addEventListener('keydown', (e) => {
  if (e.key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) && state.user) { e.preventDefault(); $('#gq').focus(); }
});
// Light / dark switch (the saved choice is applied early by theme.js).
function syncThemeBtn() {
  const dark = window.wbTheme?.get() === 'dark';
  const b = $('#themebtn');
  if (!b) return;
  b.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
  b.title = dark ? 'Light mode' : 'Dark mode';
}
$('#themebtn').onclick = () => { window.wbTheme?.toggle(); syncThemeBtn(); };
syncThemeBtn();

$('#logout').onclick = () => act(async () => {
  if (queue().length && !confirm(`${queue().length} bill(s) on this phone have not synced yet. They stay here and sync after the next login. Log out?`)) return;
  await api('/api/logout', { method: 'POST' });
  store.del('wb-session');
  state.user = null;
  state.branch = null;
  location.hash = '#/login';
});

const OWNER_ONLY = ['system', 'dashboard', 'reports', 'analytics', 'customers', 'customer', 'prices', 'staff', 'settings', 'setup', 'golive', 'cashbook', 'suppliers', 'books', 'reconcile', 'activity'];
async function route() {
  pageSeq++;
  const [, page, arg] = location.hash.split('/');
  if (!state.user && page !== 'login') return (location.hash = '#/login');
  if (state.user && (page === 'login' || !page)) return (location.hash = isOwner() ? '#/dashboard' : '#/new');
  if (!isOwner() && OWNER_ONLY.includes(page)) return (location.hash = '#/new');
  shell();
  window.scrollTo(0, 0);
  const pages = { login, new: () => newBill(arg), orders, order: () => order(arg), tasks, facility, dues, dashboard, reports, analytics, customers, customer: () => customer(arg), prices, staff, settings, setup, more, expenses, cashbook, suppliers, stock, books: () => books(arg), queued: () => queued(arg), system, racks, reconcile, activity, issues, golive };
  const one = ONE_BRANCH[page === 'books' && arg === 'setup' ? 'booksetup' : page];
  if (allBranches() && one) return pickBranch(one);
  try { await (pages[page] || newBill)(); } catch (e) {
    // A scanned tag or a link to the other branch's bill: go there if this person works there too.
    if (e.branch && state.allowed.includes(e.branch) && !state.cart.size) {
      try { await switchBranch(e.branch); toast(`Opened ${branchName(e.branch)}`); return route(); } catch { /* show the message below */ }
    }
    view.innerHTML = `<p class="empty">${esc(e.message)}</p>`;
  }
}
// Screens that only make sense for one branch: a drawer, a price list, a rack.
const ONE_BRANCH = { new: 'New bill', prices: 'Price list', cashbook: 'Cash and bank', stock: 'Stock', racks: 'Rack board', settings: 'Shop settings', golive: 'Go live', booksetup: 'Books setup' };
function pickBranch(title) {
  view.innerHTML = `<div class="phead"><div><h1>${title}</h1><p class="kicker">Each branch has its own. Which one?</p></div></div>
    <div class="row brpick">${state.branches.map((b) => `<button class="btn" type="button" data-b="${b.code}">${esc(b.name)}</button>`).join('')}</div>`;
  $$('.brpick button').forEach((x) => (x.onclick = () => act(async () => { await switchBranch(x.dataset.b); await route(); })));
}
window.addEventListener('hashchange', route);

// ---------- login ----------
function login() {
  // Remembers the last branch on this device; the first time, nothing is picked for them.
  let pick = state.branches.some((b) => b.code === store.get('wb-branch', '')) ? store.get('wb-branch', '') : '';
  view.innerHTML = `
    <div class="loginwrap"><section class="loginbrand">
      <img src="/brand/washbae-logo-light.png" alt="Washbae" class="lbl">
      <div><p class="lt">Shop management for ${esc(state.shop.shopName || 'Washbae')}</p>
      <ul><li>Counter billing with GST, receipts and WhatsApp bills</li><li>Facility stations, racks, pickups and deliveries</li><li>Payments, refunds, cash book and Tally export</li><li>Activity log of every change</li></ul></div>
      <small>${state.branches.map((b) => esc(b.name)).join(' and ')}</small>
    </section>
    <div class="login">
      ${logoSrc() ? `<img class="loginlogo" src="${logoSrc() === '/brand/washbae-wordmark.png' ? '/brand/washbae-logo.png' : logoSrc()}" alt="${esc(state.shop.shopName || 'Washbae')}">` : ''}
      <h1>Sign in</h1>
      <p class="kicker">Choose your branch and enter your PIN</p>
      <form class="card" id="f">
        <div class="field" role="group" aria-label="Branch"><label>Branch</label>${seg('lbr', state.branches.map((b) => [b.code, b.name]), pick)}</div>
        <div class="field"><label for="pin">PIN</label><input id="pin" class="pin" type="password" inputmode="numeric" autocomplete="current-password" maxlength="20" required></div>
        <p id="err" class="mono" style="color:var(--warn);font-size:13px;min-height:1em;margin:0 0 10px"></p>
        <button class="btn primary block">Log in</button>
      </form>
      <p class="mono muted" style="font-size:12px;text-align:center;margin:16px 0 0">Staff and owner login · each PIN is personal</p>
    </div></div>`;
  bindSeg('lbr', (b) => { pick = b; $('#err').textContent = ''; $('#pin').focus(); });
  if (pick) $('#pin').focus();
  $('#f').onsubmit = (e) => {
    e.preventDefault();
    $('#err').textContent = pick ? '' : 'Choose your branch: Erode or Tiruppur';
    if (!pick) return;
    act(async () => {
      state.branch = null;
      const r = await api('/api/login', { method: 'POST', body: { pin: $('#pin').value, branch: pick } }).catch((err) => { $('#err').textContent = err.message; throw err; });
      store.set('wb-branch', pick);
      if (r.need2fa) return twoStepLogin(r.ticket, pick);
      await loadSession();
      location.hash = isOwner() ? '#/dashboard' : '#/new';
    });
  };
}
// Second step: the 6-digit code from the authenticator app (or a backup code).
function twoStepLogin(ticket, branch) {
  $('#f').innerHTML = `
    <div class="field"><label for="otp">6-digit code from your authenticator app</label><input id="otp" class="pin" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="9" required></div>
    <p class="mono muted" style="font-size:12px;margin:-4px 0 10px">Lost your phone? Type one of your backup codes instead.</p>
    <p id="err" class="mono" style="color:var(--warn);font-size:13px;min-height:1em;margin:0 0 10px"></p>
    <button class="btn primary block">Continue</button>`;
  $('#otp').focus();
  $('#f').onsubmit = (e) => {
    e.preventDefault();
    $('#err').textContent = '';
    act(async () => {
      await api('/api/login/2fa', { method: 'POST', body: { ticket, code: $('#otp').value, branch } }).catch((err) => { $('#err').textContent = err.message; throw err; });
      await loadSession();
      location.hash = isOwner() ? '#/dashboard' : '#/new';
    });
  };
}

// ---------- new bill ----------
// ---------- garment photos ----------
// Taken with the phone's camera, shrunk to about 100 KB, and first kept on this phone (IndexedDB) under the
// bill's own id. They upload once the bill has reached the server, so no photo is lost when the internet drops.
const PHOTO_MAX = 8;
const photoDb = () => new Promise((ok, no) => {
  const r = indexedDB.open('washbae', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('photos', { keyPath: 'key' });
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
async function photoStore(mode, fn) {
  const db = await photoDb();
  try {
    return await new Promise((ok, no) => {
      const tx = db.transaction('photos', mode);
      const req = fn(tx.objectStore('photos'));
      tx.oncomplete = () => ok(req?.result);
      tx.onerror = tx.onabort = () => no(tx.error);
    });
  } finally { db.close(); }
}
const pendingPhotos = () => photoStore('readonly', (st) => st.getAll()).catch(() => []);
const keepPhoto = (p) => photoStore('readwrite', (st) => st.put({ ...p, branch: p.branch || state.branch }));
const dropPhoto = (key) => photoStore('readwrite', (st) => st.delete(key)).catch(() => {});

/** Shrinks a camera picture to a JPEG of at most 1100 px. Drawing it again also removes the GPS position. */
async function shrinkPhoto(file) {
  let img;
  try { img = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch {
    const url = await new Promise((ok, no) => { const f = new FileReader(); f.onload = () => ok(f.result); f.onerror = no; f.readAsDataURL(file); });
    img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('That file is not a photo')); i.src = url; });
  }
  let max = 1100;
  for (let q = 0.7; ; q -= 0.12) {
    const k = Math.min(1, max / Math.max(img.width, img.height));
    const c = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(img.width * k)), height: Math.max(1, Math.round(img.height * k)) });
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const out = c.toDataURL('image/jpeg', q);
    if (out.length < 330 * 1024 || q < 0.35) return out;
    max -= 150;
  }
}
/** Opens the camera (or a file picker on a computer) and gives back shrunk pictures. */
function takePhotos(room) {
  return new Promise((ok) => {
    const i = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/*', id: 'camera' });
    i.setAttribute('capture', 'environment');
    i.style.display = 'none';
    document.body.append(i);
    i.addEventListener('cancel', () => { i.remove(); ok([]); });
    i.onchange = async () => {
      const files = [...i.files].slice(0, room);
      i.remove();
      const out = [];
      for (const f of files) { try { out.push({ key: newId(), image: await shrinkPhoto(f), note: '' }); } catch { toast('That file is not a photo', true); } }
      ok(out);
    };
    i.click();
  });
}
let sendingPhotos = false;
/** Uploads every photo whose bill is on the server. Safe to call at any time; a photo sent twice is stored once. */
async function sendPhotos() {
  if (sendingPhotos || !state.user) return 0;
  sendingPhotos = true;
  let sent = 0;
  try {
    for (const p of await pendingPhotos()) {
      if (!p.orderId) continue; // its bill is still waiting on this phone
      try {
        await api(`/api/orders/${p.orderId}/photos`, { method: 'POST', body: { key: p.key, image: p.image, note: p.note }, branch: p.branch });
        await dropPhoto(p.key);
        sent += 1;
      } catch (e) {
        if (e.offline || !state.user || e.status >= 500) break; // try again later
        if (e.branch && state.allowed.includes(e.branch)) { await keepPhoto({ ...p, branch: e.branch }); continue; } // taken with both branches on screen
        if (e.status === 403) continue; // the other branch's: it goes up when someone from there logs in
        await dropPhoto(p.key); // refused for good (for example, too many photos)
        toast(`A photo was not saved: ${e.message}`, true);
      }
    }
  } finally { sendingPhotos = false; }
  return sent;
}
/** The bill has a number now: point its waiting photos at it and send them. */
async function linkPhotos(clientId, orderId) {
  for (const p of await pendingPhotos()) if (p.clientId === clientId && !p.orderId) await keepPhoto({ ...p, orderId });
  return sendPhotos();
}
setInterval(() => { if (navigator.onLine !== false) sendPhotos(); }, 45000);
window.addEventListener('online', () => sendPhotos());

function drawDraftPhotos() {
  const d = state.draft;
  const box = $('#photos');
  if (!box) return;
  box.innerHTML = d.photos.map((p, i) => `<div class="ph"><img src="${p.image}" alt="Photo ${i + 1}"><button type="button" class="x" data-px="${i}" aria-label="Remove photo ${i + 1}">×</button>
      <input type="text" maxlength="120" data-pn="${i}" placeholder="What it shows" value="${esc(p.note)}" aria-label="Note for photo ${i + 1}"></div>`).join('')
    + (d.photos.length < PHOTO_MAX ? `<button type="button" class="phadd" id="phadd">${ICON.camera}<span>${d.photos.length ? 'Add another' : 'Take a photo'}</span></button>` : '');
  $$('[data-pn]', box).forEach((el) => (el.oninput = () => (d.photos[Number(el.dataset.pn)].note = el.value)));
  $$('[data-px]', box).forEach((el) => (el.onclick = () => { d.photos.splice(Number(el.dataset.px), 1); drawDraftPhotos(); }));
  if ($('#phadd')) $('#phadd').onclick = async () => { d.photos.push(...await takePhotos(PHOTO_MAX - d.photos.length)); drawDraftPhotos(); };
}

async function newBill(arg) {
  if (!state.prices) state.prices = await loadPrices();
  const groups = [...new Set(state.prices.map((p) => p.group))];
  if (!groups.includes(state.group)) state.group = groups[0];
  const job = arg === 'job' ? state.fromJob : null;
  if (!job) state.fromJob = null;
  const d = state.draft;
  if (job && !d.phone) Object.assign(d, { name: job.customerName, phone: job.customerPhone, address: job.address });
  const canDisc = state.user.canDiscount;
  view.innerHTML = `
    <div class="phead"><div><h1>New bill</h1><p class="kicker">${job ? `Pickup ${esc(job.jobNo)} · billing at the door` : `${state.branch ? `${esc(branchName(state.branch))} branch` : 'Counter billing'} · ${fmtDate(Date.now())}`}</p></div></div>
    <div class="pos"><div class="pos-main">
    <div class="card"><div class="ctitle">Customer</div>
      <div class="field"><label for="cphone">Mobile number</label><input id="cphone" type="tel" inputmode="numeric" maxlength="14" placeholder="10-digit mobile number" value="${esc(d.phone)}"></div>
      <div class="field" style="margin:0"><label for="cname">Customer name</label><input id="cname" type="text" autocomplete="off" maxlength="60" value="${esc(d.name)}"></div>
      <div class="field" style="margin:12px 0 0"><label for="cemail">Email <span class="muted">(optional, the bill goes here too)</span></label><input id="cemail" type="email" autocomplete="off" autocapitalize="none" maxlength="120" placeholder="customer@gmail.com" value="${esc(d.email)}"></div>
      <div id="claims"></div>
      ${state.shop.gstRate > 0 ? `<div class="field" style="margin:12px 0 0"><label for="cgstin">Customer GSTIN <span class="muted">(business customers only)</span></label><input id="cgstin" type="text" maxlength="15" autocapitalize="characters" placeholder="33ABCDE1234F1Z5" value="${esc(d.gstin || '')}"></div>` : ''}
      <div style="margin-top:12px"><label>Messages and bill link in</label>${seg('blang', [['en', 'English'], ['ta', 'தமிழ்']], d.lang || 'en')}</div>
      <p class="mono muted" id="known" style="font-size:12px;margin:8px 0 0"></p>
    </div>
    <div class="card"><div class="ctitle">Items</div>
    <div class="chips tabs" id="groups"></div>
    <div class="items" id="items" style="margin-top:12px"></div></div>
    <div class="card"><div class="ctitle">Garment check</div>
      <div class="field"><label for="gnotes">Notes (stains, damage, missing buttons, colour bleed)</label><input id="gnotes" type="text" maxlength="300" placeholder="e.g. Blue shirt: ink stain on pocket" value="${esc(d.notes)}"></div>
      <label>Photos of stains or damage <span class="muted">(the customer sees them on the bill)</span></label>
      <div class="phs" id="photos" style="margin-bottom:12px"></div>
      <label class="mini"><input id="gver" type="checkbox" ${d.verified ? 'checked' : ''}> Pieces counted and checked with the customer</label>
    </div>
    </div><aside class="pos-side">
    <div class="card"><div class="ctitle">Bill summary</div><div id="cart" class="cart"></div></div>
    <div class="card"><div class="ctitle">Payment now <span class="muted">(optional)</span></div>
      <div class="row">
        <div><label for="adv">Advance ₹</label><input id="adv" type="text" inputmode="decimal" placeholder="0" value="${esc(d.adv)}"></div>
        ${canDisc ? `<div><label for="disc">Discount ₹</label><input id="disc" type="text" inputmode="decimal" placeholder="0" value="${esc(d.discount)}"></div>` : ''}
      </div>
      <div style="margin-top:12px"><label>Paid by</label>${seg('mode', MODES.map((m) => [m, m.toUpperCase()]), d.mode)}</div>
    </div>
    <div class="sum"><div class="in">
      <div class="tot"><span id="cnt"></span><b id="total"></b></div>
      <button class="btn primary" id="save">Save bill</button>
    </div></div>
    </aside></div>`;

  $('#cname').oninput = (e) => (d.name = e.target.value);
  $('#cemail').oninput = (e) => (d.email = e.target.value.trim());
  $('#cgstin') && ($('#cgstin').oninput = (e) => (d.gstin = e.target.value.toUpperCase()));
  $('#cphone').oninput = (e) => {
    d.phone = e.target.value;
    if (d.phone.replace(/\D/g, '').length >= 10) lookup(d.phone);
  };
  $('#adv').oninput = (e) => (d.adv = e.target.value);
  $('#gnotes').oninput = (e) => (d.notes = e.target.value);
  $('#gver').onchange = (e) => (d.verified = e.target.checked);
  if (canDisc) $('#disc').oninput = (e) => { d.discount = e.target.value; drawItems(groups); };
  bindSeg('mode', (m) => (d.mode = m));
  bindSeg('blang', (l) => { d.lang = l; d.langPicked = true; });
  drawDraftPhotos();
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
  if (!$('#known')) return;
  state.draft.link = '';
  drawClaims(c?.claims || []);
  if (!c) return;
  if (c.name) $('#known').textContent = `Returning customer: ${c.name}`;
  if (!state.draft.email && c.email) { state.draft.email = c.email; $('#cemail').value = c.email; }
  if (c.lang && !state.draft.langPicked) {
    state.draft.lang = c.lang;
    $$('#blang button').forEach((b) => b.classList.toggle('on', b.dataset.v === c.lang));
  }
  if (!state.draft.name && c.name) {
    state.draft.name = c.name;
    $('#cname').value = c.name;
  }
  if (!state.draft.address) state.draft.address = c.address || '';
}

// A customer made an account by email and typed this mobile number. Only the person at the counter can confirm it is really theirs.
function drawClaims(claims) {
  $('#claims').innerHTML = claims.length ? `<div class="note" style="margin-top:12px"><b>Account waiting for this number</b><p style="margin:4px 0 8px">Ask the customer: “Is this your email?” Tick it only if they say yes. That login will then see all bills on this number.</p>
    ${claims.map((a) => `<label class="mini" style="margin-top:4px"><input type="checkbox" data-claim="${esc(a.id)}" data-email="${esc(a.email)}"> ${esc(a.email)}${a.name ? ` · ${esc(a.name)}` : ''}</label>`).join('')}</div>` : '';
  $$('[data-claim]').forEach((x) => (x.onchange = () => {
    $$('[data-claim]').forEach((y) => { if (y !== x) y.checked = false; });
    state.draft.link = x.checked ? x.dataset.claim : '';
    if (x.checked && !state.draft.email) { state.draft.email = x.dataset.email; $('#cemail').value = x.dataset.email; }
  }));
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
  if ($('#cart')) {
    const lines = state.prices.filter((p) => state.cart.get(p._id));
    $('#cart').innerHTML = lines.length ? `<table class="lines">${lines.map((p) => `<tr><td>${esc(p.name)}<br><small>${esc(p.group)} · ${state.cart.get(p._id)} × ${rupees(p.pricePaise)}</small></td><td class="r">${rupees(state.cart.get(p._id) * p.pricePaise)}</td></tr>`).join('')}</table>
      <div class="kv"><span>Items</span><span>${rupees(gross)}</span></div>${disc ? `<div class="kv"><span>Discount</span><span>− ${rupees(Math.min(disc, gross))}</span></div>` : ''}${t.gst ? `<div class="kv"><span>GST${state.shop.gstInclusive !== false ? ' (included)' : ''}</span><span>${rupees(t.gst)}</span></div>` : ''}`
      : '<p class="muted" style="margin:0;font-size:13px">Tap + on an item to add it to the bill.</p>';
  }
  $('#total').textContent = rupees(t.total);
  $('#save').disabled = n === 0;
}

async function saveBill() {
  const d = state.draft;
  if (d.phone.replace(/\D/g, '').length < 10) throw new Error('Enter a 10-digit mobile number');
  if (!d.name.trim()) throw new Error('Enter the customer name');
  if (d.email && !/^[^\s@]+@[^\s@]+\.[^\s@.]{2,}$/.test(d.email)) throw new Error('That email does not look right. Fix it or leave it empty.');
  if (!d.clientId) d.clientId = newId();
  if (!d.savedAt) d.savedAt = new Date().toISOString();
  const body = {
    clientId: d.clientId, offlineAt: d.savedAt,
    customerName: d.name, customerPhone: d.phone, customerGstin: d.gstin || '', customerEmail: d.email || undefined, linkAccount: d.link || undefined, address: d.address, discount: d.discount, notes: d.notes, verified: d.verified,
    items: [...state.cart].map(([code, qty]) => ({ code, qty })),
    payment: d.adv.trim() ? { amount: d.adv.trim(), mode: d.mode } : undefined,
    jobId: state.fromJob?._id, lang: d.langPicked ? d.lang : undefined,
  };
  // Photos go into this phone's own storage first, so they survive a dropped connection or a closed app.
  const photos = d.photos.map((p) => ({ ...p, clientId: d.clientId }));
  let stored = true;
  try { for (const p of photos) await keepPhoto(p); } catch { stored = false; }
  const clear = () => { state.cart.clear(); state.draft = blankDraft(); state.fromJob = null; lookupFor = ''; };
  let o;
  try {
    o = await api('/api/orders', { method: 'POST', body });
  } catch (e) {
    if (!e.offline) throw e;
    // No internet: keep the bill on this phone; it syncs by itself and keeps the time it was made.
    const preview = billPreview(body);
    queueAdd({ clientId: body.clientId, offlineAt: body.offlineAt, body, preview, by: state.user.name, branch: state.branch, shopAt: { place: state.shop.place || state.shop.address, phone: state.shop.phone } });
    clear();
    toast(stored ? 'No internet: bill saved on this phone. It will sync by itself.' : 'Bill saved on this phone, but the photos could not be kept.', !stored);
    if (printPrefs().auto) printReceipt(receiptFromQueued(queue().find((x) => x.clientId === body.clientId)));
    location.hash = `#/queued/${body.clientId}`;
    return;
  }
  clear();
  if (photos.length) {
    const up = stored ? linkPhotos(body.clientId, o._id) : (async () => { for (const p of photos) await api(`/api/orders/${o._id}/photos`, { method: 'POST', body: { key: p.key, image: p.image, note: p.note } }); })();
    // Show them on the bill as soon as they are up.
    Promise.resolve(up).then(() => { if (location.hash === `#/order/${o._id}`) drawOrderPhotos(o._id); }).catch((e) => toast(`Photos: ${e.message}`, true));
  }
  state.banner = { id: o._id, type: 'saved' };
  if (printPrefs().auto) state.printNext = o._id;
  location.hash = `#/order/${o._id}`;
}

// ---------- orders list ----------
async function orders() {
  const s = state.list;
  view.innerHTML = `
    <div class="phead"><div><h1>Orders</h1><p class="kicker">Every bill, where it is and what is still due</p></div>
      <div class="pact"><button class="btn" id="scanO" type="button">Scan tag</button></div></div>
    <div class="toolbar"><input id="q" type="search" placeholder="Search by name, phone or bill number" value="${esc(s.q)}">
    <div class="chips tabs" id="views">
      ${[['active', 'In shop'], ['ready', 'Ready'], ['unpaid', 'Unpaid'], ['delivered', 'Delivered'], ['cancelled', 'Cancelled'], ['all', 'All']]
        .map(([k, t]) => `<button type="button" data-v="${k}" class="${s.view === k ? 'on' : ''}">${t}</button>`).join('')}
    </div></div>
    <div class="list" id="list"><p class="empty">Loading…</p></div>`;
  let t;
  $('#q').oninput = (e) => { s.q = e.target.value; clearTimeout(t); t = setTimeout(drawList, 250); };
  $('#scanO').onclick = scanner;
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
    <div class="l2"><span>${allBranches() ? `${branchName(o.branch || 'erode')} · ` : ''}${pieces(o)} pcs · ${rupees(o.totalPaise)}${o.balancePaise > 0 ? ` · <span class="bal">due ${rupees(o.balancePaise)}</span>` : ''}${where}</span>
      <span class="due ${late ? 'late' : ''}">${['delivered', 'cancelled'].includes(o.status) ? '' : (late ? 'Late · ' : 'By ') + fmtDate(o.dueDate)}</span></div>
  </a>`;
};
const wide = () => matchMedia('(min-width: 1100px)').matches;
const orderRow = (o) => {
  const late = o.status === 'received' && new Date(o.dueDate).getTime() < todayStart();
  const stage = o.status === 'received' ? (STAGE_NAME[o.stage] || 'Received') : o.status === 'ready' ? (o.shelf ? `Shelf ${esc(o.shelf)}` : 'On shelf') : '';
  return `<tr data-href="#/order/${o._id}" tabindex="0">
    <td><a class="no" href="#/order/${o._id}">${esc(o.orderNo)}</a></td>
    <td><b class="nm">${esc(o.customerName)}</b><small class="muted">${esc(o.customerPhone || '')}${inBoth(o)}</small></td>
    <td class="muted">${fmtDate(o.createdAt)}</td>
    <td class="r">${pieces(o)}</td>
    <td class="r">${rupees(o.totalPaise)}</td>
    <td class="r">${o.balancePaise > 0 && o.status !== 'cancelled' ? `<b class="bal">${rupees(o.balancePaise)}</b>` : '<span class="muted">Paid</span>'}</td>
    <td>${stage}</td>
    <td class="${late ? 'due late' : 'muted'}">${['delivered', 'cancelled'].includes(o.status) ? '—' : (late ? 'Late · ' : '') + fmtDate(o.dueDate)}</td>
    <td><span class="pill ${o.status}">${STATUS[o.status]}</span></td>
  </tr>`;
};
async function drawList() {
  const { view: v, q } = state.list;
  const rows = await api(`/api/orders?view=${v}&q=${encodeURIComponent(q)}`);
  $('#list').classList.toggle('tablemode', wide() && rows.length > 0);
  if (!rows.length) { $('#list').innerHTML = '<p class="empty">No orders here yet.</p>'; return; }
  if (wide()) {
    const due = rows.filter((o) => o.status !== 'cancelled').reduce((n, o) => n + Math.max(0, o.balancePaise), 0);
    $('#list').innerHTML = `<div class="card flush"><div class="tblbar"><span><b>${rows.length}</b> order${rows.length === 1 ? '' : 's'}${rows.length === 100 ? ' (latest 100)' : ''}</span><span>Due on these: <b class="bal">${rupees(due)}</b></span></div>
      <table class="tbl data"><thead><tr><th>Bill</th><th>Customer</th><th>Billed</th><th class="r">Pcs</th><th class="r">Total</th><th class="r">Balance</th><th>Where</th><th>Ready by</th><th>Status</th></tr></thead>
      <tbody>${rows.map(orderRow).join('')}</tbody></table></div>`;
    $$('#list tr[data-href]').forEach((tr) => {
      tr.onclick = (e) => { if (!e.target.closest('a')) location.hash = tr.dataset.href; };
      tr.onkeydown = (e) => { if (e.key === 'Enter') location.hash = tr.dataset.href; };
    });
  } else $('#list').innerHTML = rows.map(orderCard).join('');
}

// ---------- one order ----------
const historyText = (h) => {
  if (h.status === 'edited' || h.status === 'refund') return `${h.note || (h.status === 'edited' ? 'Bill changed' : 'Refund')}${h.by?.name ? ` · ${h.by.name}` : ''}`;
  const what = h.status === 'received' ? 'Order received' : h.status === 'partial' ? 'Part handed over'
    : ['washing', 'drycleaning', 'drying', 'ironing', 'packing'].includes(h.status) ? `Moved to ${STAGE_NAME[h.status]}`
      : `Marked ${(STATUS[h.status] || h.status).toLowerCase()}`;
  return `${what}${h.note ? ` (${h.note})` : ''}${h.by?.name ? ` · ${h.by.name}` : ''}`;
};
// Photos on a saved bill. Anyone at the counter can add; only the owner can delete.
function photoStrip(list = [], canAdd = false) {
  if (!list.length && !canAdd) return '';
  return `<div class="phs" style="margin-top:12px">${list.map((p, i) => `<a class="ph" href="/api/photos/${p._id}" target="_blank" rel="noopener" title="${fmtTime(p.at)}${p.by?.name ? ` by ${esc(p.by.name)}` : ''}">
      <img src="/api/photos/${p._id}?branch=${state.branch || ''}" loading="lazy" alt="${esc(p.note) || `Photo ${i + 1}`}">${isOwner() && canAdd ? `<button type="button" class="x" data-pdel="${p._id}" aria-label="Delete photo ${i + 1}">×</button>` : ''}<small>${esc(p.note || fmtTime(p.at))}</small></a>`).join('')}
    ${canAdd && list.length < PHOTO_MAX ? `<button type="button" class="phadd" data-padd>${ICON.camera}<span>${list.length ? 'Add another' : 'Add a photo'}</span></button>` : ''}</div>`;
}
function wireOrderPhotos(id, count) {
  const box = $('#ophotos');
  if (!box) return;
  const add = $('[data-padd]', box);
  if (add) add.onclick = async () => {
    const [p] = await takePhotos(1);
    if (!p) return;
    const note = prompt('What does the photo show? (optional, the customer sees this)') || '';
    try { await keepPhoto({ ...p, note, orderId: id }); } catch { /* no storage: send it straight away */ await act(() => api(`/api/orders/${id}/photos`, { method: 'POST', body: { key: p.key, image: p.image, note } })); }
    const sent = await sendPhotos();
    toast(sent || navigator.onLine !== false ? 'Photo saved' : 'No internet: the photo is kept on this phone and will upload by itself');
    if (location.hash === `#/order/${id}`) drawOrderPhotos(id);
  };
  $$('[data-pdel]', box).forEach((b) => (b.onclick = (e) => {
    e.preventDefault();
    if (!confirm('Delete this photo? It cannot be brought back. The activity log keeps a note that you deleted it.')) return;
    act(async () => { await api(`/api/photos/${b.dataset.pdel}`, { method: 'DELETE' }); await drawOrderPhotos(id); });
  }));
}
const MSG_NAME = { order_received: 'Bill', processing: 'Work started', order_ready: 'Ready', out_for_delivery: 'Out for delivery', payment_receipt: 'Receipt', payment_reminder: 'Payment reminder', feedback_request: 'Rating request', order_delayed: 'Running late', pickup_confirmed: 'Pickup booked' };
function messageList(o) {
  const i = state.shop.integrations || {};
  if (!i.whatsapp && !i.email) return `<p class="muted" style="margin:0;font-size:13.5px">Nothing is sent by itself yet. Use the WhatsApp button above${isOwner() ? ', or <a href="#/setup">connect WhatsApp or email</a>' : ''}.</p>`;
  const rows = (o.messages || []).map((m) => `<div class="kv"><span>${esc(MSG_NAME[m.kind] || m.kind)} · ${m.channel === 'email' ? `Email to ${esc(m.to || '')}` : 'WhatsApp'}<br><small class="muted">${fmtTime(m.at)}${m.error ? ` · ${esc(m.error)}` : ''}</small></span><b style="color:${m.ok ? 'var(--ok)' : 'var(--warn)'}">${m.ok ? 'Sent' : 'Failed'}</b></div>`).join('');
  return `${rows || '<p class="muted" style="margin:0;font-size:13.5px">Sending now. Open this bill again in a moment to check.</p>'}
    ${o.status === 'cancelled' ? '' : `<button class="btn block" type="button" id="resend" style="margin-top:12px">${o.status === 'ready' ? 'Send "ready" again' : 'Send the bill again'}</button>`}`;
}
function wireMessages(o) {
  if ($('#resend')) $('#resend').onclick = () => act(async () => {
    const r = await api(`/api/orders/${o._id}/resend`, { method: 'POST' });
    $('#msgs').innerHTML = messageList({ ...o, messages: r.messages });
    wireMessages(o);
    toast(r.messages.at(-1)?.ok ? 'Sent' : 'Could not send. See the reason in Messages.', !r.messages.at(-1)?.ok);
  });
}
async function drawOrderPhotos(id) {
  const o = await api(`/api/orders/${id}`);
  if (!$('#ophotos')) return;
  $('#ophotos').innerHTML = photoStrip(o.photos, o.status !== 'cancelled');
  wireOrderPhotos(id);
}

async function order(oid) {
  const [o] = await Promise.all([api(`/api/orders/${encodeURIComponent(oid)}`), isOwner() && !state.team ? api('/api/team').then((t) => (state.team = t)) : null]);
  const b = state.banner?.id === o._id ? state.banner.type : null;
  state.banner = null;
  setTimeout(() => {
    if ($('#prt')) $('#prt').onclick = () => printReceipt(receiptFromOrder(o));
    if ($('#ptags')) $('#ptags').onclick = () => printTags(o);
    wireMessages(o);
    wireOrderPhotos(o._id);
    if (state.printNext === o._id) { state.printNext = null; printReceipt(receiptFromOrder(o)); }
  }, 0);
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
    <div class="ogrid"><div class="omain">
    <div class="card">
      <div class="ohead"><div><div class="no">${esc(o.orderNo)}</div>
        <div style="margin-top:4px"><b>${esc(o.customerName)}</b> · <a class="mono" href="tel:+91${esc(o.customerPhone)}">${esc(o.customerPhone)}</a></div>
        <div class="mono muted" style="font-size:12px;margin-top:4px">${fmtTime(o.createdAt)}${o.createdBy?.name ? ` · by ${esc(o.createdBy.name)}` : ''}<br>
          <span class="due ${late ? 'late' : ''}">${late ? 'Late, was due' : 'Ready by'} ${fmtDate(o.dueDate)}</span>${o.shelf && o.status === 'ready' ? ` · <b>Shelf ${esc(o.shelf)}</b>` : ''}</div></div>
        <span class="pill ${o.status}">${STATUS[o.status]}</span></div>
      <table class="lines" style="margin-top:12px">${o.items.map((i) => `<tr><td>${esc(i.name)}<br><small>${i.qty} × ${rupees(i.unitPaise)}${i.deliveredQty && o.status !== 'delivered' ? ` · <b>${i.deliveredQty} of ${i.qty} handed over</b>` : ''}</small></td><td class="r">${rupees(i.linePaise)}</td></tr>`).join('')}</table>
      ${o.discountPaise ? `<div class="kv"><span>Discount</span><span>− ${rupees(o.discountPaise)}</span></div>` : ''}
      ${o.gstPaise ? `<div class="kv"><span>Taxable</span><span>${rupees(o.taxablePaise)}</span></div><div class="kv"><span>CGST + SGST (${o.gstRate}%)</span><span>${rupees(o.gstPaise)}</span></div>` : ''}
      <div class="kv big"><span>Total</span><b>${rupees(o.totalPaise)}</b></div>
      <div class="kv"><span>Paid</span><span>${rupees(o.paidPaise)}</span></div>
      <div class="kv ${o.balancePaise > 0 ? 'bal' : ''}"><span>Balance</span><span>${rupees(o.balancePaise)}</span></div>
      ${o.notes || o.verified ? `<p class="mono" style="font-size:12px;background:#fff8d6;color:#4a3b10;border-radius:10px;padding:8px 10px;margin:10px 0 0">${o.verified ? '✓ Pieces checked with customer' : ''}${o.notes && o.verified ? '<br>' : ''}${o.notes ? `Notes: ${esc(o.notes)}` : ''}</p>` : ''}
      <div id="ophotos">${photoStrip(o.photos, o.status !== 'cancelled')}</div>
      ${o.feedback?.rating ? `<p class="mono" style="font-size:13px;margin:10px 0 0"><b style="color:var(--pink)">${'★'.repeat(o.feedback.rating)}${'☆'.repeat(5 - o.feedback.rating)}</b>${o.feedback.comment ? ` · “${esc(o.feedback.comment)}”` : ''}</p>` : ''}
      ${o.status === 'cancelled' ? `<p class="mono" style="color:var(--warn);font-size:13px">Cancelled: ${esc(o.cancelReason || '')}</p>` : ''}
      <div class="actions">
        ${o.waFeedback && !o.feedback?.rating ? waBtn(o.waFeedback, 'Ask for a rating on WhatsApp') : b === 'saved' ? '' : waBtn(o.waBill, 'Send bill on WhatsApp')}
        <div class="row"><button class="btn" id="prt">Print receipt</button><a class="btn" href="${esc(o.pdfUrl)}" target="_blank" rel="noopener">PDF bill</a>${printPrefs().method === 'system' ? `<a class="btn" href="${esc(o.tagUrl)}">QR tag</a>` : '<button class="btn" id="ptags">Print tags</button>'}</div>
        <div class="row"><button class="btn" id="copy">Copy link</button><a class="btn" href="${esc(o.billUrl)}" target="_blank" rel="noopener">Tracking page</a></div>
      </div>
    </div>
    </div><div class="oside">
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
      <button class="btn block" id="deliver">Mark delivered (all pieces)</button>
      ${o.items.reduce((n, i) => n + i.qty, 0) > 1 ? `<button class="btn block" id="partial" type="button">Hand over some pieces now</button>
      <div class="card hidden" id="partForm" style="margin-top:4px"><p class="mono muted" style="margin:0 0 8px;font-size:13px">How many of each is the customer taking now?</p>
        ${o.items.map((i, k) => { const left = i.qty - (i.deliveredQty || 0); return left > 0 ? `<div class="kv"><span>${esc(i.name)}<br><small class="muted">${left} left</small></span><span><input type="number" min="0" max="${left}" value="0" data-hand="${k}" style="width:80px"></span></div>` : ''; }).join('')}
        <button class="btn primary block" id="partGo" type="button" style="margin-top:10px">Hand over</button></div>` : ''}
      ${delivery ? `<p class="mono muted" style="font-size:12px;margin:4px 0 0">Delivery ${esc(delivery.jobNo)} ${delivery.assignedTo?.name ? `with ${esc(delivery.assignedTo.name)}` : 'not assigned yet'} · <a href="#/tasks">Tasks</a></p>`
        : `<button class="btn block" id="schedule">Schedule home delivery</button>
      <div class="card hidden" id="delForm" style="margin-top:4px">
        <div class="field"><label for="daddr">Delivery address</label><input id="daddr" type="text" maxlength="200" value="${esc(o.address || '')}"></div>
        <div class="field"><label for="dslot">When</label><input id="dslot" type="text" maxlength="60" placeholder="e.g. Today 6–8 pm"></div>
        <button class="btn black block" id="delGo">Create delivery task</button>
      </div>`}
      ${state.user.canEdit ? '<button class="btn ghost block" id="editBill" type="button">Change this bill</button>' : ''}
      ${isOwner() && o.paidPaise === 0 ? '<button class="link" id="cancel" style="justify-self:start;color:var(--warn)">Cancel this order</button>' : ''}
    </div>` : ''}
    ${isOwner() && o.paidPaise > 0 ? `<details class="card" id="refundBox"><summary><b>Give a refund</b> <span class="muted mono" style="font-size:12px">up to ${rupees(o.paidPaise)}</span></summary>
      <div class="row" style="margin-top:10px"><div><label for="rfa">Amount ₹</label><input id="rfa" type="text" inputmode="decimal" value="${(o.paidPaise / 100).toFixed(0)}"></div>
        <div><label for="rfm">How</label><select id="rfm"><option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option>${o.payments.some((p) => p.mode === 'online') ? '<option value="online">Back to their online payment</option>' : ''}</select></div></div>
      <div class="field" style="margin-top:10px"><label for="rfr">Reason</label><input id="rfr" type="text" maxlength="200" placeholder="e.g. stain not removed, order cancelled"></div>
      <button class="btn black block" id="rfGo" type="button">Give refund</button></details>` : ''}
    </div><div class="omain2">
    ${o.refunds?.length ? `<h2>Refunds</h2><div class="card">${o.refunds.map((r) => `<div class="kv"><span>${esc(r.refundNo)} · ${fmtTime(r.at)} · ${r.mode.toUpperCase()}${r.by?.name ? ` · ${esc(r.by.name)}` : ''}<br><small class="muted">${esc(r.reason || '')}</small></span><span>−${rupees(r.amountPaise)}</span></div>`).join('')}</div>` : ''}
    ${o.payments.length ? `<h2>Payments</h2><div class="card">${o.payments.map((p) => `<div class="kv"><span>${esc(p.receiptNo || '')} · ${fmtTime(p.at)} · ${p.mode.toUpperCase()}${p.by?.name ? ` · ${esc(p.by.name)}` : ''}</span><span>${rupees(p.amountPaise)}</span></div>`).join('')}
      ${o.waReceipt ? `<a class="link" href="${esc(o.waReceipt)}" target="_blank" rel="noopener">Send last receipt on WhatsApp</a>` : ''}</div>` : ''}
    <h2>Messages</h2>
    <div class="card" id="msgs">${messageList(o)}</div>
    <h2>History</h2>
    <div class="card"><ul class="timeline">
      ${o.history.map((h) => ({ at: h.at, t: historyText(h) }))
        .concat(o.payments.map((p) => ({ at: p.at, t: `Paid ${rupees(p.amountPaise)} by ${p.mode.toUpperCase()}${p.by?.name ? ` · ${p.by.name}` : ''}` })))
        .sort((a, c) => new Date(a.at) - new Date(c.at))
        .map((e) => `<li>${fmtTime(e.at)} · ${esc(e.t)}</li>`).join('')}
    </ul></div></div></div>`;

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
    if (stage === 'shelf') {
      $('#shelfRow').classList.remove('hidden');
      $('#shelf').focus();
      if ((state.shop.racks?.labels || []).length) api('/api/racks').then((r) => { if (r.next && !$('#shelf').value) { $('#shelf').value = r.next; $('#shelf').select(); toast(`Suggested rack ${r.next}`); } }).catch(() => {});
      return;
    }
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
  $('#partial') && ($('#partial').onclick = () => $('#partForm').classList.toggle('hidden'));
  $('#partGo') && ($('#partGo').onclick = () => act(async () => {
    const items = $$('[data-hand]').map((x) => ({ i: Number(x.dataset.hand), qty: Number(x.value) })).filter((x) => x.qty > 0);
    if (!items.length) throw new Error('Enter how many pieces are handed over');
    const r = await api(`/api/orders/${o._id}/handover`, { method: 'POST', body: { items } });
    toast(r.status === 'delivered' ? 'All pieces handed over · order delivered' : 'Handed over · rest still with the shop');
    await reload();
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
  $('#rfGo') && ($('#rfGo').onclick = () => act(async () => {
    const amount = $('#rfa').value.trim();
    if (!confirm(`Give back ₹${amount} by ${$('#rfm').selectedOptions[0].text}? This is recorded and cannot be undone.`)) return;
    await api(`/api/orders/${o._id}/refunds`, { method: 'POST', body: { amount, mode: $('#rfm').value, reason: $('#rfr').value } });
    toast('Refund recorded');
    await reload();
  }));
  $('#editBill') && ($('#editBill').onclick = () => editBill(o));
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

// Change a saved bill: quantities, extra items, discount. Needs a reason; the old bill is kept in the activity log.
async function editBill(o) {
  const prices = await loadPrices();
  const lines = new Map(o.items.map((i) => [i.code, { name: i.name, unitPaise: i.unitPaise, qty: i.qty, min: i.deliveredQty || 0 }]));
  const draw = () => {
    const gross = [...lines.values()].reduce((n, l) => n + l.unitPaise * l.qty, 0);
    view.innerHTML = `
      <h1>Change <b class="p">${esc(o.orderNo)}</b></h1>
      <p class="kicker">${esc(o.customerName)} · paid ${rupees(o.paidPaise)} · the old bill stays in the activity log</p>
      <div class="card">${[...lines].map(([code, l]) => `<div class="kv"><span>${esc(l.name)}<br><small class="muted">${rupees(l.unitPaise)} each${l.min ? ` · ${l.min} handed over` : ''}</small></span>
        <span class="step"><button type="button" data-c="${esc(code)}" data-d="-1" aria-label="One less">−</button><output>${l.qty}</output><button type="button" data-c="${esc(code)}" data-d="1" aria-label="One more">+</button></span></div>`).join('')}
        <div class="field" style="margin-top:12px"><label for="eadd">Add an item</label><select id="eadd"><option value="">Choose…</option>${prices.filter((p) => !lines.has(String(p._id))).map((p) => `<option value="${p._id}">${esc(p.name)} – ${esc(p.group)} · ${rupees(p.pricePaise)}</option>`).join('')}</select></div>
        ${state.user.canDiscount ? `<div class="field"><label for="edisc">Discount ₹</label><input id="edisc" type="text" inputmode="decimal" value="${((o.discountPaise || 0) / 100).toFixed(0)}"></div>` : ''}
        <div class="field"><label for="ereason">Why are you changing it?</label><input id="ereason" type="text" maxlength="200" required placeholder="e.g. customer added 2 sarees, wrong item picked"></div>
        <div class="kv"><span>Items total before discount and tax</span><b>${rupees(gross)}</b></div>
        <p class="err" id="eerr" role="alert"></p>
        <div class="row"><button class="btn ghost" id="eback" type="button">Back</button><button class="btn primary" id="esave" type="button">Save changes</button></div></div>`;
    $$('[data-c]').forEach((b) => (b.onclick = () => {
      const l = lines.get(b.dataset.c);
      l.qty = Math.max(0, l.qty + Number(b.dataset.d));
      if (l.qty < l.min) l.qty = l.min;
      draw();
    }));
    $('#eadd').onchange = (e) => {
      const p = prices.find((x) => String(x._id) === e.target.value);
      if (p) lines.set(String(p._id), { name: `${p.name} – ${p.group}`, unitPaise: p.pricePaise, qty: 1, min: 0 });
      draw();
    };
    $('#eback').onclick = () => order(o._id);
    $('#esave').onclick = () => act(async () => {
      const items = [...lines].filter(([, l]) => l.qty > 0).map(([code, l]) => ({ code, qty: l.qty }));
      try {
        const disc = $('#edisc') && $('#edisc').value.trim() !== ((o.discountPaise || 0) / 100).toFixed(0) ? { discount: $('#edisc').value.trim() || '0' } : {};
        await api(`/api/orders/${o._id}`, { method: 'PATCH', body: { items, reason: $('#ereason').value, ...disc } });
      } catch (x) { $('#eerr').textContent = x.message; throw x; }
      toast('Bill changed');
      await order(o._id);
    });
  };
  draw();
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
  const cols = [['received', 'Received'], ['washing', 'Washing'], ['drycleaning', 'Dry clean'], ['drying', 'Drying'], ['ironing', 'Ironing'], ['packing', 'Packing']];
  const mine = state.facMine && !isOwner();
  const inCol = (k) => rows.filter((o) => (o.stage || 'received') === k && (!mine || String(o.worker?.id) === String(state.user.id)));
  view.innerHTML = `
    <h1>facility <b class="p">board</b></h1>
    <p class="kicker">Scan an order's QR tag to open it and move it · <a href="#/racks">Rack board</a></p>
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
        <div class="l2"><span>${r.orders.map((o) => `<a href="#/order/${o.id}">${esc(o.no)}</a>`).join(', ')}</span><span>since ${fmtDate(r.since)}${inBoth(r)}</span></div>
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
  const series = days.map((day) => ({ day, paise: byDay[day]?.paise || 0, count: byDay[day]?.count || 0 }));
  const collected = d.collected.cashPaise + d.collected.upiPaise + (d.collected.cardPaise || 0);
  const yesterday = series[5].paise;
  const delta = yesterday ? Math.round(((d.today.billedPaise - yesterday) / yesterday) * 100) : null;
  const inProcess = Object.values(d.stages || {}).reduce((a, b) => a + b, 0);
  const pipe = [['received', 'Received'], ['washing', 'Washing'], ['drycleaning', 'Dry clean'], ['drying', 'Drying'], ['ironing', 'Ironing'], ['packing', 'Packing']]
    .map(([k, t]) => ({ k, t, n: d.stages?.[k] || 0 })).concat([{ k: 'ready', t: 'Ready', n: d.readyCount }]);
  const pipeMax = Math.max(1, ...pipe.map((p) => p.n));
  const hour = Number(new Date().toLocaleString('en-IN', { ...IST, hour: 'numeric', hour12: false }));
  const greet = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';

  // Revenue chart: 7 bars, value on top, the week's average as a line, today in the brand colour.
  const W = 640, H = 220, padL = 8, padB = 28, padT = 26, bw = 52;
  const max = Math.max(1, ...series.map((s) => s.paise));
  const avg = series.reduce((n, s) => n + s.paise, 0) / 7;
  const x = (i) => padL + i * ((W - padL * 2) / 7) + ((W - padL * 2) / 7 - bw) / 2;
  const y = (v) => padT + (H - padT - padB) * (1 - v / max);
  const short = (p) => (p >= 100000 ? `₹${(p / 100000).toFixed(p >= 1000000 ? 0 : 1)}k` : `₹${Math.round(p / 100)}`);
  const chart = `<svg class="rev" viewBox="0 0 ${W} ${H}" role="img" aria-label="Billed per day for the last 7 days">
    ${series.map((s, i) => `<g><title>${fmtDate(s.day)}: ${rupees(s.paise)}, ${s.count} bill${s.count === 1 ? '' : 's'}</title>
      <rect x="${x(i)}" y="${y(s.paise)}" width="${bw}" height="${Math.max(2, H - padB - y(s.paise))}" rx="5" class="${i === 6 ? 'today' : ''}"/>
      <text x="${x(i) + bw / 2}" y="${y(s.paise) - 7}" class="val">${s.paise ? short(s.paise) : ''}</text>
      <text x="${x(i) + bw / 2}" y="${H - 8}" class="day">${i === 6 ? 'Today' : new Date(s.day + 'T12:00:00Z').toLocaleDateString('en-IN', { weekday: 'short' })}</text></g>`).join('')}
    ${avg ? `<line x1="${padL}" x2="${W - padL}" y1="${y(avg)}" y2="${y(avg)}" class="avg"/>` : ''}
  </svg>`;

  const attention = [
    ...(d.latePickups || []).map((j) => ({ kind: 'Pickup late', tone: 'warn', ref: j.jobNo, who: j.customerName, what: `${j.slot || 'No slot'} · ${j.assignedTo?.name || 'nobody assigned'}`, age: `${Math.round((Date.now() - new Date(j.createdAt)) / 3600000)} h`, href: '#/tasks' })),
    ...(d.overdue || []).map((o) => ({ kind: 'Order late', tone: 'warn', ref: o.orderNo, who: o.customerName, what: `Was due ${fmtDate(o.dueDate)}`, age: `${Math.max(1, Math.round((todayStart() - new Date(o.dueDate)) / 86400000))} d`, href: `#/order/${o._id}` })),
    ...(d.uncollected || []).map((o) => ({ kind: 'Not collected', tone: 'gold', ref: o.orderNo, who: o.customerName, what: `${o.shelf ? `Shelf ${o.shelf}` : 'On shelf'}${o.balancePaise > 0 ? ` · ${rupees(o.balancePaise)} due` : ''}`, age: `${Math.floor((Date.now() - new Date(o.readySince)) / 86400000)} d`, href: `#/order/${o._id}` })),
  ];
  const cmode = [['Cash', d.collected.cashPaise], ['UPI', d.collected.upiPaise], ['Card', d.collected.cardPaise || 0]];

  view.innerHTML = `
    <div class="phead"><div><h1>${greet}</h1><p class="kicker">${new Date().toLocaleDateString('en-IN', { ...IST, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}, ${esc(state.shop.shopName || 'Washbae')}</p></div>
      <div class="pact"><a class="btn" href="#/reports">Daily report</a><a class="btn" href="#/analytics">Analytics</a></div></div>

    <section class="strip" aria-label="Today in numbers">
      <div class="kpi"><span class="klab">Billed today</span><b class="kval">${rupees(d.today.billedPaise)}</b>
        <span class="ksub">${d.today.bills} bill${d.today.bills === 1 ? '' : 's'}${delta === null ? '' : ` <em class="${delta >= 0 ? 'up' : 'down'}">${delta >= 0 ? '▲' : '▼'} ${Math.abs(delta)}% vs yesterday</em>`}</span></div>
      <div class="kpi"><span class="klab">Collected today</span><b class="kval">${rupees(collected)}</b>
        <span class="split">${cmode.map(([t, v]) => `<i style="flex:${v || 0}" class="${t.toLowerCase()}" title="${t} ${rupees(v)}"></i>`).join('')}</span>
        <span class="ksub">${cmode.map(([t, v]) => `${t} ${rupees(v)}`).join(' &nbsp; ')}</span></div>
      <a class="kpi" href="#/dues"><span class="klab">Outstanding</span><b class="kval">${rupees(d.pending.paise)}</b><span class="ksub">${d.pending.orders} unpaid order${d.pending.orders === 1 ? '' : 's'}</span></a>
      <a class="kpi" href="#/facility"><span class="klab">In process</span><b class="kval">${inProcess}</b><span class="ksub">${d.dueToday} due today${d.overdue.length ? ` <em class="down">${d.overdue.length} late</em>` : ''}</span></a>
    </section>

    ${d.branches ? `<section class="panel flushp" id="brcmp">
      <div class="phd"><h2>Branches today</h2><span class="muted">Tap a branch to open it</span></div>
      <div class="tblx"><table class="tbl data"><thead><tr><th>Branch</th><th class="r">Bills</th><th class="r">Billed</th><th class="r">Collected</th><th class="r">Cash</th><th class="r">Pending dues</th><th class="r">In shop</th></tr></thead><tbody>
        ${d.branches.map((b) => `<tr data-br="${b.code}" tabindex="0"><td><b>${esc(b.name)}</b></td><td class="r">${b.bills}</td><td class="r"><b>${rupees(b.billedPaise)}</b></td><td class="r">${rupees(b.collectedPaise)}</td><td class="r">${rupees(b.cashPaise)}</td><td class="r">${rupees(b.duePaise)}</td><td class="r">${b.open}</td></tr>`).join('')}
      </tbody></table></div></section>` : ''}

    <section class="panel">
      <div class="phd"><h2>Where the clothes are</h2><a href="#/facility">Open facility board</a></div>
      <div class="flow">${pipe.map((p) => `<a class="fs ${p.n ? 'has' : ''} ${p.k === 'ready' ? 'end' : ''}" href="${p.k === 'ready' ? '#/racks' : '#/facility'}">
        <b>${p.n}</b><i aria-hidden="true"></i><span>${p.t}</span></a>`).join('')}</div>
    </section>

    <div class="dgrid">
      <section class="panel">
        <div class="phd"><h2>Billed, last 7 days</h2><span class="muted">${rupees(series.reduce((n, s) => n + s.paise, 0))} this week · dashed line is the daily average</span></div>
        ${chart}
      </section>
      <section class="panel">
        <div class="phd"><h2>Counter and logistics</h2></div>
        <div class="rows">
          <a href="#/orders" data-view="ready"><span>Ready for collection</span><b>${d.readyCount}</b></a>
          <a href="#/orders"><span>Due today</span><b>${d.dueToday}</b></a>
          <a href="#/tasks"><span>Open pickups</span><b>${d.jobs?.pickup || 0}</b></a>
          <a href="#/tasks"><span>Open deliveries</span><b>${d.jobs?.delivery || 0}</b></a>
          <a href="#/issues"><span>Customer issues</span><b class="${d.openIssues ? 'warnv' : ''}">${d.openIssues || 0}</b></a>
        </div>
      </section>
    </div>

    <div class="dgrid">
      <section class="panel flushp">
        <div class="phd"><h2>Needs attention</h2>${d.overdue.length && state.shop.integrations?.whatsapp ? '<button class="btn sm" id="lateMsg" type="button">Message late customers</button>' : `<span class="muted">${attention.length} item${attention.length === 1 ? '' : 's'}</span>`}</div>
        ${attention.length ? `<table class="tbl data"><thead><tr><th>Type</th><th>Ref</th><th>Customer</th><th>Detail</th><th class="r">Age</th></tr></thead><tbody>
          ${attention.map((a) => `<tr data-href="${a.href}" tabindex="0"><td><span class="tag ${a.tone}">${a.kind}</span></td><td class="no">${esc(a.ref)}</td><td>${esc(a.who)}</td><td class="muted">${esc(a.what)}</td><td class="r">${a.age}</td></tr>`).join('')}
        </tbody></table>` : '<p class="calm">Nothing is late. Pickups, orders and collections are on time.</p>'}
      </section>
      <section class="panel flushp">
        <div class="phd"><h2>Collections by staff, today</h2></div>
        ${d.byStaff.length ? `<table class="tbl"><thead><tr><th>Staff</th><th class="r">Cash</th><th class="r">UPI</th><th class="r">Card</th></tr></thead><tbody>
          ${d.byStaff.map((s) => `<tr><td>${esc(s.name)}</td><td class="r"><b>${rupees(s.cash)}</b></td><td class="r">${rupees(s.upi)}</td><td class="r">${rupees(s.card)}</td></tr>`).join('')}</tbody></table>`
          : '<p class="calm">No payments taken yet today.</p>'}
      </section>
    </div>`;
  $$('[data-view]').forEach((a) => (a.onclick = () => (state.list.view = a.dataset.view)));
  $$('tr[data-href]').forEach((tr) => {
    tr.onclick = () => (location.hash = tr.dataset.href);
    tr.onkeydown = (e) => { if (e.key === 'Enter') location.hash = tr.dataset.href; };
  });
  $$('tr[data-br]').forEach((tr) => {
    tr.onclick = () => act(async () => { await switchBranch(tr.dataset.br); await route(); });
    tr.onkeydown = (e) => { if (e.key === 'Enter') tr.onclick(); };
  });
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
    <h2>Export for Excel</h2>
    <div class="card">
      <p class="mono muted" style="font-size:13px;margin:0 0 10px">For your CA's Tally, use <a href="#/books/tally">Books › Tally export</a>: it sends bills, receipts, expenses and payments as proper Tally vouchers.</p>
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
  const STN = { washing: 'Washing', drycleaning: 'Dry clean', drying: 'Drying', ironing: 'Ironing', packing: 'Packing' };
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
    ${importCustomersCard()}
    <h2>Send an offer on WhatsApp</h2>
    <div class="card">
      <div class="field"><label for="offer">Message</label><input id="offer" type="text" maxlength="400" value="${esc(state.offer || `Hi! ${state.shop.shopName || 'Washbae'} offer: 10% off dry cleaning this week. Book a free pickup: ${location.origin}/my`)}"></div>
      <button class="btn black block" id="prep">Prepare messages</button>
      <div id="offerList" class="list" style="margin-top:12px"></div>
      <p class="mono muted" style="font-size:11px;margin:8px 0 0">Only customers who haven't turned off offers. Tap each one to send from WhatsApp.</p>
    </div>`;
  let t;
  wireImportCustomers();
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
    <h2>Email</h2>
    <div class="card"><div class="field" style="margin:0"><label for="cmail">Bills and updates go to</label><div class="row"><input id="cmail" type="email" maxlength="120" autocapitalize="none" placeholder="customer@gmail.com" value="${esc(c.email || '')}"><button class="btn" id="cmailGo" style="flex:none">Save</button></div></div>
      ${(c.logins || []).length ? `<p class="muted" style="margin:10px 0 0;font-size:13px">Logs in with ${c.logins.map((l) => `${esc(l.email)}${l.google ? ' (Google)' : ''}`).join(', ')}</p>` : ''}${c.emailUpdates === false ? '<p class="muted" style="margin:10px 0 0;font-size:13px">This customer switched email updates off.</p>' : ''}</div>
    <h2>Language</h2>
    <div class="card"><label>Bill link and WhatsApp messages in</label>${seg('clang', [['en', 'English'], ['ta', 'தமிழ்']], c.lang)}</div>
    <p class="mono muted" style="font-size:12px">${c.promos ? 'Happy to get offers on WhatsApp' : 'Turned off offers'}</p>
    <div class="row" style="margin:6px 0 4px"><a class="btn wa" href="https://wa.me/91${esc(c.phone)}" target="_blank" rel="noopener">WhatsApp</a><a class="btn" href="#/new" id="billThem">New bill</a></div>
    <h2>Orders</h2>
    <div class="list">${c.orders.map((o) => `<a class="o" href="#/order/${o._id}"><div class="l1"><span><span class="no">${esc(o.orderNo)}</span> · ${fmtDate(o.createdAt)}</span><span class="pill ${o.status}">${STATUS[o.status]}</span></div>
      <div class="l2"><span>${pieces(o)} pcs · ${rupees(o.totalPaise)}${o.feedback?.rating ? ` · <b style="color:var(--pink)">${'★'.repeat(o.feedback.rating)}</b>` : ''}</span>${o.balancePaise > 0 && o.status !== 'cancelled' ? `<span class="bal">${rupees(o.balancePaise)} due</span>` : ''}</div></a>`).join('') || '<p class="empty">No orders yet.</p>'}</div>`;
  bindSeg('clang', (lang) => act(async () => { await api(`/api/customers/${c.phone}`, { method: 'PATCH', body: { lang } }); toast(lang === 'ta' ? 'Messages will go in Tamil' : 'Messages will go in English'); }));
  $('#cmailGo').onclick = () => act(async () => { await api(`/api/customers/${c.phone}`, { method: 'PATCH', body: { email: $('#cmail').value.trim() } }); toast('Email saved'); });
  $('#billThem').onclick = () => { state.draft = { ...blankDraft(), email: c.email || '', name: c.name || '', phone: c.phone, address: c.addresses[0] || '' }; };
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
    <p class="kicker">Bills by email and WhatsApp, customer logins and online payments. Set up once; start with email, it takes about 10 minutes.</p>

    <h2>1 · Email ${status(v.config.email, 'Off')}</h2>
    <div class="card">
      <details ${v.config.email ? '' : 'open'}><summary style="cursor:pointer;font-size:13.5px"><b>How to get these (step by step)</b></summary>
      ${steps([
        'Sign up free at <a href="https://app.brevo.com/account/register" target="_blank" rel="noopener">brevo.com</a> with the shop\'s email. The free plan sends 300 emails a day.',
        'Brevo → Settings → <b>Senders, domains &amp; dedicated IPs</b> → <b>Add a sender</b>: name “Washbae” and the shop\'s email. Confirm it with the code Brevo emails you.',
        'Brevo → Settings → <b>SMTP &amp; API</b> → <b>API keys</b> → <b>Generate a new API key</b>. Copy it (starts with xkeysib-).',
        'Paste both below, tap <b>Save</b>, then <b>Send test</b>. If it lands in spam, that is normal for a Gmail sender. After you buy a domain, add it under Domains in Brevo and use an address like bills@yourdomain.',
      ])}</details>
      <div class="row">${field('BREVO_API_KEY', 'Brevo API key', 'xkeysib-…', true)}${field('EMAIL_FROM', 'Sender email', 'shop@gmail.com')}</div>
      <button class="btn primary block" data-save="BREVO_API_KEY,EMAIL_FROM">Save email</button>
      ${v.config.email ? `<div class="row" style="margin-top:12px"><input id="testEmail" type="email" maxlength="120" placeholder="Your email, for a test" aria-label="Email for test message"><button class="btn" id="emTest" style="flex:none">Send test</button></div>` : ''}
      <p class="muted" style="font-size:12.5px;margin:12px 0 0">When this is on, customers can make an account with any email address, and every bill, "ready" and receipt message is also emailed with the PDF bill.</p>
    </div>

    <h2>2 · Continue with Google ${status(v.config.google, 'Off')}</h2>
    <div class="card">
      <details ${v.config.google ? '' : 'open'}><summary style="cursor:pointer;font-size:13.5px"><b>How to get these (step by step)</b></summary>
      ${steps([
        'Open <a href="https://console.cloud.google.com/auth/clients" target="_blank" rel="noopener">Google Cloud → Google Auth Platform</a> with the shop\'s Gmail. Create a project called “Washbae”. It is free.',
        `Fill in <b>Branding</b>: app name Washbae, the shop\'s email, home page <b>${esc(v.site)}</b>, privacy policy <b>${esc(v.site)}/privacy</b>. Under <b>Audience</b> choose External, then <b>Publish app</b>.`,
        '<b>Clients</b> → <b>Create client</b> → <b>Web application</b>. Under <b>Authorised redirect URIs</b>, add the address shown below exactly.',
        'Copy the <b>Client ID</b> and <b>Client secret</b> into the boxes below and tap <b>Save</b>.',
      ])}</details>
      <div class="kv"><span>Redirect address</span><button class="link" data-copy="${esc(v.googleRedirect)}">Copy</button></div>
      <p class="mono" style="font-size:12px;word-break:break-all;margin:0 0 12px">${esc(v.googleRedirect)}</p>
      <div class="row">${field('GOOGLE_CLIENT_ID', 'Client ID', '…apps.googleusercontent.com')}${field('GOOGLE_CLIENT_SECRET', 'Client secret', 'GOCSPX-…', true)}</div>
      <button class="btn primary block" data-save="GOOGLE_CLIENT_ID,GOOGLE_CLIENT_SECRET">Save Google</button>
      ${v.config.google ? '<p class="muted" style="font-size:12.5px;margin:12px 0 0">To check it: log out of the customer page and tap Continue with Google.</p>' : ''}
    </div>

    <h2>3 · WhatsApp ${status(v.config.whatsapp, 'Off')}</h2>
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

    <h2>4 · Online payments ${status(v.config.payments, 'Off')}</h2>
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

    <h2>5 · SMS login codes <span class="muted">(optional)</span> ${status(v.config.sms, 'Off')}</h2>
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
  $('#emTest') && ($('#emTest').onclick = () => act(async () => {
    await api('/api/setup/email/test', { method: 'POST', body: { email: $('#testEmail').value } });
    toast('Test sent. Check the inbox and spam.');
  }));
  $('#rzpTest') && ($('#rzpTest').onclick = () => act(async () => {
    const r = await api('/api/setup/razorpay/test', { method: 'POST' });
    toast(`Razorpay keys work (${r.mode} mode)`);
  }));
  const STATUS = { APPROVED: ['Approved', 'var(--ok)'], PENDING: ['Waiting for Meta', 'var(--muted)'], REJECTED: ['Rejected', 'var(--warn)'], MISSING: ['Not created', 'var(--muted)'] };
  const drawTpl = (list) => {
    $('#tpl').innerHTML = list.map((t) => { const [label, color] = STATUS[t.status] || [t.status, 'var(--muted)']; return `<div class="kv"><span>${esc(t.name)} <small class="muted">${t.lang === 'ta' ? 'Tamil' : 'English'}</small>${t.reason && t.reason !== 'NONE' ? `<br><small>${esc(t.reason)}</small>` : ''}</span><b style="color:${color}">${label}</b></div>`; }).join('');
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
    <p class="kicker">${esc(branchName(state.branch))} branch. Changes apply to new bills only</p>
    ${state.branches.filter((b) => b.code !== state.branch).map((b) => `<button class="btn sm" type="button" data-copy="${b.code}">Copy prices from ${esc(b.name)}</button>`).join('')}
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
  $$('[data-copy]').forEach((b) => (b.onclick = () => act(async () => {
    const from = branchName(b.dataset.copy);
    if (!confirm(`Replace the ${branchName(state.branch)} prices with the ${from} ones? Items only ${branchName(state.branch)} has stay as they are. Old bills do not change.`)) return;
    const r = await api('/api/prices/copy', { method: 'POST', body: { from: b.dataset.copy } });
    state.prices = null;
    toast(r.changed ? `${r.changed} price${r.changed === 1 ? '' : 's'} copied from ${from}` : 'The two price lists are already the same');
    await prices();
  })));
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
const branchOptions = (on) => [...state.branches.map((b) => [b.code, b.name]), ['both', 'Both branches']].map(([v, t]) => `<option value="${v}" ${v === on ? 'selected' : ''}>${esc(t)}</option>`).join('');
async function staff() {
  const team = await api('/api/staff');
  view.innerHTML = `
    <h1>your <b class="p">team</b></h1>
    <p class="kicker">Each person logs in with their own PIN, at the branch you choose here</p>
    <div class="card" style="padding:4px 14px">${team.map((u) => `
      <div class="srow ${u.active ? '' : 'off'}">
        <div class="nm"><b>${esc(u.name)}</b><span class="mono muted">${u.role === 'owner' ? 'Owner' : 'Staff'}${u.builtIn ? ' · PIN set in Render' : ''}</span></div>
        ${u.role === 'owner' ? '<span class="mini">Both branches</span>' : `
        <select class="brs" data-br="${u._id}" aria-label="Branch of ${esc(u.name)}">${branchOptions(u.branch)}</select>
        <span class="mini"><button type="button" class="sw ${u.canDiscount ? 'on' : ''}" data-disc="${u._id}" aria-label="Allow discounts for ${esc(u.name)}"></button>Discount</span>
        <span class="mini"><button type="button" class="sw ${u.canEdit ? 'on' : ''}" data-edit="${u._id}" aria-label="Allow ${esc(u.name)} to change saved bills"></button>Edit bills</span>
        <span class="mini"><button type="button" class="sw ${u.active ? 'on' : ''}" data-active="${u._id}" aria-label="${esc(u.name)} can log in"></button>Active</span>
        ${u.builtIn ? '' : `<button class="link" data-pin="${u._id}">New PIN</button>`}`}
      </div>`).join('')}</div>
    <h2>Add staff</h2>
    <form class="card" id="add">
      <div class="row"><div class="field"><label for="sn">Name</label><input id="sn" type="text" maxlength="40" required></div>
        <div class="field"><label for="sp">PIN (4–8 digits)</label><input id="sp" type="password" inputmode="numeric" maxlength="8" required autocomplete="new-password"></div></div>
      <div class="field"><label for="sbr">Works at</label><select id="sbr" required>${allBranches() ? '<option value="">Choose…</option>' : ''}${branchOptions(allBranches() ? '' : state.branch)}</select></div>
      <label class="mini" style="margin-bottom:12px"><input id="sd" type="checkbox"> Can give discounts</label>
      <button class="btn primary block">Add staff member</button>
    </form>`;
  const patch = (id, body, msg) => act(async () => { await api(`/api/staff/${id}`, { method: 'PATCH', body }); toast(msg); await staff(); });
  $$('[data-disc]').forEach((b) => (b.onclick = () => patch(b.dataset.disc, { canDiscount: !b.classList.contains('on') }, 'Saved')));
  $$('[data-edit]').forEach((b) => (b.onclick = () => patch(b.dataset.edit, { canEdit: !b.classList.contains('on') }, 'Saved')));
  $$('[data-active]').forEach((b) => (b.onclick = () => patch(b.dataset.active, { active: !b.classList.contains('on') }, 'Saved')));
  $$('select[data-br]').forEach((x) => (x.onchange = () => patch(x.dataset.br, { branch: x.value }, 'Saved')));
  $$('[data-pin]').forEach((b) => (b.onclick = () => {
    const pin = prompt('New PIN for this person (4–8 digits):');
    if (pin) patch(b.dataset.pin, { pin }, 'PIN changed');
  }));
  $('#add').onsubmit = (e) => {
    e.preventDefault();
    act(async () => {
      await api('/api/staff', { method: 'POST', body: { name: $('#sn').value, pin: $('#sp').value, branch: $('#sbr').value, canDiscount: $('#sd').checked } });
      toast('Staff member added');
      await staff();
    });
  };
}

// ---------- owner: shop settings ----------
async function settings() {
  const s = await api('/api/settings');
  const here = branchName(state.branch);
  const bookUrl = `${location.origin}/book${state.branch && state.branch !== 'erode' ? `?branch=${state.branch}` : ''}`;
  view.innerHTML = `
    <h1>shop <b class="p">settings</b></h1>
    <p class="kicker">Printed on every bill</p>
    <form class="card" id="f">
      <div class="ctitle">${esc(here)} branch</div>
      <div class="field"><label for="saddr">Address</label><input id="saddr" type="text" maxlength="200" value="${esc(s.address)}"></div>
      <div class="row"><div class="field"><label for="sphone">Shop phone</label><input id="sphone" type="tel" maxlength="20" value="${esc(s.phone)}"></div>
        <div class="field"><label for="supi">UPI ID</label><input id="supi" type="text" maxlength="60" placeholder="washbae@okaxis" value="${esc(s.upiId)}"></div></div>
      <div class="field"><label for="salert">Alert numbers (WhatsApp, up to 3, comma separated)</label><input id="salert" type="text" inputmode="tel" maxlength="60" placeholder="98429 27474" value="${esc((s.alertPhones || []).join(', '))}"></div>
      <div class="field"><label for="semail">Alert email (every booking, order and online payment)</label><input id="semail" type="email" maxlength="120" autocapitalize="none" placeholder="shop@gmail.com" value="${esc(s.alertEmail || '')}"></div>
      <p class="mono muted" style="font-size:11px;margin:-6px 0 12px">WhatsApp alerts start once WhatsApp is connected, email alerts once email is connected.</p>
      <div class="field"><label for="smach">Machines (comma separated, for usage tracking)</label><input id="smach" type="text" maxlength="400" placeholder="Washer 1, Washer 2, Dry clean machine" value="${esc((s.machines || []).join(', '))}"></div>
      <div class="field"><label for="sfoot">Bill footer</label><input id="sfoot" type="text" maxlength="200" value="${esc(s.billFooter)}"></div>
      <div class="row"><div class="field"><label for="sracks">Racks for ready orders</label><input id="sracks" type="text" maxlength="400" placeholder="A1-A20, B1-B20" value="${esc(compactRacks(s.racks?.labels || []))}"></div>
        <div class="field" style="max-width:140px"><label for="sper">Orders per rack</label><input id="sper" type="number" min="1" max="50" value="${s.racks?.perRack || 3}"></div></div>
      <div class="ctitle" style="margin-top:20px">Both branches</div>
      <div class="field"><label for="sname">Shop name</label><input id="sname" type="text" maxlength="60" value="${esc(s.shopName)}" required></div>
      <div class="field"><label for="sgstin">GSTIN (leave empty if not registered)</label><input id="sgstin" type="text" maxlength="15" value="${esc(s.gstin)}" style="text-transform:uppercase"></div>
      <div class="row"><div class="field"><label for="srate">GST rate</label><select id="srate">${[0, 5, 12, 18].map((r) => `<option value="${r}" ${r === s.gstRate ? 'selected' : ''}>${r ? `${r}%` : 'No GST'}</option>`).join('')}</select></div>
        <div class="field"><label for="sincl">Prices</label><select id="sincl"><option value="1" ${s.gstInclusive !== false ? 'selected' : ''}>Include GST</option><option value="0" ${s.gstInclusive === false ? 'selected' : ''}>GST added on top</option></select></div></div>
      <button class="btn primary block">Save settings</button>
    </form>
    ${brandCard(s)}
    ${twoStepCard()}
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
  wireBrand();
  wireTwoStep();
  $('#f').onsubmit = (e) => {
    e.preventDefault();
    act(async () => {
      state.shop = await api('/api/settings', { method: 'PATCH', body: {
        shopName: $('#sname').value, address: $('#saddr').value, phone: $('#sphone').value, upiId: $('#supi').value,
        gstin: $('#sgstin').value, gstRate: Number($('#srate').value), gstInclusive: $('#sincl').value === '1', billFooter: $('#sfoot').value, machines: $('#smach').value, alertPhones: $('#salert').value, alertEmail: $('#semail').value.trim(),
        racks: $('#sracks').value, perRack: Number($('#sper').value),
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
    ? [['golive', 'Go live', 'What is ready, what is left, and the 2-week trial'], ['setup', 'Connect WhatsApp & payments', 'Automatic messages, login codes, online payments'], ['facility', 'Facility board', 'Orders by station: washing, ironing, packing'], ['racks', 'Rack board', 'Which order is on which rack, next free rack'], ['dues', 'Pending dues', 'Who owes money, with WhatsApp reminders'],
      ['analytics', 'Week & month analytics', 'Trends, services, staff performance, machines, ratings'],
      ['customers', 'Customers', 'Customer list, history, WhatsApp offers'],
      ['reports', 'Reports & exports', 'Daily collections, staff cash, Tally CSV'], ['prices', 'Price list', 'Prices and ready-by days'],
      ['expenses', 'Expenses & purchases', 'Bills, suppliers, salaries, petty cash'], ['cashbook', 'Cash & bank', 'Balances, daily cash count, deposits'], ['reconcile', 'Payments check', 'Every payment matched to a bill and receipt'],
      ['suppliers', 'Suppliers', 'Who you buy from and what you owe'], ['stock', 'Stock', 'Detergent, covers, hangers and other supplies'],
      ['books', 'Books, GST & Tally', 'Profit & loss, GST returns, Tally export'],
      ['staff', 'Staff', 'Add staff, PINs, discount permission'], ['settings', 'Shop settings', 'GST, UPI, bill details, booking link'], ['system', 'System health', 'Backups, storage, problems'], ['activity', 'Activity log', 'Who did what: logins, bills, payments, refunds, changes'], ['issues', 'Customer issues', 'Problems customers reported']]
    : [['dues', 'Pending dues', 'Who owes money, with WhatsApp reminders'], ['facility', 'Facility board', 'Orders by station'], ['racks', 'Rack board', 'Which order is on which rack'],
      ['expenses', 'Expenses', 'Record petty cash spent for the shop'], ['stock', 'Stock', 'Record supplies used']];
  view.innerHTML = `
    <h1>more <b class="p">tools</b></h1>
    <p class="kicker">Logged in as ${esc(state.user.name)}</p>
    ${installCard()}
    ${queue().length ? `<a class="btn black block" href="#/queued" style="margin-bottom:12px">${queue().length} bill${queue().length === 1 ? '' : 's'} waiting to sync</a>` : ''}
    <div class="list">${items.map(([k, t, d]) => `<a class="o" href="#/${k}"><div class="l1"><b>${t}</b><span>→</span></div><div class="l2"><span>${d}</span></div></a>`).join('')}
      <a class="o" href="/my" target="_blank" rel="noopener"><div class="l1"><b>Customer account page</b><span>↗</span></div><div class="l2"><span>Customers track orders, pay, rate and book</span></div></a>
      <a class="o" href="/book" target="_blank" rel="noopener"><div class="l1"><b>Customer booking page</b><span>↗</span></div><div class="l2"><span>What customers see when they book a pickup</span></div></a>
    </div>`;
  view.insertAdjacentHTML('beforeend', printerCard());
  wirePrinterCard();
  $('#installBtn') && ($('#installBtn').onclick = async () => { installEvt.prompt(); await installEvt.userChoice.catch(() => {}); installEvt = null; more(); });
}

// ---------- accounts: expenses, suppliers, cash & bank, stock, books ----------
const segOn = (id, fn) => $$(`#${id} button`).forEach((b) => { b.onclick = () => { $$(`#${id} button`).forEach((x) => x.classList.toggle('on', x === b)); fn(b.dataset.v); }; });
const MODE_NAMES = { cash: 'Cash', upi: 'UPI', bank: 'Bank', card: 'Card' };
const fy = () => { const t = ymd(); const y = Number(t.slice(0, 4)) - (Number(t.slice(5, 7)) < 4 ? 1 : 0); return [`${y}-04-01`, t]; };
function periodFor(k) {
  if (k === 'fy') return fy();
  if (k === 'month' || k === 'last' || k === '7' || k === '30') return rangeFor(k);
  return state.bRange || rangeFor('month');
}
const periodPicker = (id, on) => `${seg(id, [['month', 'This month'], ['last', 'Last month'], ['fy', 'This year'], ['custom', 'Custom']], on)}
  <div class="row ${on === 'custom' ? '' : 'hidden'}" id="${id}c" style="margin-top:10px"><div><label for="${id}f">From</label><input id="${id}f" type="date" max="${ymd()}" value="${periodFor(on)[0]}"></div><div><label for="${id}t">To</label><input id="${id}t" type="date" max="${ymd()}" value="${periodFor(on)[1]}"></div></div>`;
function wirePeriod(id, again) {
  segOn(id, (v) => { state.bPeriod = v; if (v === 'custom') { $(`#${id}c`).classList.remove('hidden'); } else again(); });
  const custom = () => { state.bRange = [$(`#${id}f`).value, $(`#${id}t`).value]; state.bPeriod = 'custom'; again(); };
  $(`#${id}f`).onchange = custom;
  $(`#${id}t`).onchange = custom;
}
const none = (t) => `<p class="mono muted" style="margin:0;font-size:13px">${t}</p>`;

async function expenses() {
  const owner = isOwner();
  const meta = state.bMeta = await api('/api/books/meta');
  const p = state.bPeriod || 'month';
  const [from, to] = periodFor(p);
  const f = state.eFilter || {};
  const q = new URLSearchParams({ from, to, ...(f.category ? { category: f.category } : {}), ...(f.supplier ? { supplier: f.supplier } : {}), ...(f.unpaid ? { unpaid: 1 } : {}) });
  const r = await api(`/api/expenses?${q}`);
  const catName = Object.fromEntries(meta.categories.map((c) => [c.key, c.label]));
  view.innerHTML = `
    <h1>Expenses <b class="p">&amp; purchases</b></h1>
    <p class="kicker">${owner ? `${fmtDate(from)} to ${fmtDate(to)} · ${rupees(r.totalPaise)} spent${r.unpaidPaise ? ` · <b style="color:var(--warn)">${rupees(r.unpaidPaise)} still to pay</b>` : ''}` : 'Record money you spent for the shop. Your last 7 days are below.'}</p>
    <button class="btn primary block" id="addE">+ Add expense or bill</button>
    <form class="card hidden" id="ef" style="margin-top:12px"></form>
    ${owner ? `<div class="card" style="margin-top:12px">${periodPicker('ep', p)}
      <div class="row" style="margin-top:10px"><div><label for="efc">Type</label><select id="efc"><option value="">All types</option>${meta.categories.map((c) => `<option value="${c.key}" ${f.category === c.key ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}</select></div>
      <div><label for="efs">Supplier</label><select id="efs"><option value="">All suppliers</option>${meta.suppliers.map((s) => `<option value="${s._id}" ${f.supplier === s._id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></div></div>
      <label class="mini" style="margin-top:10px"><input type="checkbox" id="efu" ${f.unpaid ? 'checked' : ''}> Only bills still to pay</label></div>` : ''}
    <div class="list" style="margin-top:12px">${r.list.map((e) => `
      <div class="o${e.voided?.at ? ' void' : ''}">
        <div class="l1"><span><b class="mono">${esc(e.no)}</b> · ${esc(catName[e.category] || e.category)}</span><span class="mono"><b>${rupees(e.totalPaise)}</b></span></div>
        <div class="l2"><span>${fmtDate(e.date)}${e.supplier?.name ? ` · ${esc(e.supplier.name)}${e.billNo ? ` bill ${esc(e.billNo)}` : ''}` : ''}${e.staff?.name ? ` · ${esc(e.staff.name)}` : ''}${e.description ? ` · ${esc(e.description)}` : ''}</span>
          <span>${e.voided?.at ? '<span class="pill cancelled">Voided</span>' : e.balancePaise > 0 ? `<span class="pill received">To pay ${rupees(e.balancePaise)}</span>` : `<span class="pill delivered">Paid${e.payments?.length ? ' · ' + [...new Set(e.payments.map((x) => MODE_NAMES[x.mode]))].join(', ') : ''}</span>`}</span></div>
        ${e.gstRate ? `<div class="l2"><span>GST ${e.gstRate}% · ${rupees((e.cgstPaise || 0) + (e.sgstPaise || 0) + (e.igstPaise || 0))}${e.itc ? ' · credit claimed' : ''}</span>${e.stock?.qty ? `<span>+${e.stock.qty} ${esc(e.stock.unit)} ${esc(e.stock.name)}</span>` : ''}</div>` : e.stock?.qty ? `<div class="l2"><span>+${e.stock.qty} ${esc(e.stock.unit)} ${esc(e.stock.name)}</span></div>` : ''}
        ${e.voided?.at ? `<div class="l2"><span>Voided: ${esc(e.voided.reason)}</span></div>` : ''}
        ${owner && !e.voided?.at ? `<div class="row" style="margin-top:10px">${e.balancePaise > 0 ? `<button class="btn black" data-pay="${e._id}" data-bal="${e.balancePaise}">Pay</button>` : ''}<button class="btn ghost" data-void="${e._id}">Void</button></div>` : ''}
      </div>`).join('') || '<p class="empty">Nothing recorded yet.</p>'}</div>`;
  $('#addE').onclick = () => { $('#addE').classList.add('hidden'); expenseForm(); };
  if (owner) {
    wirePeriod('ep', expenses);
    $('#efc').onchange = (e) => { state.eFilter = { ...f, category: e.target.value }; expenses(); };
    $('#efs').onchange = (e) => { state.eFilter = { ...f, supplier: e.target.value }; expenses(); };
    $('#efu').onchange = (e) => { state.eFilter = { ...f, unpaid: e.target.checked }; expenses(); };
  }
  $$('[data-pay]').forEach((b) => { b.onclick = () => act(async () => {
    const amount = prompt(`How much did you pay? (₹${amountInput(Number(b.dataset.bal))} is due)`, amountInput(Number(b.dataset.bal)));
    if (!amount) return;
    const mode = (prompt('Paid by: cash, upi, bank or card?', 'bank') || '').trim().toLowerCase();
    if (!mode) return;
    await api(`/api/expenses/${b.dataset.pay}/pay`, { method: 'POST', body: { amount, mode } });
    toast('Payment recorded');
    await expenses();
  }); });
  $$('[data-void]').forEach((b) => { b.onclick = () => act(async () => {
    const reason = prompt('Why are you voiding this entry? It stays in the list, crossed out.');
    if (!reason) return;
    await api(`/api/expenses/${b.dataset.void}/void`, { method: 'POST', body: { reason } });
    toast('Voided');
    await expenses();
  }); });
}

function expenseForm() {
  const owner = isOwner();
  const meta = state.bMeta;
  const form = $('#ef');
  form.classList.remove('hidden');
  const f = { category: meta.categories[0].key, rate: 0, inclusive: true, mode: 'cash', supplier: '' };
  form.innerHTML = `
    <div class="row"><div><label for="xd">Bill date</label><input id="xd" type="date" max="${ymd()}" value="${ymd()}"></div>
      <div><label for="xc">What for</label><select id="xc">${meta.categories.map((c) => `<option value="${c.key}">${esc(c.label)}</option>`).join('')}</select></div></div>
    <div class="field" id="xstaffW" style="margin-top:12px"><label for="xstaff">Staff member</label><select id="xstaff">${(meta.team || []).map((u) => `<option value="${u._id}">${esc(u.name)}</option>`).join('')}</select></div>
    <div class="row" style="margin-top:12px"><div><label for="xa">Bill amount ₹</label><input id="xa" type="text" inputmode="decimal" placeholder="0" required></div>
      <div><label>GST on the bill</label>${seg('xr', [['0', 'None'], ['5', '5%'], ['12', '12%'], ['18', '18%']], '0')}</div></div>
    <div id="xgstW" class="hidden" style="margin-top:8px"><label class="mini"><input type="checkbox" id="xinc" checked> The amount already includes GST</label><p class="mono muted" id="xsplit" style="font-size:12px;margin:6px 0 0"></p></div>
    ${owner ? `<div class="field" style="margin-top:12px"><label for="xs">Supplier</label><select id="xs"><option value="">None, paid on the spot</option>${meta.suppliers.map((s) => `<option value="${s._id}">${esc(s.name)}${s.gstin ? ' · GST registered' : ''}</option>`).join('')}</select>
      <p class="mono muted" style="font-size:12px;margin:6px 0 0">New supplier? <a href="#/suppliers">Add them first</a>. Bills you pay later need a supplier.</p></div>
    <div id="xsupW" class="hidden"><div class="row"><div><label for="xb">Supplier bill no.</label><input id="xb" type="text" maxlength="40"></div><div><label for="xp">Paid now ₹</label><input id="xp" type="text" inputmode="decimal" placeholder="0 = pay later"></div></div>
      <label class="mini hidden" id="xitcW" style="margin-top:10px"><input type="checkbox" id="xitc" checked> Claim this GST back (input tax credit)</label>
      <label class="mini hidden" id="xisW" style="margin-top:6px"><input type="checkbox" id="xis"> Supplier is in another state (IGST)</label></div>` : ''}
    <div class="field hidden" id="xrecW" style="margin-top:12px"><label for="xrec">Recover from their advance ₹</label><input id="xrec" type="text" inputmode="decimal" placeholder="0"></div>
    <div id="xmodeW" style="margin-top:12px"><label>Paid by</label>${seg('xm', [['cash', 'Cash'], ['upi', 'UPI'], ['bank', 'Bank'], ['card', 'Card']], 'cash')}</div>
    ${meta.stock.length ? `<div class="row hidden" id="xstW" style="margin-top:12px"><div><label for="xst">Adds to stock</label><select id="xst"><option value="">No</option>${meta.stock.map((i) => `<option value="${i._id}">${esc(i.name)} (${esc(i.unit)})</option>`).join('')}</select></div><div><label for="xq">Quantity</label><input id="xq" type="text" inputmode="decimal" placeholder="0"></div></div>` : ''}
    <div class="field" style="margin-top:12px"><label for="xn">Note</label><input id="xn" type="text" maxlength="120" placeholder="e.g. 20 kg detergent, October rent"></div>
    <div class="row"><button class="btn primary">Save</button><button class="btn ghost" type="button" id="xcancel">Cancel</button></div>`;
  const sup = () => meta.suppliers.find((s) => s._id === f.supplier);
  const refresh = () => {
    const cat = meta.categories.find((c) => c.key === f.category);
    $('#xstaffW').classList.toggle('hidden', !['salary', 'advance'].includes(f.category));
    $('#xrecW').classList.toggle('hidden', f.category !== 'salary');
    $('#xgstW').classList.toggle('hidden', !Number(f.rate));
    if ($('#xstW')) $('#xstW').classList.toggle('hidden', !['detergent', 'packaging'].includes(f.category));
    if (owner) {
      $('#xsupW').classList.toggle('hidden', !f.supplier);
      const s = sup();
      $('#xitcW').classList.toggle('hidden', !(s?.gstin && Number(f.rate) && cat?.kind !== 'advance'));
      $('#xisW').classList.toggle('hidden', !(s && Number(f.rate)));
      if (s && $('#xis').dataset.set !== s._id) { $('#xis').checked = Boolean(s.interState); $('#xis').dataset.set = s._id; }
    }
    const paidNow = f.supplier ? $('#xp').value.trim() : 'all';
    $('#xmodeW').classList.toggle('hidden', paidNow === '' || paidNow === '0');
    const amt = Number(String($('#xa').value).replace(/[,₹\s]/g, ''));
    const r = Number(f.rate);
    if (r && amt > 0) {
      const taxable = $('#xinc').checked ? amt * 100 / (100 + r) : amt;
      $('#xsplit').textContent = `Value ₹${taxable.toFixed(2)} + GST ₹${(taxable * r / 100).toFixed(2)} = ₹${(taxable * (1 + r / 100)).toFixed(2)}`;
    }
  };
  $('#xc').onchange = (e) => { f.category = e.target.value; refresh(); };
  segOn('xr', (v) => { f.rate = v; refresh(); });
  segOn('xm', (v) => { f.mode = v; });
  $('#xa').oninput = refresh;
  $('#xinc').onchange = refresh;
  if (owner) { $('#xs').onchange = (e) => { f.supplier = e.target.value; refresh(); }; $('#xp').oninput = refresh; }
  $('#xcancel').onclick = () => { form.classList.add('hidden'); $('#addE').classList.remove('hidden'); };
  refresh();
  form.onsubmit = (e) => {
    e.preventDefault();
    act(async () => {
      const body = {
        date: $('#xd').value, category: f.category, amount: $('#xa').value, gstRate: Number(f.rate), inclusive: $('#xinc').checked,
        description: $('#xn').value, mode: f.mode,
      };
      if (['salary', 'advance'].includes(f.category)) body.staffId = $('#xstaff').value;
      if (f.category === 'salary') body.advanceRecovered = $('#xrec').value;
      if (owner && f.supplier) Object.assign(body, { supplierId: f.supplier, billNo: $('#xb').value, paidNow: $('#xp').value.trim() || '0', itc: $('#xitc').checked, interState: $('#xis').checked });
      if ($('#xst') && $('#xst').value && !$('#xstW').classList.contains('hidden')) Object.assign(body, { stockId: $('#xst').value, stockQty: $('#xq').value });
      const r = await api('/api/expenses', { method: 'POST', body });
      toast(`Saved ${r.no}`);
      await expenses();
    });
  };
}

async function suppliers() {
  const list = await api('/api/suppliers');
  const owed = list.reduce((n, s) => n + s.owedPaise, 0);
  view.innerHTML = `
    <h1>Suppliers</h1>
    <p class="kicker">${list.filter((s) => s.active).length} suppliers · you owe ${rupees(owed)}</p>
    <form class="card" id="sf">
      <div class="row"><div><label for="sn">Name</label><input id="sn" type="text" maxlength="80" required placeholder="e.g. Sri Murugan Chemicals"></div><div><label for="sp">Phone</label><input id="sp" type="tel" maxlength="20"></div></div>
      <div class="field" style="margin-top:12px"><label for="sg">GSTIN <span class="muted">(if they give GST bills)</span></label><input id="sg" type="text" maxlength="15" autocapitalize="characters" placeholder="33ABCDE1234F1Z5"></div>
      <label class="mini"><input type="checkbox" id="si"> Supplier is outside ${esc((state.bState) || 'Tamil Nadu')} (bills have IGST)</label>
      <button class="btn primary block" style="margin-top:12px">Add supplier</button>
    </form>
    <div class="list" style="margin-top:12px">${list.map((s) => `
      <div class="o${s.active ? '' : ' void'}">
        <div class="l1"><span><b>${esc(s.name)}</b>${s.phone ? ` · <a class="mono" href="tel:${esc(s.phone)}">${esc(s.phone)}</a>` : ''}</span><span class="mono">${s.owedPaise ? `<b style="color:var(--warn)">${rupees(s.owedPaise)} due</b>` : 'Nothing due'}</span></div>
        <div class="l2"><span>${s.gstin ? `GSTIN ${esc(s.gstin)}${s.interState ? ' · other state' : ''}` : 'No GSTIN'} · ${s.bills} bill${s.bills === 1 ? '' : 's'} · ${rupees(s.billedPaise)} in all</span></div>
        <div class="row" style="margin-top:10px">${s.owedPaise ? `<button class="btn black" data-bills="${s._id}">Bills to pay</button>` : `<button class="btn ghost" data-all="${s._id}">All bills</button>`}<button class="btn ghost" data-act="${s._id}" data-on="${s.active ? 0 : 1}">${s.active ? 'Hide' : 'Show again'}</button></div>
      </div>`).join('') || '<p class="empty">No suppliers yet.</p>'}</div>`;
  $('#sf').onsubmit = (e) => {
    e.preventDefault();
    act(async () => {
      await api('/api/suppliers', { method: 'POST', body: { name: $('#sn').value, phone: $('#sp').value, gstin: $('#sg').value, interState: $('#si').checked } });
      toast('Supplier added');
      await suppliers();
    });
  };
  $$('[data-bills]').forEach((b) => { b.onclick = () => { state.eFilter = { supplier: b.dataset.bills, unpaid: true }; state.bPeriod = 'fy'; location.hash = '#/expenses'; }; });
  $$('[data-all]').forEach((b) => { b.onclick = () => { state.eFilter = { supplier: b.dataset.all }; state.bPeriod = 'fy'; location.hash = '#/expenses'; }; });
  $$('[data-act]').forEach((b) => { b.onclick = () => act(async () => { await api(`/api/suppliers/${b.dataset.act}`, { method: 'PATCH', body: { active: b.dataset.on === '1' } }); await suppliers(); }); });
}

// ---------- activity log (owner) ----------
const AUDIT_KIND = { security: 'Logins & security', money: 'Money', order: 'Orders', setup: 'Settings', customer: 'Customers', other: 'Other' };
async function activity() {
  const f = state.actF || (state.actF = { kind: '', who: '', ref: '', failed: '' });
  const q = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const r = await api(`/api/audit?${q}`);
  const show = (v) => (v && typeof v === 'object' ? Object.entries(v).map(([k, x]) => `<div><span class="muted">${esc(k)}:</span> ${esc(Array.isArray(x) ? x.join(', ') : typeof x === 'number' && /Paise$/.test(k) ? rupees(x) : typeof x === 'object' && x ? JSON.stringify(x) : String(x ?? '—'))}</div>`).join('') : '');
  view.innerHTML = `
    <h1>Activity <b class="p">log</b></h1>
    <p class="kicker">Every login, bill, payment, refund and change, with who did it. Entries can't be edited or deleted.</p>
    <div class="card"><div class="row">
      <div><label for="ak">Show</label><select id="ak"><option value="">Everything</option>${Object.entries(AUDIT_KIND).map(([k, t]) => `<option value="${k}" ${f.kind === k ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
      <div><label for="aw">Who</label><select id="aw"><option value="">Anyone</option>${r.people.map((p) => `<option ${f.who === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select></div></div>
      <div class="row" style="margin-top:10px"><div><label for="ar">Bill / receipt / booking no.</label><input id="ar" type="search" value="${esc(f.ref)}" placeholder="WB-0012"></div>
      <div><label>&nbsp;</label><label class="mini" style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="af" ${f.failed ? 'checked' : ''} style="width:auto"> Only failed attempts</label></div></div>
      <button class="btn black block" id="verify" type="button" style="margin-top:12px">Check the log has not been tampered with</button><p id="vres" class="mono" style="font-size:13px;margin:8px 0 0"></p></div>
    <div class="list">${r.rows.length ? r.rows.map((e) => `
      <div class="card audit ${e.ok === false ? 'bad' : ''}">
        <div class="l1"><b>${esc(e.action)}</b><span class="mono muted">${fmtTime(e.at)}${allBranches() && e.branch ? ` · ${esc(branchName(e.branch))}` : ''}</span></div>
        <div class="mono muted" style="font-size:12px">${esc(e.by?.name || 'system')}${e.by?.role && e.by.role !== 'customer' ? ` (${esc(e.by.role)})` : ''}${e.ref ? ` · ${esc(e.ref)}` : ''}${e.ip ? ` · ${esc(e.ip)}` : ''} · #${e.seq}</div>
        ${e.summary ? `<div style="font-size:13px;margin-top:4px">${esc(e.summary)}</div>` : ''}
        ${e.before && Object.keys(e.before).length ? `<details><summary>Before → after</summary><div class="diff"><div><b>Before</b>${show(e.before)}</div><div><b>After</b>${show(e.after)}</div></div></details>`
    : e.after && Object.keys(e.after).length ? `<details><summary>Details</summary><div class="diff one">${show(e.after)}</div></details>` : ''}
      </div>`).join('') : none('Nothing matches.')}</div>`;
  const set = (k, v) => { f[k] = v; activity(); };
  $('#ak').onchange = (e) => set('kind', e.target.value);
  $('#aw').onchange = (e) => set('who', e.target.value);
  $('#ar').onchange = (e) => set('ref', e.target.value.trim());
  $('#af').onchange = (e) => set('failed', e.target.checked ? '1' : '');
  $('#verify').onclick = () => act(async () => {
    $('#vres').textContent = 'Checking every entry…';
    const v = await api('/api/audit/verify');
    $('#vres').innerHTML = v.ok ? `<span style="color:var(--ok)">All ${v.count} entries are intact.</span>` : `<span style="color:var(--warn)">Problem: ${esc(v.reason)}. Entries from #${v.brokenAt} on can't be trusted. Tell your developer and keep the nightly backups.</span>`;
  });
}

// ---------- going live (owner) ----------
async function golive() {
  const g = await api('/api/golive');
  const live = g.wentLiveAt ? Math.floor((Date.now() - new Date(g.wentLiveAt)) / 86400000) + 1 : 0;
  // [key, title, why or how, link, link text, must]. "must" steps are needed before real customers.
  const steps = [
    ['Before the first real bill', [
      ['shop', 'Shop address and phone', 'Printed on every bill.', '#/settings', 'Settings'],
      ['prices', 'Your real prices', g.done.prices ? `${g.info.priceCount} items in the price list.` : `${g.info.stillSample} of ${g.info.priceCount} prices are still the samples.`, '#/prices', 'Price list'],
      ['gst', 'GSTIN and GST rate', g.info.gstRate ? 'Add the GSTIN to finish.' : 'Until this is set, bills are plain bills, not tax invoices. Ask your CA for the rate.', '#/settings', 'Settings'],
      ['staff', 'A PIN for each staff member', 'So the activity log shows who did what.', '#/staff', 'Staff'],
      ['twoStep', '2-step login for you', 'Stops anyone who learns your PIN.', '#/settings', 'Settings'],
      ['backupKey', 'Backup key', 'Create it, then save it in GitHub as BACKUP_KEY.', '#/system', 'System health'],
      ['backup', 'A nightly backup has run', g.done.backupKey ? 'Runs at 3 am. To run it now: GitHub, Actions, Nightly backup, Run workflow.' : 'Starts once the key is in GitHub.', '#/system', 'System health'],
    ]],
    ['So customers hear from you and can pay', [
      ['email', 'Email connected', 'Customers can make an account, and every bill is emailed to them. About 10 minutes, free.', '#/setup', 'Connect'],
      ['google', 'Continue with Google', 'One-tap login for customers. Free.', '#/setup', 'Connect'],
      ['whatsapp', 'WhatsApp connected', 'Bills, "ready" messages and login codes go by themselves, in Tamil or English.', '#/setup', 'Connect'],
      ['alerts', 'Booking alerts', 'An alert email or number, so you hear about every pickup booking. Works once email or WhatsApp is connected.', '#/settings', 'Settings'],
      ['upi', 'UPI ID', 'Puts a "Pay by UPI" button on every bill.', '#/settings', 'Settings'],
      ['razorpay', 'Razorpay in live mode', g.info.paymentsMode === 'test' ? 'Connected with test keys. Swap in the live keys when Razorpay approves the account.' : 'Cards and UPI, with the bill marked paid by itself.', '#/setup', 'Connect'],
      ['books', 'Opening cash and bank balance', 'Needed before the cash book and Tally export are right.', '#/books/setup', 'Books setup'],
    ]],
  ];
  const all = steps.flatMap(([, l]) => l);
  const n = all.filter(([k]) => g.done[k]).length;
  view.innerHTML = `
    <div class="phead"><div><h1>Go live</h1><p class="kicker">${g.branchName ? `${esc(g.branchName)} branch: ` : ''}${n} of ${all.length} steps done${live ? `, day ${live} since you started for real` : ''}</p></div></div>
    <div class="gbar" role="img" aria-label="${n} of ${all.length} done"><i style="width:${Math.round((n / all.length) * 100)}%"></i></div>
    <div class="card" style="margin-top:14px"><b>Paid hosting</b><p class="muted" style="margin:4px 0 10px;font-size:13.5px">On the free plan the app sleeps after 15 quiet minutes, and the next person waits up to a minute. The app cannot check this for you. In Render, open washbae, then Settings, Instance Type, and choose Starter.</p>
      <a class="btn" href="https://dashboard.render.com" target="_blank" rel="noopener">Open Render</a></div>
    ${steps.map(([title, list]) => `<h2>${title}</h2><div class="card rowsc">${list.map(([k, t, why, href, label]) => `<div class="gl ${g.done[k] ? 'ok' : ''}"><i aria-hidden="true">${g.done[k] ? '✓' : ''}</i>
      <span><b>${t}</b><small>${g.done[k] ? 'Done' : why}</small></span>${g.done[k] ? '' : `<a class="btn sm" href="${href}">${label}</a>`}</div>`).join('')}</div>`).join('')}
    ${g.wentLiveAt ? `
    <h2>First two weeks</h2>
    <div class="card"><p style="margin:0 0 8px;font-size:14px">Keep writing bills the old way as well, and compare every evening. Stop the old way when 14 days match.</p>
      ${g.days.length ? `<table class="tbl"><tr><th>Day</th><th class="r">Bills here</th><th class="r">Billed here</th></tr>${g.days.map((d) => `<tr><td>${fmtDate(d._id)}</td><td class="r">${d.bills}</td><td class="r">${rupees(d.paise)}</td></tr>`).join('')}</table>` : none('No bills yet.')}
      <p class="muted" style="font-size:12.5px;margin:10px 0 0">If a day does not match, open <a href="#/activity">Activity log</a> for that day to see what was changed, cancelled or refunded.</p></div>`
    : `
    <h2>Start for real</h2>
    <div class="card"><p style="margin:0 0 10px;font-size:14px">This deletes everything entered in ${esc(g.branchName || 'this branch')} while trying the app: <b>${g.bills} bill${g.bills === 1 ? '' : 's'}</b>, ${g.bookings} booking${g.bookings === 1 ? '' : 's'}, their payments, photos, expenses and cash entries${g.customersToo ? ', and all customers' : ''}. Your first real bill will be ${esc(g.firstBill)}. The other branch is not touched.</p>
      <p style="margin:0 0 12px;font-size:14px">Prices, staff, settings, suppliers, stock${g.customersToo ? '' : ', customers (the other branch uses them)'} and the activity log stay. It works once and cannot be undone. Import your customer list after this, not before.</p>
      <details id="freshBox"><summary class="btn">Clear the test data</summary>
        <ol style="margin:14px 0;padding-left:20px;line-height:1.8;font-size:14px"><li><a href="/api/export/backup.json" id="freshBk">Download a copy of everything</a> first.</li><li>Type START FRESH and your PIN.</li></ol>
        <div class="row"><div><label for="fconf">Type START FRESH</label><input id="fconf" type="text" autocomplete="off"></div><div><label for="fpin">Your PIN</label><input id="fpin" type="password" inputmode="numeric" autocomplete="off" maxlength="8"></div></div>
        <p class="err" id="ferr" role="alert"></p><button class="btn block" id="fgo" type="button" style="color:var(--warn);border-color:var(--warn)" disabled>Delete the test data and start</button></details></div>`}`;
  if ($('#fgo')) {
    let copied = false;
    const ready = () => ($('#fgo').disabled = !(copied && $('#fconf').value.trim().toUpperCase() === 'START FRESH' && $('#fpin').value.length >= 4));
    $('#freshBk').onclick = () => { copied = true; ready(); };
    $('#fconf').oninput = ready;
    $('#fpin').oninput = ready;
    $('#fgo').onclick = () => act(async () => {
      try { await api('/api/golive/start', { method: 'POST', body: { confirm: $('#fconf').value, pin: $('#fpin').value } }); } catch (x) { $('#ferr').textContent = x.message; throw x; }
      setQueue(queue().filter((x) => (x.branch || 'erode') !== state.branch));
      toast(`Test data cleared. The next bill is ${g.firstBill}.`);
      await golive();
    });
  }
}

// ---------- customer issues (staff) ----------
async function issues() {
  const v = state.issueView || 'open';
  const list = await api(`/api/issues?status=${v}`);
  view.innerHTML = `
    <h1>Customer <b class="p">issues</b></h1>
    <p class="kicker">Problems customers reported from their bill or account</p>
    <div class="chips" id="iv" style="margin-bottom:12px">${[['open', 'Open'], ['resolved', 'Resolved']].map(([k, t]) => `<button type="button" data-v="${k}" class="${v === k ? 'on' : ''}">${t}</button>`).join('')}</div>
    <div class="list">${list.length ? list.map((i) => `
      <div class="card">
        <div class="l1"><b>${esc(i.issueNo)} · ${esc(i.topic)}</b><span class="mono muted">${fmtTime(i.createdAt)}</span></div>
        <div class="mono muted" style="font-size:12px">${esc(i.customerName || '')} · ${esc(i.customerPhone)}${i.orderNo ? ` · ${esc(i.orderNo)}` : ''}</div>
        <p style="margin:8px 0;font-size:14px">${esc(i.message)}</p>
        ${i.photos?.length ? `<p class="mono muted" style="font-size:12px;margin:0">Photos from when the clothes came in:</p>${photoStrip(i.photos)}` : i.orderNo ? '<p class="mono muted" style="font-size:12px;margin:0 0 8px">No photos were taken for this bill.</p>' : ''}
        ${i.order ? `<a class="link" href="#/order/${esc(i.order)}" style="margin-right:14px">Open the bill</a>` : ''}
        ${i.status === 'open' ? `<div class="row"><input type="text" data-note="${i._id}" maxlength="200" placeholder="What was done (sent to the activity log)"><button class="btn black" data-res="${i._id}" type="button" style="flex:none">Mark resolved</button></div>
          <a class="link" href="https://wa.me/91${esc(i.customerPhone)}" target="_blank" rel="noopener">Reply on WhatsApp</a>`
    : `<div class="mono muted" style="font-size:12px">Resolved by ${esc(i.resolvedBy?.name || '')} · ${esc(i.resolution || '')}</div>`}
      </div>`).join('') : none(v === 'open' ? 'No open issues.' : 'Nothing resolved yet.')}</div>`;
  $('#iv').onclick = (e) => { const b = e.target.closest('[data-v]'); if (b) { state.issueView = b.dataset.v; issues(); } };
  $$('[data-res]').forEach((b) => (b.onclick = () => act(async () => {
    await api(`/api/issues/${b.dataset.res}`, { method: 'POST', body: { status: 'resolved', resolution: $(`[data-note="${b.dataset.res}"]`).value } });
    toast('Marked resolved');
    await issues();
  })));
}

async function reconcile() {
  const day = state.rcDay || ymd();
  const r = await api(`/api/reconcile?date=${day}`);
  const MODE = { cash: 'Cash', upi: 'UPI', card: 'Card', online: 'Online' };
  const ok = r.problems.length === 0;
  const onlineOk = r.online.gateway === r.online.matched;
  view.innerHTML = `
    <h1>Payments <b class="p">check</b></h1>
    <p class="kicker">${fmtDate(day)}${day === ymd() ? ' · today' : ''} · every payment matched to a bill and a receipt</p>
    <div class="card"><label for="rcd">Day</label><input id="rcd" type="date" max="${ymd()}" value="${day}"></div>
    <div class="card" style="border-color:${ok ? 'var(--line)' : 'var(--warn)'}"><b>${ok ? 'Everything matches.' : `${r.problems.length} thing${r.problems.length > 1 ? 's' : ''} to look at`}</b>
      ${ok ? '<p class="mono muted" style="font-size:13px;margin:6px 0 0">Every payment has a bill and a receipt number, and no online payment is missing.</p>'
    : `<ul class="plist">${r.problems.map((p) => `<li>${p.token ? `<a href="/b/${esc(p.token)}" target="_blank" rel="noopener">${esc(p.text)}</a>` : esc(p.text)}</li>`).join('')}</ul>`}</div>
    <div class="tiles">
      <div class="tile"><div class="k">Received</div><div class="v">${rupees(r.total)}</div><div class="s">${r.count} receipt${r.count === 1 ? '' : 's'}${r.refundedPaise ? ` · ${rupees(r.refundedPaise)} refunded` : ''}</div></div>
      ${Object.entries(MODE).map(([k, t]) => `<div class="tile"><div class="k">${t}</div><div class="v">${rupees(r.totals[k] || 0)}</div></div>`).join('')}
      <div class="tile"><div class="k">Online, gateway vs bills</div><div class="v" style="color:${onlineOk ? 'inherit' : 'var(--warn)'}">${r.online.matched} / ${r.online.gateway}</div><div class="s">${r.online.failed.length} failed · ${r.online.expired} expired links</div></div>
      <div class="tile"><div class="k">Cash drawer</div><div class="v">${r.cashClose ? (r.cashClose.differencePaise ? `${r.cashClose.differencePaise > 0 ? '+' : ''}${rupees(r.cashClose.differencePaise)}` : 'Matched') : 'Not closed'}</div><div class="s">${r.cashClose ? `counted ${rupees(r.cashClose.countedPaise)}` : '<a href="#/cashbook">close it in Cash &amp; bank</a>'}</div></div>
    </div>
    <h2>Every payment · ${r.count}</h2>
    <div class="card">${r.payments.length ? `<table class="tbl"><tr><th>Receipt</th><th>Bill</th><th>Mode</th><th class="r">Amount</th></tr>
      ${r.payments.map((p) => `<tr><td><a href="/b/${esc(p.token)}/r/${esc(p.receiptNo || '')}" target="_blank" rel="noopener" class="mono">${esc(p.receiptNo || '—')}</a><br><small class="muted">${new Date(p.at).toLocaleTimeString('en-IN', { ...IST, hour: 'numeric', minute: '2-digit' })} · ${esc(p.by || '')}</small></td>
        <td>${esc(p.orderNo)}<br><small class="muted">${esc(p.customerName)}${p.balancePaise > 0 ? ` · ${rupees(p.balancePaise)} still due` : ''}</small></td>
        <td><span class="pill ${p.mode === 'cash' ? 'received' : 'delivered'}">${MODE[p.mode] || esc(p.mode)}</span></td><td class="r">${rupees(p.amountPaise)}</td></tr>`).join('')}</table>` : none('No payments this day.')}</div>
    ${r.refunds.length ? `<h2>Refunds · ${rupees(r.refundedPaise)}</h2><div class="card"><table class="tbl"><tr><th>Refund</th><th>Bill</th><th>Mode</th><th class="r">Amount</th></tr>
      ${r.refunds.map((f) => `<tr><td class="mono">${esc(f.refundNo)}<br><small class="muted">${esc(f.by || '')} · ${esc(f.reason || '')}</small></td><td>${esc(f.orderNo)}<br><small class="muted">${esc(f.customerName)}</small></td><td>${esc((f.mode || '').toUpperCase())}</td><td class="r">−${rupees(f.amountPaise)}</td></tr>`).join('')}</table></div>` : ''}
    ${r.online.failed.length ? `<h2>Failed online payments · ${r.online.failed.length}</h2><div class="card"><table class="tbl"><tr><th>Time</th><th>Bill</th><th>Why</th><th class="r">Amount</th></tr>
      ${r.online.failed.map((f) => `<tr><td class="mono">${new Date(f.at).toLocaleTimeString('en-IN', { ...IST, hour: 'numeric', minute: '2-digit' })}</td><td>${esc(f.orderNo || '—')}</td><td>${esc(f.reason || '')}${f.method ? ` <small class="muted">(${esc(f.method)})</small>` : ''}</td><td class="r">${rupees(f.amountPaise || 0)}</td></tr>`).join('')}</table>
      <p class="mono muted" style="font-size:12px;margin:8px 0 0">No money is recorded for these. The customer can try again from the bill link.</p></div>` : ''}
    ${r.givenUnpaid.length ? `<h2>Given out with money still due · ${r.givenUnpaid.length}</h2><div class="card"><table class="tbl">${r.givenUnpaid.map((o) => `<tr><td><a href="/b/${esc(o.token)}" target="_blank" rel="noopener">${esc(o.orderNo)}</a></td><td>${esc(o.customerName)}</td><td class="r">${rupees(o.balancePaise)}</td></tr>`).join('')}</table></div>` : ''}`;
  $('#rcd').onchange = (e) => { state.rcDay = e.target.value; reconcile(); };
}

async function cashbook() {
  const day = state.cbDay || ymd();
  const r = await api(`/api/cashbook?from=${day}&to=${day}`);
  const today = day === ymd();
  view.innerHTML = `
    <h1>Cash <b class="p">&amp; bank</b></h1>
    <p class="kicker">${fmtDate(day)}${today ? ' · today' : ''}</p>
    ${r.setup ? '' : '<div class="card" style="border-color:var(--pink-line);background:var(--pink-soft)"><b>Set your opening balances first.</b><p class="mono" style="font-size:13px;margin:6px 0 0">Enter the cash in the drawer and the bank balance on the day you start, in <a href="#/books/setup">Books › Setup</a>. Until then, balances start from zero.</p></div>'}
    <div class="card"><label for="cbd">Day</label><input id="cbd" type="date" max="${ymd()}" value="${day}"></div>
    <div class="tiles">
      <div class="tile"><div class="k">Cash in hand</div><div class="v">${rupees(r.closing.cash)}</div><div class="s">opened at ${rupees(r.opening.cash)}</div></div>
      <div class="tile"><div class="k">${esc(r.bankName)}</div><div class="v">${rupees(r.closing.bank)}</div><div class="s">opened at ${rupees(r.opening.bank)}</div></div>
      <div class="tile"><div class="k">Cash in / out</div><div class="v">${rupees(r.totals.cash.in)}</div><div class="s">out ${rupees(r.totals.cash.out)}</div></div>
      <div class="tile"><div class="k">Bank in / out</div><div class="v">${rupees(r.totals.bank.in)}</div><div class="s">out ${rupees(r.totals.bank.out)}</div></div>
    </div>
    <h2>Close the cash drawer</h2>
    <div class="card">${r.close ? `<div class="kv"><span>Expected</span><span>${rupees(r.close.expectedPaise)}</span></div><div class="kv"><span>Counted</span><span>${rupees(r.close.countedPaise)}</span></div>
      <div class="kv"><span><b>Difference</b></span><span><b style="color:${r.close.differencePaise ? 'var(--warn)' : 'inherit'}">${r.close.differencePaise > 0 ? '+' : ''}${rupees(r.close.differencePaise)}</b></span></div>
      <p class="mono muted" style="font-size:12px;margin:8px 0 0">Closed by ${esc(r.close.by?.name || '')}${r.close.note ? ' · ' + esc(r.close.note) : ''}</p>`
      : `<form id="ccf"><p class="mono muted" style="font-size:13px;margin:0 0 10px">The books say <b>${rupees(r.closing.cash)}</b> should be in the drawer. Count it and enter what is really there.</p>
      <div class="row"><div><label for="ccn">Cash counted ₹</label><input id="ccn" type="text" inputmode="decimal" required></div><div><label for="ccnote">Note</label><input id="ccnote" type="text" maxlength="120" placeholder="optional"></div></div>
      <button class="btn black block" style="margin-top:12px">Close ${today ? "today's" : 'this day\'s'} cash</button></form>`}</div>
    <h2>Money moved without a bill</h2>
    <form class="card" id="mf">
      <div class="row"><div><label for="mt">What happened</label><select id="mt"><option value="deposit">Cash deposited in bank</option><option value="withdraw">Cash withdrawn from bank</option><option value="drawings">Owner took money for personal use</option><option value="capital">Owner put money into the shop</option><option value="income">Other income (scrap sale, interest)</option></select></div>
        <div><label for="ma">Amount ₹</label><input id="ma" type="text" inputmode="decimal" required></div></div>
      <div class="row" style="margin-top:12px"><div id="maccW"><label>Cash or bank</label>${seg('macc', [['cash', 'Cash'], ['bank', 'Bank']], 'cash')}</div><div><label for="mn">Note</label><input id="mn" type="text" maxlength="120"></div></div>
      <button class="btn primary block" style="margin-top:12px">Record on ${fmtDate(day)}</button>
    </form>
    <h2>Every entry · ${r.lines.length}</h2>
    <div class="card">${r.lines.length ? `<table class="tbl"><tr><th>Time</th><th>Entry</th><th></th><th class="r">In</th><th class="r">Out</th><th class="r">Balance</th></tr>
      ${r.lines.map((l) => `<tr><td class="mono">${new Date(l.at).toLocaleTimeString('en-IN', { ...IST, hour: 'numeric', minute: '2-digit' })}</td><td>${esc(l.text)}<br><small class="muted">${esc(l.ref)}</small></td><td><span class="pill ${l.account === 'cash' ? 'received' : 'delivered'}">${l.account === 'cash' ? 'Cash' : 'Bank'}</span></td>
        <td class="r">${l.amountPaise > 0 ? rupees(l.amountPaise) : ''}</td><td class="r">${l.amountPaise < 0 ? rupees(-l.amountPaise) : ''}</td><td class="r mono">${rupees(l.balancePaise)}</td></tr>`).join('')}</table>` : none('No money moved this day.')}</div>`;
  $('#cbd').onchange = (e) => { state.cbDay = e.target.value; cashbook(); };
  let acc = 'cash';
  segOn('macc', (v) => { acc = v; });
  const maccShow = () => $('#maccW').classList.toggle('hidden', ['deposit', 'withdraw'].includes($('#mt').value));
  $('#mt').onchange = maccShow;
  maccShow();
  $('#mf').onsubmit = (e) => {
    e.preventDefault();
    act(async () => {
      await api('/api/cash-entries', { method: 'POST', body: { type: $('#mt').value, account: acc, amount: $('#ma').value, note: $('#mn').value, date: day } });
      toast('Recorded');
      await cashbook();
    });
  };
  $('#ccf') && ($('#ccf').onsubmit = (e) => {
    e.preventDefault();
    act(async () => {
      const c = await api('/api/cash-close', { method: 'POST', body: { day, counted: $('#ccn').value, note: $('#ccnote').value } });
      toast(c.differencePaise ? `Closed · difference ${rupees(c.differencePaise)} booked` : 'Closed · cash matches');
      await cashbook();
    });
  });
}

async function stock() {
  const owner = isOwner();
  const r = await api('/api/stock');
  const low = r.items.filter((i) => i.reorderAt > 0 && i.qty <= i.reorderAt);
  view.innerHTML = `
    <h1>Stock</h1>
    <p class="kicker">${r.items.length} supplies${low.length ? ` · <b style="color:var(--warn)">${low.length} running low</b>` : ''}</p>
    <div class="list">${r.items.map((i) => `
      <div class="o">
        <div class="l1"><span><b>${esc(i.name)}</b></span><span class="mono"><b>${Number(i.qty.toFixed(3))} ${esc(i.unit)}</b></span></div>
        <div class="l2"><span>${i.reorderAt ? `Reorder at ${i.reorderAt} ${esc(i.unit)}` : 'No reorder level'}</span>${i.reorderAt && i.qty <= i.reorderAt ? '<span class="pill received">Buy more</span>' : ''}</div>
        <div class="row" style="margin-top:10px"><button class="btn black" data-use="${i._id}" data-unit="${esc(i.unit)}">Used some</button>${owner ? `<button class="btn ghost" data-adj="${i._id}" data-unit="${esc(i.unit)}">Correct count</button>` : ''}</div>
      </div>`).join('') || '<p class="empty">No stock items yet.</p>'}</div>
    ${owner ? `<h2>Add a supply to track</h2>
    <form class="card" id="stf"><div class="row"><div><label for="stn">Item</label><input id="stn" type="text" maxlength="60" required placeholder="e.g. Detergent powder"></div><div><label for="stu">Unit</label><input id="stu" type="text" maxlength="12" value="kg"></div></div>
      <div class="field" style="margin-top:12px"><label for="str">Warn me when it falls to</label><input id="str" type="text" inputmode="decimal" placeholder="e.g. 5"></div>
      <button class="btn primary block">Add item</button>
      <p class="mono muted" style="font-size:12px;margin:8px 0 0">Stock goes up when you add a detergent or packaging bill and pick the item. Staff record what they use.</p></form>` : ''}
    <h2>Recent movements</h2>
    <div class="card">${r.moves.map((m) => `<div class="kv"><span>${fmtTime(m.at)} · ${esc(m.item.name)} · ${m.kind === 'in' ? 'Bought' : m.kind === 'use' ? 'Used' : 'Corrected'}${m.ref ? ` (${esc(m.ref)})` : ''}${m.by?.name ? ` · ${esc(m.by.name)}` : ''}${m.note ? ` · ${esc(m.note)}` : ''}</span><span class="mono">${m.qty > 0 ? '+' : ''}${Number(m.qty.toFixed(3))} ${esc(m.item.unit)}</span></div>`).join('') || none('Nothing yet.')}</div>`;
  $$('[data-use]').forEach((b) => { b.onclick = () => act(async () => {
    const qty = prompt(`How much was used (${b.dataset.unit})?`);
    if (!qty) return;
    await api(`/api/stock/${b.dataset.use}/move`, { method: 'POST', body: { kind: 'use', qty } });
    toast('Recorded');
    await stock();
  }); });
  $$('[data-adj]').forEach((b) => { b.onclick = () => act(async () => {
    const qty = prompt(`Add or remove how much (${b.dataset.unit})? Use a minus sign to remove, e.g. -2`);
    if (!qty) return;
    const note = prompt('Reason (e.g. counted the store room)') || '';
    await api(`/api/stock/${b.dataset.adj}/move`, { method: 'POST', body: { kind: 'adjust', qty, note } });
    toast('Corrected');
    await stock();
  }); });
  $('#stf') && ($('#stf').onsubmit = (e) => {
    e.preventDefault();
    act(async () => {
      await api('/api/stock', { method: 'POST', body: { name: $('#stn').value, unit: $('#stu').value, reorderAt: $('#str').value } });
      toast('Item added');
      await stock();
    });
  });
}

async function books(tab) {
  const t = ['pnl', 'gst', 'tally', 'staff', 'setup'].includes(tab) ? tab : 'pnl';
  view.innerHTML = `
    <h1>Books, <b class="p">GST &amp; Tally</b></h1>
    <p class="kicker">Profit, GST returns and the file for your CA</p>
    <div class="chips" id="btabs">${[['pnl', 'Profit & loss'], ['gst', 'GST'], ['tally', 'Tally export'], ['staff', 'Staff money'], ['setup', 'Setup']].map(([k, n]) => `<a class="tab ${k === t ? 'on' : ''}" href="#/books/${k}">${n}</a>`).join('')}</div>
    <div id="bbody" style="margin-top:12px"><p class="empty">Loading…</p></div>`;
  await ({ pnl: booksPnl, gst: booksGst, tally: booksTally, staff: booksStaff, setup: booksSetup })[t]();
}

async function booksPnl() {
  const p = state.bPeriod || 'month';
  const [from, to] = periodFor(p);
  const r = await api(`/api/books/pnl?from=${from}&to=${to}`);
  const line = (k, v, strong = false, neg = false) => `<div class="kv"><span>${strong ? `<b>${k}</b>` : k}</span><span class="mono">${strong ? '<b>' : ''}${neg && v ? '− ' : ''}${rupees(Math.abs(v))}${strong ? '</b>' : ''}</span></div>`;
  const direct = r.lines.filter((l) => l.kind === 'direct');
  const indirect = r.lines.filter((l) => l.kind === 'indirect');
  $('#bbody').innerHTML = `
    <div class="card">${periodPicker('bp', p)}</div>
    <div class="card dark hero" style="margin-top:12px"><div class="k">Net profit · ${fmtDate(from)} to ${fmtDate(to)}</div><div class="v">${r.netProfitPaise < 0 ? '− ' : ''}${rupees(Math.abs(r.netProfitPaise))}</div>
      <div class="s">${r.bills} bills · sales ${rupees(r.salesPaise)} · spent ${rupees(r.directPaise + r.indirectPaise)}</div></div>
    <div class="card" style="margin-top:12px">
      ${line('Laundry sales (before GST)', r.salesPaise)}
      ${r.discountPaise ? `<p class="mono muted" style="font-size:12px;margin:0 0 6px">After ${rupees(r.discountPaise)} of discounts</p>` : ''}
      ${direct.map((l) => line(esc(l.label), l.paise, false, true)).join('')}
      ${line('Gross profit', r.grossProfitPaise, true)}
      ${r.otherIncomePaise ? line('Other income', r.otherIncomePaise) : ''}
      ${r.cashDiffPaise ? line(r.cashDiffPaise > 0 ? 'Cash excess' : 'Cash short', r.cashDiffPaise, false, r.cashDiffPaise < 0) : ''}
      ${indirect.map((l) => line(esc(l.label), l.paise, false, true)).join('')}
      ${line('Net profit', r.netProfitPaise, true, r.netProfitPaise < 0)}
    </div>
    <h2>Not counted as expenses</h2>
    <div class="card">${line('Machines & equipment bought', r.assetsPaise)}${line('Advances given to staff', r.advancesPaise)}${line('Owner drawings', r.drawingsPaise)}
      <p class="mono muted" style="font-size:12px;margin:8px 0 0">Figures leave out GST you collect and GST you can claim back. Depreciation and the balance sheet are done by your CA in Tally.</p></div>`;
  wirePeriod('bp', () => books('pnl'));
}

async function booksGst() {
  const month = state.gMonth || ymd().slice(0, 7);
  const g = await api(`/api/books/gst?month=${month}`);
  const tr = (cells) => `<tr>${cells.map((c, i) => `<td class="${i ? 'r' : ''}">${c}</td>`).join('')}</tr>`;
  $('#bbody').innerHTML = `
    <div class="card"><label for="gm">Month</label><input id="gm" type="month" max="${ymd().slice(0, 7)}" value="${month}"></div>
    ${!g.shopGstin || !g.gstRate ? `<div class="card" style="border-color:var(--pink-line);background:var(--pink-soft);margin-top:12px"><b>${!g.shopGstin ? 'Add your GSTIN' : 'Bills are going out without GST'}</b><p class="mono" style="font-size:13px;margin:6px 0 0">${!g.shopGstin ? 'Enter the shop GSTIN' : 'Set the GST rate (usually 18% for laundry)'} in <a href="#/settings">Settings</a> so every bill is a proper tax invoice.</p></div>` : ''}
    <div class="tiles" style="margin-top:12px">
      <div class="tile"><div class="k">GST collected</div><div class="v">${rupees(g.out.cgstPaise + g.out.sgstPaise)}</div><div class="s">on ${rupees(g.out.taxablePaise)} of sales</div></div>
      <div class="tile"><div class="k">GST credit (ITC)</div><div class="v">${rupees(g.in.cgstPaise + g.in.sgstPaise + g.in.igstPaise)}</div><div class="s">${g.itc.length} supplier bill${g.itc.length === 1 ? '' : 's'}</div></div>
      <div class="tile accent"><div class="k">To pay (estimate)</div><div class="v">${rupees(g.pay.cgstPaise + g.pay.sgstPaise + g.pay.igstPaise)}</div><div class="s">CGST ${rupees(g.pay.cgstPaise)} · SGST ${rupees(g.pay.sgstPaise)}</div></div>
    </div>
    <a class="btn black block" href="/api/books/gst.csv?month=${month}" style="margin-top:12px">Download GST working for ${month} (Excel CSV)</a>
    <h2>GSTR-1 · B2B invoices · ${g.b2b.length}</h2>
    <div class="card">${g.b2b.length ? `<table class="tbl"><tr><th>Customer</th><th class="r">Bill</th><th class="r">Taxable</th><th class="r">CGST</th><th class="r">SGST</th></tr>${g.b2b.map((x) => tr([`${esc(x.name)}<br><small class="muted">${esc(x.gstin)}</small>`, esc(x.invoiceNo), rupees(x.taxablePaise), rupees(x.cgstPaise), rupees(x.sgstPaise)])).join('')}</table>` : none('No bills to GST-registered customers.')}</div>
    <h2>GSTR-1 · B2C (small)</h2>
    <div class="card">${g.b2cs.length ? `<table class="tbl"><tr><th>Rate</th><th class="r">Bills</th><th class="r">Taxable</th><th class="r">CGST</th><th class="r">SGST</th></tr>${g.b2cs.map((x) => tr([`${x.rate}%`, x.count, rupees(x.taxablePaise), rupees(x.cgstPaise), rupees(x.sgstPaise)])).join('')}</table>` : none('No GST bills this month.')}</div>
    <h2>SAC summary and documents</h2>
    <div class="card">${g.hsn.map((x) => `<div class="kv"><span>SAC ${esc(x.sac)} · ${x.rate}% · ${x.count} bills</span><span class="mono">${rupees(x.taxablePaise)} + ${rupees(x.cgstPaise + x.sgstPaise)}</span></div>`).join('') || none('Nothing to report.')}
      ${g.docs.map((x) => `<div class="kv"><span>Bill numbers used</span><span class="mono">${esc(x.from)} to ${esc(x.to)} · ${x.total} (${x.cancelled} cancelled)</span></div>`).join('')}
      ${g.nonGstCount ? `<p class="mono muted" style="font-size:12px;margin:8px 0 0">${g.nonGstCount} bills worth ${rupees(g.nonGstPaise)} had no GST and are left out.</p>` : ''}</div>
    <h2>Input tax credit · ${g.itc.length}</h2>
    <div class="card">${g.itc.length ? `<table class="tbl"><tr><th>Supplier</th><th class="r">Bill</th><th class="r">Taxable</th><th class="r">GST</th></tr>${g.itc.map((x) => tr([`${esc(x.name)}<br><small class="muted">${esc(x.gstin)}</small>`, esc(x.billNo), rupees(x.taxablePaise), rupees(x.cgstPaise + x.sgstPaise + x.igstPaise)])).join('')}</table>` : none('No purchase bills with GST credit this month.')}
      <p class="mono muted" style="font-size:12px;margin:8px 0 0">Your CA checks these against GSTR-2B before claiming. "To pay" is an estimate; the CA files the return.</p></div>`;
  $('#gm').onchange = (e) => { state.gMonth = e.target.value; books('gst'); };
}

async function booksTally() {
  const p = state.bPeriod || 'last';
  const [from, to] = periodFor(p);
  const [pre, log] = await Promise.all([api(`/api/books/tally.xml?from=${from}&to=${to}&preview=1`), api('/api/books/tally-log')]);
  const q = `from=${from}&to=${to}`;
  $('#bbody').innerHTML = `
    <div class="card">${periodPicker('tp', p)}</div>
    <div class="card" style="margin-top:12px">
      <div class="kv"><span><b>${pre.total} vouchers</b> · ${fmtDate(from)} to ${fmtDate(to)}</span><span></span></div>
      <p class="mono" style="font-size:13px;margin:4px 0 0">${Object.entries(pre.count).map(([k, n]) => `${n} ${k}`).join(' · ') || 'Nothing in this period.'}</p>
      ${pre.overlaps.length ? `<p class="mono" style="font-size:13px;margin:10px 0 0;color:var(--warn)">Already exported: ${pre.overlaps.map((x) => `${fmtDate(x.from)} to ${fmtDate(x.to)}`).join(', ')}. Importing the same days again creates duplicates in Tally.</p>` : ''}
      <a class="btn black block" id="txv" href="/api/books/tally.xml?${q}" style="margin-top:12px">Download vouchers for Tally (XML)</a>
      <a class="btn ghost block" href="/api/books/tally.xml?${q}&what=masters" style="margin-top:8px">Download ledgers (first time, or after adding suppliers)</a>
    </div>
    <h2>How your CA imports it</h2>
    <div class="card"><ol style="margin:0;padding-left:20px;line-height:1.7;font-size:14px">
      <li>First time only: in TallyPrime, open the company and use <b>Import › Masters</b> with the ledgers file.</li>
      <li>Then <b>Import › Transactions</b> with the vouchers file. Tally shows how many vouchers came in.</li>
      <li>Do it once a month for the month just finished. Bills, receipts, expenses, supplier payments and cash deposits all come in.</li>
      <li>Ledger names can be changed to match the CA's company in <a href="#/books/setup">Setup</a>. Try the first import on a copy of the company.</li>
    </ol></div>
    <h2>Past exports</h2>
    <div class="card">${log.map((x) => `<div class="kv"><span>${fmtDate(x.from)} to ${fmtDate(x.to)} · ${x.vouchers} vouchers · ${esc(x.by?.name || '')}</span><span class="mono">${fmtTime(x.at)}</span></div>`).join('') || none('Not exported yet.')}</div>`;
  wirePeriod('tp', () => books('tally'));
  $('#txv').onclick = () => setTimeout(() => books('tally'), 1500);
}

async function booksStaff() {
  const rows = await api('/api/staff-money');
  $('#bbody').innerHTML = `
    <p class="mono muted" style="font-size:13px;margin:0 0 10px">Pay salaries and give advances from <a href="#/expenses">Expenses</a> (choose "Salary & wages" or "Staff advance"). When paying salary you can recover part of an advance.</p>
    <div class="list">${rows.map((r) => `
      <div class="o"><div class="l1"><span><b>${esc(r.name)}</b></span><span class="mono">${r.balancePaise ? `<b style="color:var(--warn)">${rupees(r.balancePaise)} advance</b>` : 'No advance'}</span></div>
      <div class="l2"><span>Salary paid ${rupees(r.salaryPaise)}${r.lastSalary ? ` · last ${fmtDate(r.lastSalary)}` : ''}</span><span>Advances ${rupees(r.advancePaise)} · back ${rupees(r.recoveredPaise)}</span></div></div>`).join('') || '<p class="empty">No salaries or advances recorded yet.</p>'}</div>`;
}

async function booksSetup() {
  const s = await api('/api/books/settings');
  state.bState = s.state;
  $('#bbody').innerHTML = `
    <form class="card" id="bsf">
      <p class="mono muted" style="font-size:13px;margin:0 0 12px">Pick the day you start keeping books here (for example 1 April, or the 1st of next month) and enter the money you had that morning.</p>
      <div class="row"><div><label for="bsd">Books start on</label><input id="bsd" type="date" value="${esc(s.startDate)}"></div><div><label for="bbn">Bank account name</label><input id="bbn" type="text" maxlength="60" placeholder="e.g. IOB Current A/c" value="${esc(s.bankName)}"></div></div>
      <div class="row" style="margin-top:12px"><div><label for="boc">Cash in drawer that day ₹</label><input id="boc" type="text" inputmode="decimal" value="${amountInput(s.openingCashPaise)}"></div><div><label for="bob">Bank balance that day ₹</label><input id="bob" type="text" inputmode="decimal" value="${amountInput(s.openingBankPaise)}"></div></div>
      <div class="row" style="margin-top:12px"><div><label for="bsac">SAC code</label><input id="bsac" type="text" maxlength="8" value="${esc(s.sac)}"></div><div><label for="bst">State</label><input id="bst" type="text" maxlength="40" value="${esc(s.state)}"></div></div>
      <div class="field" style="margin-top:12px"><label for="btc">Company name in Tally <span class="muted">(exactly as your CA has it)</span></label><input id="btc" type="text" maxlength="80" value="${esc(s.tallyCompany)}"></div>
      <label>Customers in Tally</label>${seg('bcm', [['single', 'One "Laundry Customers" ledger'], ['each', 'A ledger per customer']], s.customerMode)}
      <p class="mono muted" style="font-size:12px;margin:6px 0 0">GST-registered customers always get their own ledger with their GSTIN.</p>
      <details style="margin-top:14px"><summary><b>Tally ledger names</b> <span class="muted">(change them to match your CA's names)</span></summary>
        <table class="tbl" style="margin-top:10px"><tr><th>Used for</th><th>Tally group</th><th>Ledger name</th></tr>
        ${s.ledgers.map((l) => `<tr><td>${esc(l.label)}</td><td class="muted">${esc(l.group)}</td><td><input type="text" maxlength="60" data-led="${l.key}" value="${esc(l.value)}"></td></tr>`).join('')}</table></details>
      <button class="btn primary block" style="margin-top:14px">Save setup</button>
    </form>`;
  let mode = s.customerMode;
  segOn('bcm', (v) => { mode = v; });
  $('#bsf').onsubmit = (e) => {
    e.preventDefault();
    act(async () => {
      const ledgers = Object.fromEntries($$('[data-led]').map((i) => [i.dataset.led, i.value]));
      await api('/api/books/settings', { method: 'PATCH', body: { startDate: $('#bsd').value, bankName: $('#bbn').value, openingCash: $('#boc').value, openingBank: $('#bob').value, sac: $('#bsac').value, state: $('#bst').value, tallyCompany: $('#btc').value, customerMode: mode, ledgers } });
      toast('Saved');
    });
  };
}

// ---------- offline billing: bills are kept on this device when the internet drops, and sync by themselves ----------
const Q_KEY = 'wb-offline-bills';
const queue = () => store.get(Q_KEY, []);
const setQueue = (q) => { store.set(Q_KEY, q); queueBadge(); };
function queueAdd(item) {
  const q = queue().filter((x) => x.clientId !== item.clientId);
  const n = store.get('wb-offline-seq', 0) + 1;
  store.set('wb-offline-seq', n);
  q.push({ ...item, tempNo: `OFF-${String(n).padStart(3, '0')}` });
  if (!store.set(Q_KEY, q)) throw new Error('This phone could not save the bill. Free some space and try again.');
  queueBadge();
}
function billPreview(body) {
  const byId = new Map(state.prices.map((p) => [String(p._id), p]));
  const items = body.items.map(({ code, qty }) => { const p = byId.get(String(code)); return { name: `${p?.name || 'Item'} – ${p?.group || ''}`, qty, unitPaise: p?.pricePaise || 0, linePaise: (p?.pricePaise || 0) * qty }; });
  const gross = items.reduce((n, i) => n + i.linePaise, 0);
  const discount = Math.min(gross, Math.round(Number(String(body.discount || '0').replace(/[,₹\s]/g, '')) * 100) || 0);
  const t = totals(gross, discount);
  const paid = body.payment ? Math.round(Number(String(body.payment.amount).replace(/[,₹\s]/g, '')) * 100) || 0 : 0;
  return { name: body.customerName, phone: body.customerPhone, items, gross, discount, total: t.total, gst: t.gst, paid, mode: body.payment?.mode };
}
let syncing = false;
async function syncQueue({ quiet = false } = {}) {
  if (syncing || !state.user) return;
  const q = queue();
  if (!q.length) return queueBadge();
  syncing = true;
  let synced = 0;
  try {
    for (const item of q) {
      try {
        const made = await api('/api/orders', { method: 'POST', body: item.body, branch: item.branch });
        if (made?._id) await linkPhotos(item.clientId, made._id).catch(() => {});
        setQueue(queue().filter((x) => x.clientId !== item.clientId));
        synced += 1;
      } catch (e) {
        if (e.offline) break;
        setQueue(queue().map((x) => (x.clientId === item.clientId ? { ...x, error: e.message } : x)));
      }
    }
  } finally { syncing = false; }
  if (synced && !quiet) toast(`${synced} offline bill${synced === 1 ? '' : 's'} synced`);
  if (synced && location.hash.startsWith('#/queued')) queued();
  queueBadge();
}
function queueBadge() {
  let el = $('#qbadge');
  if (!el) { el = Object.assign(document.createElement('a'), { id: 'qbadge', href: '#/queued' }); document.body.append(el); }
  const n = queue().length;
  const offline = navigator.onLine === false;
  el.className = n || offline ? 'qbadge on' : 'qbadge';
  el.textContent = n ? `${n} bill${n === 1 ? '' : 's'} waiting to sync${offline ? ' · offline' : ''}` : offline ? 'Offline · bills will be saved on this phone' : '';
}
window.addEventListener('online', () => { queueBadge(); syncQueue(); });
window.addEventListener('offline', queueBadge);
setInterval(() => { if (queue().length && navigator.onLine !== false) syncQueue({ quiet: false }); }, 30000);

async function queued(arg) {
  const q = queue();
  view.innerHTML = `
    <h1>Bills <b class="p">waiting to sync</b></h1>
    <p class="kicker">${q.length ? 'Saved on this phone while the internet was down. They get real bill numbers when they sync.' : 'Nothing waiting. All bills are on the server.'}</p>
    ${q.length ? '<button class="btn black block" id="syncNow">Sync now</button>' : '<a class="btn block" href="#/new">New bill</a>'}
    <div class="list" style="margin-top:12px">${q.map((x) => `
      <div class="o${x.clientId === arg ? ' hl' : ''}">
        <div class="l1"><span><b class="mono">${esc(x.tempNo)}</b> · ${esc(x.preview.name)} · <span class="mono">${esc(x.preview.phone)}</span></span><span class="mono"><b>${rupees(x.preview.total)}</b></span></div>
        <div class="l2"><span>${x.preview.items.reduce((n, i) => n + i.qty, 0)} pcs · saved ${fmtTime(x.offlineAt)}${x.by ? ` by ${esc(x.by)}` : ''}${x.branch ? ` · ${esc(branchName(x.branch))}` : ''}</span>${x.preview.paid ? `<span>paid ${rupees(x.preview.paid)} ${esc((x.preview.mode || '').toUpperCase())}</span>` : ''}</div>
        ${x.error ? `<div class="l2"><span style="color:var(--warn)">Could not sync: ${esc(x.error)}</span></div>` : ''}
        <div class="row" style="margin-top:10px"><button class="btn" data-print="${esc(x.clientId)}">Print slip</button>${x.error ? `<button class="btn ghost" data-drop="${esc(x.clientId)}">Remove</button>` : ''}</div>
      </div>`).join('')}</div>`;
  $('#syncNow') && ($('#syncNow').onclick = () => act(async () => { await syncQueue(); if (queue().length && navigator.onLine === false) toast('Still offline', true); }));
  $$('[data-print]').forEach((b) => { b.onclick = () => { const x = queue().find((i) => i.clientId === b.dataset.print); if (x) printReceipt(receiptFromQueued(x)); }; });
  $$('[data-drop]').forEach((b) => { b.onclick = () => {
    if (!confirm('Remove this bill from the phone? It was never saved on the server. Write it again from New bill if needed.')) return;
    setQueue(queue().filter((i) => i.clientId !== b.dataset.drop));
    pendingPhotos().then((all) => all.filter((p) => p.clientId === b.dataset.drop).forEach((p) => dropPhoto(p.key)));
    queued();
  }; });
}

// ---------- receipts for thermal printers (58 / 80 mm) ----------
const printPrefs = () => ({ width: 58, method: 'system', auto: false, qr: true, copies: 1, ...store.get('wb-printer', {}) });
function receiptFromOrder(o) {
  const s = { ...state.shop, ...o.shopAt };
  return {
    shop: s.shopName || 'Washbae', head: [s.place || s.address, s.phone && `Ph: ${s.phone}`, o.gstin && `GSTIN: ${o.gstin}`, s.hours && `Open ${s.hours}`].filter(Boolean),
    title: o.gstPaise > 0 ? 'TAX INVOICE' : 'BILL', no: o.orderNo, date: o.createdAt,
    customer: o.customerName, phone: o.customerPhone, custGstin: o.customerGstin,
    items: o.items.map((i) => ({ name: i.name, qty: i.qty, unitPaise: i.unitPaise, linePaise: i.linePaise })),
    grossPaise: o.grossPaise ?? o.totalPaise, discountPaise: o.discountPaise || 0, gstRate: o.gstRate || 0, taxablePaise: o.taxablePaise, cgstPaise: o.cgstPaise || 0, sgstPaise: o.sgstPaise || 0,
    pieces: pieces(o), paidBy: [...new Set((o.payments || []).map((p) => p.mode.toUpperCase()))].join('+'), staff: o.createdBy?.name, notes: o.notes,
    totalPaise: o.totalPaise, paidPaise: o.paidPaise || 0, balancePaise: o.balancePaise, due: o.dueDate, link: o.billUrl, foot: s.billFooter || '',
  };
}
function receiptFromQueued(x) {
  const s = { ...state.shop, ...x.shopAt };
  const p = x.preview;
  return {
    shop: s.shopName || 'Washbae', head: [s.place || s.address, s.phone && `Ph: ${s.phone}`].filter(Boolean), title: 'PROVISIONAL SLIP', no: x.tempNo, date: x.offlineAt,
    customer: p.name, phone: p.phone, items: p.items, grossPaise: p.gross, discountPaise: p.discount, gstRate: p.gst ? s.gstRate : 0, gstPaiseTotal: p.gst,
    totalPaise: p.total, paidPaise: p.paid, balancePaise: p.total - p.paid, foot: 'Saved offline. Your final bill number comes on WhatsApp/SMS once we are back online.', provisional: true,
  };
}
const asc = (v) => String(v ?? '').replace(/₹/g, 'Rs.').replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^\x20-\x7E]/g, '');
const rs = (p) => `Rs.${(p / 100).toFixed(2).replace(/\.00$/, '')}`;
const dt = (d) => new Date(d).toLocaleString('en-IN', { ...IST, day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
function receiptLines(r, cols) {
  const L = [];
  const lr = (l, rgt, o = {}) => { l = asc(l); rgt = asc(rgt); const room = cols - rgt.length - 1; L.push({ t: (l.length > room ? l.slice(0, room) : l).padEnd(room) + ' ' + rgt, ...o }); };
  const center = (t, o = {}) => L.push({ t: asc(t).slice(0, o.big ? Math.floor(cols / 2) : cols), center: true, ...o });
  const rule = () => L.push({ t: '-'.repeat(cols) });
  center(r.shop, { big: true, bold: true });
  const wrapWords = (t) => { const out = []; let line = ''; for (const w of asc(t).split(/\s+/)) { if (!w) continue; if ((line ? line.length + 1 : 0) + w.length > cols) { if (line) out.push(line); line = w.slice(0, cols); } else line = line ? `${line} ${w}` : w; } if (line) out.push(line); return out; };
  r.head.forEach((h) => wrapWords(h).forEach((x) => center(x)));
  rule();
  center(r.title, { bold: true });
  if (r.copy) center(r.copy);
  lr(`No: ${r.no}`, '', { bold: true });
  L.push({ t: asc(dt(r.date)) });
  L.push({ t: asc(`${r.customer}  ${r.phone || ''}`).slice(0, cols) });
  if (r.custGstin) L.push({ t: asc(`GSTIN: ${r.custGstin}`) });
  rule();
  r.items.forEach((i) => { L.push({ t: asc(i.name).slice(0, cols) }); lr(`  ${i.qty} x ${rs(i.unitPaise)}`, rs(i.linePaise)); });
  rule();
  if (r.discountPaise) { lr('Subtotal', rs(r.grossPaise)); lr('Discount', `-${rs(r.discountPaise)}`); }
  if (r.gstRate && r.taxablePaise != null) { lr('Taxable value', rs(r.taxablePaise)); lr(`CGST ${r.gstRate / 2}%`, rs(r.cgstPaise)); lr(`SGST ${r.gstRate / 2}%`, rs(r.sgstPaise)); }
  else if (r.gstPaiseTotal) lr(`incl. GST ${r.gstRate}%`, rs(r.gstPaiseTotal));
  lr('TOTAL', rs(r.totalPaise), { bold: true });
  if (r.pieces) lr('Pieces', String(r.pieces));
  if (r.paidPaise) lr(`Paid${r.paidBy ? ` (${r.paidBy})` : ''}`, rs(r.paidPaise));
  lr('Balance', rs(r.balancePaise), { bold: true });
  if (r.due) L.push({ t: asc(`Ready by: ${fmtDate(r.due)}`), bold: true });
  if (r.notes) wrapWords(`Notes: ${r.notes}`).forEach((x) => L.push({ t: x }));
  if (r.staff) L.push({ t: asc(`Billed by: ${r.staff}`).slice(0, cols) });
  rule();
  if (r.foot) wrapWords(r.foot).forEach((x) => center(x));
  return L;
}
function escpos(r, prefs) {
  const cols = prefs.width === 80 ? 48 : 32;
  const out = [0x1b, 0x40, 0x1b, 0x74, 0x00];
  const bytes = (s) => { for (const ch of asc(s)) out.push(ch.charCodeAt(0)); };
  for (const l of receiptLines(r, cols)) {
    out.push(0x1b, 0x61, l.center ? 1 : 0, 0x1b, 0x45, l.bold ? 1 : 0, 0x1d, 0x21, l.big ? 0x11 : 0x00);
    bytes(l.t);
    out.push(0x0a);
  }
  out.push(0x1d, 0x21, 0x00, 0x1b, 0x45, 0x00);
  if (prefs.qr && r.link) {
    out.push(0x1b, 0x61, 1, ...qrBytes(r.link, prefs.width === 80 ? 6 : 5));
    out.push(0x0a);
    bytes('Scan to track your order');
    out.push(0x0a);
  }
  out.push(...CUT);
  return out;
}
const CUT = [0x1b, 0x64, 0x04, 0x1d, 0x56, 0x42, 0x00]; // feed and cut (printers without a cutter ignore it)
const qrBytes = (text, size) => {
  const data = [...asc(text)].map((c) => c.charCodeAt(0));
  const len = data.length + 3;
  return [0x1d, 0x28, 0x6b, 4, 0, 0x31, 0x41, 0x32, 0, 0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x43, size, 0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x45, 0x31,
    0x1d, 0x28, 0x6b, len & 0xff, len >> 8, 0x31, 0x50, 0x30, ...data, 0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x51, 0x30];
};
/** One small tag per piece for the receipt printer: bill number, name, garment, "piece 3 of 8", ready date and a code to scan. */
function tagBytes(o, width) {
  const cols = width === 80 ? 48 : 32;
  const all = o.items.flatMap((i) => Array.from({ length: i.qty }, () => i.name));
  const out = [0x1b, 0x40, 0x1b, 0x74, 0x00];
  const line = (t, big, bold) => { out.push(0x1b, 0x45, bold ? 1 : 0, 0x1d, 0x21, big ? 0x11 : 0); for (const ch of asc(t).slice(0, big ? Math.floor(cols / 2) : cols)) out.push(ch.charCodeAt(0)); out.push(0x0a); };
  out.push(0x1b, 0x61, 1);
  all.forEach((name, i) => {
    line(o.orderNo, true, true);
    line(o.customerName, false, true);
    line(name);
    line(`Piece ${i + 1} of ${all.length}   Ready ${fmtDate(o.dueDate)}`);
    out.push(0x1d, 0x21, 0, ...qrBytes(`${location.origin}/#/order/${o._id}`, 4), 0x0a, ...CUT);
  });
  return out;
}

// ---------- printers connected straight to this phone or computer (no extra app) ----------
// Bluetooth LE and USB receipt printers. Classic-Bluetooth-only printers cannot be reached from a browser: those use RawBT.
const BLE_SERVICES = ['000018f0-0000-1000-8000-00805f9b34fb', '0000ff00-0000-1000-8000-00805f9b34fb', '0000ffe0-0000-1000-8000-00805f9b34fb', '0000fee7-0000-1000-8000-00805f9b34fb',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455', 'e7810a71-73ae-499d-8c15-faa9aef0c3f2'];
const printer = { ble: null, bleChar: null, usb: null, usbOut: null };
const canBle = () => 'bluetooth' in navigator;
const canUsb = () => 'usb' in navigator;
async function openBle(ask) {
  if (printer.bleChar && printer.ble?.gatt?.connected) return;
  if (!printer.ble && navigator.bluetooth.getDevices) printer.ble = (await navigator.bluetooth.getDevices().catch(() => []))[0] || null;
  if (!printer.ble || ask) {
    if (!ask) throw new Error('Connect the printer first: More, Printer on this device');
    printer.ble = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: BLE_SERVICES });
  }
  const gatt = await printer.ble.gatt.connect();
  printer.bleChar = null;
  for (const sv of await gatt.getPrimaryServices()) {
    const ch = (await sv.getCharacteristics().catch(() => [])).find((c) => c.properties.write || c.properties.writeWithoutResponse);
    if (ch) { printer.bleChar = ch; break; }
  }
  if (!printer.bleChar) { gatt.disconnect(); printer.ble = null; throw new Error('This device does not take print jobs. If it is your printer, use the RawBT app instead.'); }
}
async function openUsb(ask) {
  if (printer.usb?.opened && printer.usbOut) return;
  const has = (d) => d.configurations.some((c) => c.interfaces.some((i) => i.alternates.some((a) => a.interfaceClass === 7)));
  printer.usb = ask ? await navigator.usb.requestDevice({ filters: [{ classCode: 7 }] }) : (await navigator.usb.getDevices()).find(has);
  if (!printer.usb) throw new Error('Connect the printer first: More, Printer on this device');
  const d = printer.usb;
  await d.open();
  if (!d.configuration) await d.selectConfiguration(1);
  const itf = d.configuration.interfaces.find((i) => i.alternates.some((a) => a.interfaceClass === 7));
  await d.claimInterface(itf.interfaceNumber);
  printer.usbOut = itf.alternates.find((a) => a.interfaceClass === 7).endpoints.find((e) => e.direction === 'out').endpointNumber;
}
let printing = Promise.resolve();
/** Sends raw bytes to the printer. Jobs wait for each other, so two bills never mix on one strip of paper. */
function sendToPrinter(bytes, method, ask = false) {
  const job = async () => {
    const data = new Uint8Array(bytes);
    if (method === 'usb') {
      await openUsb(ask);
      for (let i = 0; i < data.length; i += 4096) await printer.usb.transferOut(printer.usbOut, data.slice(i, i + 4096));
      return;
    }
    await openBle(ask);
    const ch = printer.bleChar;
    const size = ch.properties.write ? 180 : 20;
    for (let i = 0; i < data.length; i += size) {
      const part = data.slice(i, i + size);
      if (ch.properties.write) await ch.writeValueWithResponse(part); else { await ch.writeValueWithoutResponse(part); await new Promise((ok) => setTimeout(ok, 12)); }
    }
  };
  const run = printing.then(job);
  printing = run.catch(() => {});
  return run;
}
const toBase64 = (bytes) => { let bin = ''; for (const b of bytes) bin += String.fromCharCode(b); return btoa(bin); };
function sendRaw(bytes, prefs) {
  if (prefs.method === 'rawbt') { location.href = `intent:base64,${toBase64(bytes)}#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;`; return; }
  sendToPrinter(bytes, prefs.method).then(() => toast('Sent to the printer')).catch((e) => toast(`Not printed: ${e.message}. The bill is saved; tap Print receipt to try again.`, true));
}
const printTags = (o) => sendRaw(tagBytes(o, printPrefs().width), printPrefs());

function printReceipt(r) {
  const prefs = printPrefs();
  const copies = prefs.copies === 2 && !r.provisional ? [{ ...r, copy: 'Customer copy' }, { ...r, copy: 'Shop copy' }] : [r];
  if (prefs.method !== 'system') return sendRaw(copies.flatMap((c) => escpos(c, prefs)), prefs);
  // Any printer the phone or computer knows (Android print service, RawBT as a print service, USB thermal printer driver).
  const cols = prefs.width === 80 ? 48 : 32;
  let area = $('#printArea');
  if (!area) { area = Object.assign(document.createElement('div'), { id: 'printArea' }); document.body.append(area); }
  area.innerHTML = `<style>@page { size: ${prefs.width}mm auto; margin: 2mm; }</style>${copies.map((c, n) => `<div class="rcpt w${prefs.width}"${n ? ' style="break-before:page"' : ''}>${receiptLines(c, cols).map((l) => `<div class="${l.center ? 'c' : ''} ${l.bold ? 'b' : ''} ${l.big ? 'big' : ''}">${esc(l.t)}</div>`).join('')}${c.link ? `<div class="c small">${esc(c.link)}</div>` : ''}</div>`).join('')}`;
  setTimeout(() => window.print(), 50);
}
function printerCard() {
  const p = printPrefs();
  return `<h2>Printer on this device</h2>
    <div class="card">
      <div class="row"><div><label>Paper width</label>${seg('pw', [['58', '58 mm'], ['80', '80 mm']], String(p.width))}</div><div><label>Copies</label>${seg('pcop', [['1', 'One copy'], ['2', 'Customer + shop']], String(p.copies))}</div></div>
      <div style="margin-top:12px"><label for="pm">How this device prints</label><select id="pm">${[['system', 'Phone or computer printing (any installed printer)'], ...(canUsb() ? [['usb', 'USB receipt printer, direct']] : []), ...(canBle() ? [['ble', 'Bluetooth receipt printer, direct']] : []), ['rawbt', 'RawBT app (Android, any Bluetooth printer)']]
        .map(([k, t]) => `<option value="${k}" ${p.method === k ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
      <button class="btn black block ${['usb', 'ble'].includes(p.method) ? '' : 'hidden'}" id="pconn" type="button" style="margin-top:12px">Connect the printer</button>
      <p id="phelp" class="muted" style="font-size:13px;margin:10px 0 0"></p>
      <label class="mini" style="margin-top:12px"><input type="checkbox" id="pauto" ${p.auto ? 'checked' : ''}> Print a receipt as soon as a bill is saved</label>
      <label class="mini" style="margin-top:6px"><input type="checkbox" id="pqr" ${p.qr ? 'checked' : ''}> Print a QR code to track the order</label>
      <button class="btn block" id="ptest" style="margin-top:12px">Print a test receipt</button>
    </div>`;
}
function wirePrinterCard() {
  const save = (patch) => store.set('wb-printer', { ...printPrefs(), ...patch });
  bindPick('pw', (v) => save({ width: Number(v) }));
  bindPick('pcop', (v) => save({ copies: Number(v) }));
  const HELP = {
    system: 'Uses the printer already set up on this phone or computer. A print window opens for each bill.',
    usb: 'Plug the receipt printer into this computer, or into the phone with an OTG cable, then connect it once. On Windows, if it will not connect, choose "Phone or computer printing" instead.',
    ble: 'Switch the printer on and connect it once. If your printer is not in the list or refuses, it is an older Bluetooth type: use RawBT instead.',
    rawbt: 'Install the free RawBT app from the Play Store and pair your printer inside it once. After that, bills print with one tap.',
  };
  const show = () => { const m = printPrefs().method; $('#phelp').textContent = HELP[m]; $('#pconn').classList.toggle('hidden', !['usb', 'ble'].includes(m)); };
  show();
  $('#pm').onchange = (e) => { save({ method: e.target.value }); show(); };
  $('#pconn').onclick = () => act(async () => { const m = printPrefs().method; await sendToPrinter([0x1b, 0x40], m, true); toast('Printer connected. Print a test receipt now.'); });
  $('#pauto').onchange = (e) => save({ auto: e.target.checked });
  $('#pqr').onchange = (e) => save({ qr: e.target.checked });
  $('#ptest').onclick = () => printReceipt({
    shop: state.shop.shopName || 'Washbae', head: [state.shop.place || state.shop.address, state.shop.phone && `Ph: ${state.shop.phone}`].filter(Boolean), title: 'TEST PRINT', no: 'WB-TEST', date: new Date(),
    customer: 'Test customer', phone: '98420 00000', items: [{ name: 'Shirt - Wash & Iron', qty: 2, unitPaise: 3000, linePaise: 6000 }], grossPaise: 6000, discountPaise: 0, gstRate: 0,
    totalPaise: 6000, paidPaise: 0, balancePaise: 6000, link: `${location.origin}/my`, foot: 'If this looks right, the printer is ready.',
  });
}
const bindPick = (id, fn) => $$(`#${id} button`).forEach((b) => { b.onclick = () => { $$(`#${id} button`).forEach((x) => x.classList.toggle('on', x === b)); fn(b.dataset.v); }; });

// ---------- owner: system health ----------
async function system() {
  const s = await api('/api/system');
  const used = s.dbMB == null ? null : Math.min(100, Math.round((s.dbMB / s.dbLimitMB) * 100));
  const ago = s.lastBackupAt ? Math.round((Date.now() - new Date(s.lastBackupAt)) / 3600000) : null;
  view.innerHTML = `
    <h1>System <b class="p">health</b></h1>
    <p class="kicker">Version ${esc(s.version)} · running for ${s.uptimeMin < 120 ? `${s.uptimeMin} min` : `${Math.round(s.uptimeMin / 60)} h`}</p>
    <div class="tiles">
      <div class="tile"><div class="k">Server &amp; database</div><div class="v" style="color:${s.dbState === 'connected' ? '#15803d' : 'var(--warn)'}">${s.dbState === 'connected' ? 'Working' : 'Database down'}</div><div class="s">database answered in ${s.dbPingMs} ms · checked hourly by GitHub</div></div>
      <div class="tile ${s.speed.p95 > 1500 ? 'accent' : ''}"><div class="k">Speed</div><div class="v">${s.speed.p50} ms</div><div class="s">typical · slowest 5% ${s.speed.p95} ms (${s.speed.calls} calls)</div></div>
      <div class="tile ${s.whatsapp.failed ? 'accent' : ''}"><div class="k">WhatsApp this week</div><div class="v">${s.whatsapp.sent} sent</div><div class="s">${s.whatsapp.failed} failed</div></div>
      <div class="tile ${s.payments.unmatched || s.payments.failed ? 'accent' : ''}"><div class="k">Online payments this week</div><div class="v">${s.payments.failed} failed</div><div class="s">${s.payments.unmatched} not matched to a bill · <a href="#/reconcile">check</a></div></div>
      <div class="tile ${s.failedLogins > 10 ? 'accent' : ''}"><div class="k">Failed logins this week</div><div class="v">${s.failedLogins}</div><div class="s"><a href="#/activity">activity log</a></div></div>
      <div class="tile ${s.openIssues ? 'accent' : ''}"><div class="k">Open customer issues</div><div class="v">${s.openIssues}</div><div class="s"><a href="#/issues">see them</a></div></div>
      <div class="tile"><div class="k">Storage used</div><div class="v">${s.dbMB == null ? '—' : `${s.dbMB} MB`}</div><div class="s">${used == null ? '' : `${used}% of the free ${s.dbLimitMB} MB`}</div></div>
      <div class="tile ${ago == null || ago > 30 ? 'accent' : ''}"><div class="k">Last nightly backup</div><div class="v">${ago == null ? 'Never' : ago < 1 ? 'Just now' : `${ago} h ago`}</div><div class="s">${s.backupKey ? 'Backup key is set' : 'Backup key not created'}</div></div>
      <div class="tile"><div class="k">Problems this week</div><div class="v">${s.errors.length}</div><div class="s">${queue().length} bill${queue().length === 1 ? '' : 's'} waiting on this device</div></div>
    </div>
    <h2>Nightly backup</h2>
    <div class="card">
      <p class="mono" style="font-size:13px;margin:0 0 10px">Every night at 3 am a copy of all data is encrypted and stored on GitHub for 90 days. It needs a backup key, saved once in GitHub.</p>
      <ol style="margin:0 0 12px;padding-left:20px;font-size:14px;line-height:1.7"><li>Tap <b>Create backup key</b> and copy it.</li><li>On GitHub, open the washbae-crm repo › Settings › Secrets and variables › Actions › New repository secret.</li><li>Name it <b>BACKUP_KEY</b>, paste the key and save. Keep a copy somewhere safe: the same key opens the backups.</li></ol>
      <div id="keyOut"></div>
      <button class="btn ${s.backupKey ? 'ghost' : 'black'} block" id="mkKey">${s.backupKey ? 'Create a new backup key (the old one stops working)' : 'Create backup key'}</button>
      <a class="btn ghost block" href="/api/export/backup.json" style="margin-top:8px">Download a backup now</a>
    </div>
    ${s.whatsapp.recentFailures.length ? `<h2>Messages that failed</h2><div class="card">${s.whatsapp.recentFailures.map((n) => `<div class="kv"><span>${fmtTime(n.at)} · ${n.channel === 'email' ? 'Email' : 'WhatsApp'} · ${esc(n.kind)} · ${esc(n.to || n.phone || '')}<br><small class="muted">${esc(n.error || '')}</small></span><span>${esc(n.ref || '')}</span></div>`).join('')}</div>` : ''}
    <h2>Slowest parts of the app</h2>
    <div class="card">${s.speed.routes.length ? `<table class="tbl"><tr><th>What</th><th class="r">Calls</th><th class="r">Typical</th><th class="r">Slow 5%</th><th class="r">Errors</th></tr>${s.speed.routes.map((r) => `<tr><td class="mono" style="font-size:12px">${esc(r.route)}</td><td class="r">${r.calls}</td><td class="r">${r.p50} ms</td><td class="r">${r.p95} ms</td><td class="r">${r.errors}</td></tr>`).join('')}</table>
      <p class="mono muted" style="font-size:12px;margin:8px 0 0">Since the server last started (${fmtTime(s.speed.since)}). On the free plan the first request after a quiet spell is slow while the server wakes up.</p>` : none('No calls yet since the server started.')}</div>
    <h2>Problems in the last 7 days</h2>
    <div class="card">${s.errors.map((e) => `<div class="kv"><span>${fmtTime(e.at)} · ${e.source === 'app' ? 'App' : 'Server'}${e.user ? ` · ${esc(e.user)}` : ''}<br><small class="muted">${esc(e.message)}${e.where ? ` · ${esc(e.where)}` : ''}</small></span><span></span></div>`).join('') || '<p class="mono muted" style="margin:0;font-size:13px">No problems. 👍</p>'}</div>`;
  $('#mkKey').onclick = () => act(async () => {
    if (s.backupKey && !confirm('Make a new key? The nightly backup stops until you put the new key in GitHub.')) return;
    const { key } = await api('/api/backup-key', { method: 'POST' });
    $('#keyOut').innerHTML = `<div class="field"><label>Your backup key (shown only now)</label><input id="bkey" type="text" readonly value="${esc(key)}"></div><button class="btn block" id="cpKey" style="margin-bottom:10px">Copy key</button>`;
    $('#cpKey').onclick = () => navigator.clipboard.writeText(key).then(() => toast('Copied'), () => { $('#bkey').select(); });
    $('#mkKey').classList.add('hidden');
  });
}

// ---------- owner: bring existing customers over from a spreadsheet ----------
function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',' || c === '\t') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i += 1; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}
function importCustomersCard() {
  return `<h2>Bring in existing customers</h2>
    <div class="card"><p class="mono muted" style="font-size:13px;margin:0 0 10px">Upload a CSV from Excel or Tally with columns <b>Name</b>, <b>Phone</b> and (optional) <b>Address</b>. Staff then see the name as soon as they type the number. Customers already in Washbae are not changed.</p>
      <input type="file" id="cimp" accept=".csv,text/csv,text/plain"><p class="mono" id="cimpOut" style="font-size:13px;margin:10px 0 0"></p></div>`;
}
function wireImportCustomers() {
  $('#cimp').onchange = (e) => act(async () => {
    const f = e.target.files[0];
    if (!f) return;
    const rows = parseCsv((await f.text()).replace(/^\ufeff/, ''));
    if (!rows.length) throw new Error('The file is empty');
    const head = rows[0].map((h) => h.trim().toLowerCase());
    const col = (names, fallback) => { const i = head.findIndex((h) => names.some((n) => h.includes(n))); return i >= 0 ? i : fallback; };
    const hasHead = head.some((h) => /name|phone|mobile|address/.test(h));
    const [ni, pi, ai] = [col(['name'], 0), col(['phone', 'mobile', 'contact'], 1), col(['address', 'area'], 2)];
    const data = (hasHead ? rows.slice(1) : rows).map((r) => ({ name: r[ni] || '', phone: r[pi] || '', address: r[ai] || '' }));
    if (!confirm(`Import ${data.length} customers from ${f.name}?`)) return;
    const r = await api('/api/customers/import', { method: 'POST', body: { rows: data } });
    $('#cimpOut').textContent = `Added ${r.added} new · ${r.existing} already here · ${r.skipped} skipped (bad phone number)${r.badRows.length ? `, rows ${r.badRows.join(', ')}` : ''}.`;
    toast(`Added ${r.added} customers`);
  });
}

// ---------- report app problems to the owner's System health page ----------
let reported = 0;
function reportError(message, where) {
  if (!state.user || reported >= 5) return;
  reported += 1;
  fetch('/api/client-error', { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: String(message).slice(0, 300), where: `${location.hash} ${where || ''}`.slice(0, 120) }) }).catch(() => {});
}
window.addEventListener('error', (e) => reportError(e.message, `${(e.filename || '').split('/').pop()}:${e.lineno}`));
window.addEventListener('unhandledrejection', (e) => { if (!e.reason?.offline) reportError(e.reason?.message || e.reason, 'promise'); });

// ---------- QR scanner: garment tags and bill QR codes open the order ----------
let jsqrLoad;
const loadJsQR = () => (jsqrLoad ||= new Promise((ok, bad) => {
  const s = Object.assign(document.createElement('script'), { src: '/vendor/jsQR.js', onload: () => ok(window.jsQR), onerror: bad });
  document.head.append(s);
}));
async function openScanned(raw) {
  const t = String(raw || '').trim();
  const order = t.match(/#\/order\/([a-f0-9]{24})/i);
  if (order) return (location.hash = `#/order/${order[1]}`);
  const bill = t.match(/\/b\/([A-Za-z0-9_-]{10,})/);
  if (bill) { const r = await api(`/api/orders/by-token/${bill[1]}`); return (location.hash = `#/order/${r._id}`); }
  const no = t.match(/W[BT]-\d+/i);
  if (no) {
    const its = state.branches.find((b) => b.bill === no[0].slice(0, 2).toUpperCase())?.code;
    const rows = await api(`/api/orders?view=all&q=${encodeURIComponent(no[0].toUpperCase())}`, { branch: state.allowed.includes(its) ? its : undefined });
    const hit = rows.find((o) => o.orderNo === no[0].toUpperCase());
    if (hit) return (location.hash = `#/order/${hit._id}`);
  }
  throw new Error('That QR code is not a Washbae tag or bill');
}
async function scanner() {
  const box = Object.assign(document.createElement('div'), { className: 'scanner' });
  box.innerHTML = `<video playsinline muted></video><div class="frame"></div>
    <div class="bar"><p>Point the camera at a garment tag or bill QR</p>
      <form id="scanType"><input id="scanNo" type="text" placeholder="or type the bill number, e.g. WB-0142" autocapitalize="characters"><button class="btn primary" type="submit">Open</button></form>
      <button class="btn ghost block" id="scanClose" type="button">Close</button></div>`;
  document.body.append(box);
  const video = $('video', box);
  let stream;
  let done = false;
  const close = () => { done = true; stream?.getTracks().forEach((t) => t.stop()); box.remove(); };
  $('#scanClose', box).onclick = close;
  const found = (text) => {
    if (done) return;
    done = true;
    navigator.vibrate?.(60);
    stream?.getTracks().forEach((t) => t.stop());
    box.remove();
    act(() => openScanned(text));
  };
  $('#scanType', box).onsubmit = (e) => { e.preventDefault(); const v = $('#scanNo', box).value.trim(); if (v) found(v); };
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
  } catch {
    $('.bar p', box).textContent = 'Camera not available. Allow camera access, or type the bill number.';
    return;
  }
  video.srcObject = stream;
  await video.play().catch(() => {});
  let detect;
  if ('BarcodeDetector' in window) {
    try {
      const d = new window.BarcodeDetector({ formats: ['qr_code'] });
      detect = async () => (await d.detect(video))[0]?.rawValue;
    } catch { detect = null; }
  }
  if (!detect) {
    const jsQR = await loadJsQR().catch(() => null);
    if (!jsQR) { $('.bar p', box).textContent = 'Scanner could not load. Type the bill number instead.'; return; }
    const c = document.createElement('canvas');
    const g = c.getContext('2d', { willReadFrequently: true });
    detect = async () => {
      const w = video.videoWidth, h = video.videoHeight;
      if (!w) return null;
      const scale = Math.min(1, 640 / w);
      c.width = Math.round(w * scale); c.height = Math.round(h * scale);
      g.drawImage(video, 0, 0, c.width, c.height);
      return jsQR(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height, { inversionAttempts: 'dontInvert' })?.data;
    };
  }
  const loop = async () => {
    if (done) return;
    try { const v = await detect(); if (v) return found(v); } catch { /* keep trying */ }
    setTimeout(loop, 180);
  };
  loop();
}

// ---------- racks: where ready orders wait ----------
function compactRacks(labels) {
  const out = [];
  let i = 0;
  while (i < labels.length) {
    const m = labels[i].match(/^([A-Z]*)(\d+)$/);
    let j = i;
    if (m) while (j + 1 < labels.length && labels[j + 1] === `${m[1]}${Number(labels[j].match(/\d+$/)[0]) + 1}`) j += 1;
    out.push(j > i ? `${labels[i]}-${labels[j]}` : labels[i]);
    i = j + 1;
  }
  return out.join(', ');
}
async function racks() {
  const r = await api('/api/racks');
  const full = r.racks.filter((x) => x.orders.length >= r.perRack).length;
  view.innerHTML = `
    <h1>Rack <b class="p">board</b></h1>
    <p class="kicker">${r.racks.length ? `${r.racks.length} racks · ${r.perRack} orders each · ${full} full${r.next ? ` · next free: <b>${esc(r.next)}</b>` : ''}` : 'No racks set up yet'}</p>
    ${r.racks.length ? '' : `<div class="card"><p class="mono" style="margin:0;font-size:13px">${isOwner() ? 'Add your rack names in <a href="#/settings">Settings</a> (for example <b>A1-A20, B1-B20</b>). Washbae then suggests a free rack every time an order is put on the shelf.' : 'Ask the owner to set up rack names in Settings.'}</p></div>`}
    <div class="racks">${r.racks.map((x) => `<div class="rk ${x.orders.length >= r.perRack ? 'full' : x.orders.length ? 'some' : ''}"><b>${esc(x.label)}</b><span>${x.orders.length}/${r.perRack}</span>
      ${x.orders.map((o) => `<a href="#/order/${o._id}">${esc(o.orderNo)} · ${esc(o.customerName.split(' ')[0])}</a>`).join('')}</div>`).join('')}</div>
    ${r.other.length ? `<h2>On shelves not in the list</h2><div class="list">${r.other.map((o) => `<a class="o" href="#/order/${o._id}"><div class="l1"><b>${esc(o.orderNo)}</b><span class="mono">${esc(o.shelf)}</span></div><div class="l2"><span>${esc(o.customerName)}</span></div></a>`).join('')}</div>` : ''}`;
}

// ---------- owner: two-step login ----------
function twoStepCard() {
  return `<h2>Two-step login</h2>
    <div class="card" id="tfa">${state.user.twoStep
    ? `<p class="mono" style="margin:0 0 10px;font-size:13px"><b style="color:#15803d">On.</b> Logging in as ${esc(state.user.name)} needs your PIN and the 6-digit code from your authenticator app.</p><button class="btn ghost block" id="tfaOff" type="button">Turn off</button>`
    : `<p class="mono" style="margin:0 0 10px;font-size:13px">Protect the owner login: after the PIN, Washbae asks for a 6-digit code from an app like Google Authenticator on your phone. Anyone who learns your PIN still cannot get in.</p><button class="btn black block" id="tfaOn" type="button">Set up two-step login</button>`}</div>`;
}
function wireTwoStep() {
  $('#tfaOn') && ($('#tfaOn').onclick = () => act(async () => {
    const r = await api('/api/2fa/setup', { method: 'POST' });
    $('#tfa').innerHTML = `<ol style="margin:0 0 12px;padding-left:20px;font-size:14px;line-height:1.7"><li>Install <b>Google Authenticator</b> (or any authenticator app) on your phone.</li><li>Tap <b>+</b> › <b>Scan a QR code</b> and scan this:</li></ol>
      <div class="qrbox">${r.qr}</div><p class="mono muted" style="font-size:12px;margin:8px 0;word-break:break-all">Can't scan? Enter this key: <b>${esc(r.secret.replace(/(.{4})/g, '$1 ').trim())}</b></p>
      <div class="field"><label for="tfaCode">3. Type the 6-digit code it shows</label><input id="tfaCode" type="text" inputmode="numeric" maxlength="6" autocomplete="one-time-code"></div>
      <button class="btn primary block" id="tfaConfirm" type="button">Turn on</button>`;
    $('#tfaConfirm').onclick = () => act(async () => {
      const { backupCodes } = await api('/api/2fa/enable', { method: 'POST', body: { code: $('#tfaCode').value } });
      state.user.twoStep = true;
      $('#tfa').innerHTML = `<p style="margin:0 0 8px"><b style="color:#15803d">Two-step login is on.</b></p><p class="mono" style="font-size:13px;margin:0 0 8px">Write down these backup codes and keep them safe. Each works once if you lose your phone:</p>
        <div class="codes">${backupCodes.map((c) => `<code>${esc(c)}</code>`).join('')}</div><p class="mono muted" style="font-size:12px;margin:8px 0 0">They will not be shown again.</p>`;
    });
  }));
  $('#tfaOff') && ($('#tfaOff').onclick = () => act(async () => {
    const code = prompt('Enter the 6-digit code from your authenticator app to turn two-step login off');
    if (!code) return;
    await api('/api/2fa/disable', { method: 'POST', body: { code } });
    state.user.twoStep = false;
    toast('Two-step login turned off');
    settings();
  }));
}

// ---------- owner: logo ----------
function shrinkImage(file, max = 256) {
  return new Promise((ok, bad) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = Object.assign(document.createElement('canvas'), { width: Math.round(img.width * k), height: Math.round(img.height * k) });
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      ok(c.toDataURL('image/png'));
    };
    img.onerror = () => bad(new Error('That file is not an image'));
    img.src = URL.createObjectURL(file);
  });
}
function brandCard(s) {
  return `<h2>Logo &amp; opening hours</h2>
    <div class="card">
      <div class="logorow">${s.logoV ? `<img src="/logo?v=${s.logoV}" alt="Shop logo">` : '<div class="nologo">No logo</div>'}
        <div><label for="slogo">Shop logo (shown on bills and customer pages)</label><input type="file" id="slogo" accept="image/png,image/jpeg">${s.logoV ? '<button class="link" id="dellogo" type="button">Remove logo</button>' : ''}</div></div>
      <div class="field" style="margin-top:12px"><label for="shours">Opening hours</label><input id="shours" type="text" maxlength="120" placeholder="Mon–Sat 8 am – 9 pm, Sun 9 am – 1 pm" value="${esc(s.hours || '')}"></div>
      <button class="btn block" id="saveHours" type="button">Save hours</button>
    </div>`;
}
function wireBrand() {
  $('#slogo').onchange = (e) => act(async () => {
    const f = e.target.files[0];
    if (!f) return;
    state.shop = await api('/api/settings/logo', { method: 'POST', body: { image: await shrinkImage(f) } });
    toast('Logo saved');
    settings();
  });
  $('#dellogo') && ($('#dellogo').onclick = () => act(async () => { state.shop = await api('/api/settings/logo', { method: 'DELETE' }); settings(); }));
  $('#saveHours').onclick = () => act(async () => { state.shop = await api('/api/settings', { method: 'PATCH', body: { hours: $('#shours').value } }); toast('Hours saved'); });
}

// ---------- start ----------
async function loadSession() {
  try {
    const s = await api('/api/session');
    state.user = s.user;
    state.shop = s.shop || {};
    if (s.branches) state.branches = s.branches;
    state.branch = s.branch || null;
    state.allowed = s.allowed || [];
    store.set('wb-session', { user: s.user, shop: s.shop || {}, branch: state.branch, allowed: state.allowed });
  } catch (e) {
    // Offline: keep working with the last session on this device so bills can still be made.
    const c = e.offline ? store.get('wb-session', null) : null;
    if (!c?.user) throw e;
    state.user = c.user;
    state.shop = c.shop || {};
    state.branch = c.branch || null;
    state.allowed = c.allowed || [];
  }
  state.prices = null;
  document.body.classList.toggle('staging', Boolean(state.shop.staging));
  const mark = $('#top .brand');
  if (mark) mark.innerHTML = `${logoSrc() ? `<img class="wordmark" src="${logoSrc()}" alt="${esc(state.shop.shopName || 'Washbae')}">` : esc(state.shop.shopName || 'Washbae')}<b>CRM</b>`;
}
async function loadPrices() {
  const key = state.branch && state.branch !== 'erode' ? `wb-prices-${state.branch}` : 'wb-prices';
  try {
    const p = await api('/api/prices');
    store.set(key, p);
    return p;
  } catch (e) {
    const c = store.get(key, null);
    if (e.offline && c) return c;
    throw e;
  }
}
(async () => {
  try { await loadSession(); } catch { /* stay logged out */ }
  route();
  queueBadge();
  syncQueue();
})();
