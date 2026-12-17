// Washbae Shop Starter: a small hash-routed app with no build step.
const $ = (s, el = document) => el.querySelector(s);
const view = $('#view');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const rupees = (p) => '₹' + (p / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const IST = { timeZone: 'Asia/Kolkata' };
const fmtDate = (d) => new Date(d).toLocaleDateString('en-IN', { ...IST, weekday: 'short', day: 'numeric', month: 'short' });
const fmtTime = (d) => new Date(d).toLocaleString('en-IN', { ...IST, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const todayStart = () => {
  const ist = new Date(Date.now() + 330 * 60000);
  return Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - 330 * 60000;
};
const pieces = (o) => (o.items || []).reduce((n, i) => n + (i.qty || 0), 0);
const STATUS = { received: 'In process', ready: 'Ready', delivered: 'Delivered' };

const state = {
  role: null, prices: null, group: null, cart: new Map(),
  draft: { name: '', phone: '', adv: '', mode: 'cash' },
  list: { view: 'active', q: '' }, justCreated: null, readyPrompt: null, busy: false,
};

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method, credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/api/login') {
    state.role = null;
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

// ---------- shell ----------
function shell() {
  const on = !!state.role;
  $('#top').classList.toggle('hidden', !on);
  $('#nav').classList.toggle('hidden', !on);
  if (!on) return;
  $('#role').textContent = state.role;
  const here = location.hash.split('/')[1] || 'new';
  const links = [['new', 'New bill'], ['orders', 'Orders']];
  if (state.role === 'owner') links.push(['dashboard', 'Dashboard'], ['prices', 'Prices']);
  $('#nav').innerHTML = links.map(([k, t]) => `<a href="#/${k}" class="${here === k || (here === 'order' && k === 'orders') ? 'on' : ''}">${t}</a>`).join('');
}

$('#logout').onclick = () => act(async () => {
  await api('/api/logout', { method: 'POST' });
  state.role = null;
  location.hash = '#/login';
});

async function route() {
  const [, page, arg] = location.hash.split('/');
  if (!state.role && page !== 'login') return (location.hash = '#/login');
  if (state.role && (page === 'login' || !page)) return (location.hash = '#/new');
  if (state.role !== 'owner' && (page === 'dashboard' || page === 'prices')) return (location.hash = '#/new');
  shell();
  window.scrollTo(0, 0);
  const pages = { login, new: newBill, orders, order: () => order(arg), dashboard, prices };
  try { await (pages[page] || newBill)(); } catch (e) { view.innerHTML = `<p class="empty">${esc(e.message)}</p>`; }
}
window.addEventListener('hashchange', route);

// ---------- login ----------
function login() {
  view.innerHTML = `
    <div class="login">
      <h1>welcome to <b class="p">washbae</b></h1>
      <p class="kicker">Enter your shop PIN</p>
      <form class="card" id="f">
        <div class="field"><label for="pin">PIN</label><input id="pin" class="pin" type="password" inputmode="numeric" autocomplete="current-password" maxlength="12" required></div>
        <p id="err" class="mono" style="color:var(--warn);font-size:13px;min-height:1em;margin:0 0 10px"></p>
        <button class="btn primary block">Log in</button>
      </form>
    </div>`;
  $('#pin').focus();
  $('#f').onsubmit = (e) => {
    e.preventDefault();
    $('#err').textContent = '';
    act(async () => {
      const r = await api('/api/login', { method: 'POST', body: { pin: $('#pin').value } }).catch((err) => {
        $('#err').textContent = err.message;
        throw err;
      });
      state.role = r.role;
      location.hash = r.role === 'owner' ? '#/dashboard' : '#/new';
    });
  };
}

// ---------- new bill ----------
async function newBill() {
  if (!state.prices) state.prices = await api('/api/prices');
  const groups = [...new Set(state.prices.map((p) => p.group))];
  if (!groups.includes(state.group)) state.group = groups[0];
  const d = state.draft;
  view.innerHTML = `
    <h1>quick <b class="p">bill</b></h1>
    <p class="kicker">New order · ${fmtDate(Date.now())}</p>
    <div class="card">
      <div class="field"><label for="cname">Customer name</label><input id="cname" type="text" autocomplete="off" maxlength="60" value="${esc(d.name)}"></div>
      <div class="field" style="margin:0"><label for="cphone">Mobile number</label><input id="cphone" type="tel" inputmode="numeric" maxlength="14" placeholder="98429 27474" value="${esc(d.phone)}"></div>
    </div>
    <h2>Items</h2>
    <div class="chips" id="groups"></div>
    <div class="items" id="items" style="margin-top:10px"></div>
    <h2>Advance <span class="muted">(optional)</span></h2>
    <div class="card"><div class="row">
      <div><label for="adv">Amount ₹</label><input id="adv" type="text" inputmode="decimal" placeholder="0" value="${esc(d.adv)}"></div>
      <div><label>Paid by</label><div class="seg" id="mode">${['cash', 'upi'].map((m) => `<button type="button" data-mode="${m}" class="${d.mode === m ? 'on' : ''}">${m.toUpperCase()}</button>`).join('')}</div></div>
    </div></div>
    <div class="sum"><div class="in">
      <div class="tot"><span id="cnt"></span><b id="total"></b></div>
      <button class="btn primary" id="save">Save bill</button>
    </div></div>`;

  $('#cname').oninput = (e) => (d.name = e.target.value);
  $('#cphone').oninput = (e) => (d.phone = e.target.value);
  $('#adv').oninput = (e) => (d.adv = e.target.value);
  $('#mode').onclick = (e) => {
    const m = e.target.dataset.mode;
    if (!m) return;
    d.mode = m;
    $('#mode').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.mode === m));
  };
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
  let n = 0, total = 0;
  for (const p of state.prices) {
    const q = state.cart.get(p._id) || 0;
    n += q;
    total += q * p.pricePaise;
  }
  $('#cnt').textContent = `${n} item${n === 1 ? '' : 's'}`;
  $('#total').textContent = rupees(total);
  $('#save').disabled = n === 0;
}

async function saveBill() {
  const d = state.draft;
  if (!d.name.trim()) throw new Error('Enter the customer name');
  if (d.phone.replace(/\D/g, '').length < 10) throw new Error('Enter a 10-digit mobile number');
  const o = await api('/api/orders', {
    method: 'POST',
    body: {
      customerName: d.name, customerPhone: d.phone,
      items: [...state.cart].map(([code, qty]) => ({ code, qty })),
      payment: d.adv.trim() ? { amount: d.adv.trim(), mode: d.mode } : undefined,
    },
  });
  state.cart.clear();
  state.draft = { name: '', phone: '', adv: '', mode: 'cash' };
  state.justCreated = o._id;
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
      ${[['active', 'In shop'], ['ready', 'Ready'], ['unpaid', 'Unpaid'], ['delivered', 'Delivered'], ['all', 'All']]
        .map(([k, t]) => `<button type="button" data-v="${k}" class="${s.view === k ? 'on' : ''}">${t}</button>`).join('')}
    </div>
    <div class="list" id="list"><p class="empty">Loading…</p></div>`;
  let t;
  $('#q').oninput = (e) => { s.q = e.target.value; clearTimeout(t); t = setTimeout(drawList, 250); };
  $('#views').onclick = (e) => {
    const v = e.target.dataset.v;
    if (!v) return;
    s.view = v;
    $('#views').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
    drawList();
  };
  await drawList();
}

async function drawList() {
  const { view: v, q } = state.list;
  const rows = await api(`/api/orders?view=${v}&q=${encodeURIComponent(q)}`);
  const start = todayStart();
  $('#list').innerHTML = rows.map((o) => {
    const late = o.status === 'received' && new Date(o.dueDate).getTime() < start;
    return `<a class="o" href="#/order/${o._id}">
      <div class="l1"><span><span class="no">${esc(o.orderNo)}</span> · ${esc(o.customerName)}</span><span class="pill ${o.status}">${STATUS[o.status]}</span></div>
      <div class="l2"><span>${pieces(o)} pcs · ${rupees(o.totalPaise)}${o.balancePaise > 0 ? ` · <span class="bal">due ${rupees(o.balancePaise)}</span>` : ''}</span>
        <span class="due ${late ? 'late' : ''}">${o.status === 'delivered' ? '' : (late ? 'Late · ' : 'By ') + fmtDate(o.dueDate)}</span></div>
    </a>`;
  }).join('') || '<p class="empty">No orders here yet.</p>';
}

// ---------- one order ----------
async function order(oid) {
  const o = await api(`/api/orders/${encodeURIComponent(oid)}`);
  const fresh = state.justCreated === o._id;
  const readyNow = state.readyPrompt === o._id && o.status === 'ready';
  const late = o.status === 'received' && new Date(o.dueDate).getTime() < todayStart();
  view.innerHTML = `
    ${fresh ? `<div class="card dark" style="margin-bottom:14px"><b style="font-size:20px">Bill saved ✓</b><p class="mono" style="color:#bdbdc4;font-size:12px;margin:6px 0 12px">Now send it to ${esc(o.customerName)} on WhatsApp.</p><a class="btn wa block" href="${esc(o.waBill)}" target="_blank" rel="noopener">Send bill on WhatsApp</a></div>` : ''}
    ${readyNow ? `<div class="card dark" style="margin-bottom:14px"><b style="font-size:20px">Marked ready ✓</b><p class="mono" style="color:#bdbdc4;font-size:12px;margin:6px 0 12px">Tell ${esc(o.customerName)} it's ready for pickup.</p><a class="btn wa block" href="${esc(o.waReady)}" target="_blank" rel="noopener">Send "ready" on WhatsApp</a></div>` : ''}
    <div class="card">
      <div class="ohead"><div><div class="no">${esc(o.orderNo)}</div>
        <div style="margin-top:4px"><b>${esc(o.customerName)}</b> · <a class="mono" href="tel:+91${esc(o.customerPhone)}">${esc(o.customerPhone)}</a></div>
        <div class="mono muted" style="font-size:12px;margin-top:4px">${fmtTime(o.createdAt)} · <span class="due ${late ? 'late' : ''}">${late ? 'Late, was due' : 'Ready by'} ${fmtDate(o.dueDate)}</span></div></div>
        <span class="pill ${o.status}">${STATUS[o.status]}</span></div>
      <table class="lines" style="margin-top:12px">${o.items.map((i) => `<tr><td>${esc(i.name)}<br><small>${i.qty} × ${rupees(i.unitPaise)}</small></td><td class="r">${rupees(i.linePaise)}</td></tr>`).join('')}</table>
      <div class="kv big"><span>Total</span><b>${rupees(o.totalPaise)}</b></div>
      <div class="kv"><span>Paid</span><span>${rupees(o.paidPaise)}</span></div>
      <div class="kv ${o.balancePaise > 0 ? 'bal' : ''}"><span>Balance</span><span>${rupees(o.balancePaise)}</span></div>
      <div class="actions">
        ${fresh ? '' : `<a class="btn wa block" href="${esc(o.waBill)}" target="_blank" rel="noopener">Send bill on WhatsApp</a>`}
        <div class="row"><button class="btn" id="copy">Copy bill link</button><a class="btn" href="${esc(o.billUrl)}" target="_blank" rel="noopener">View bill</a></div>
      </div>
    </div>
    ${o.balancePaise > 0 ? `
    <h2>Take payment</h2>
    <div class="card"><div class="row">
      <div><label for="amt">Amount ₹</label><input id="amt" type="text" inputmode="decimal" value="${(o.balancePaise / 100).toFixed(2).replace(/\.00$/, '')}"></div>
      <div><label>Paid by</label><div class="seg" id="pmode"><button type="button" data-mode="cash" class="on">CASH</button><button type="button" data-mode="upi">UPI</button></div></div>
    </div><button class="btn black block" id="pay" style="margin-top:12px">Record payment</button></div>` : ''}
    ${o.status !== 'delivered' ? `
    <h2>Status</h2>
    <div class="actions" style="margin-top:0">
      ${o.status === 'received' ? '<button class="btn primary block" id="ready">Mark ready for pickup</button>' : ''}
      <button class="btn block" id="deliver">Mark delivered</button>
    </div>` : ''}
    <h2>History</h2>
    <div class="card"><ul class="timeline">
      ${[...o.history.map((h) => ({ at: h.at, t: STATUS[h.status] === 'In process' ? 'Order received' : `Marked ${STATUS[h.status].toLowerCase()}` })),
         ...o.payments.map((p) => ({ at: p.at, t: `Paid ${rupees(p.amountPaise)} by ${p.mode.toUpperCase()}` }))]
        .sort((a, b) => new Date(a.at) - new Date(b.at))
        .map((e) => `<li>${fmtTime(e.at)} · ${esc(e.t)}</li>`).join('')}
    </ul></div>`;

  state.justCreated = null;
  state.readyPrompt = null;
  let mode = 'cash';
  $('#pmode') && ($('#pmode').onclick = (e) => {
    if (!e.target.dataset.mode) return;
    mode = e.target.dataset.mode;
    $('#pmode').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
  });
  $('#copy').onclick = () => act(async () => {
    await navigator.clipboard.writeText(o.billUrl);
    toast('Bill link copied');
  });
  $('#pay') && ($('#pay').onclick = () => act(async () => {
    await api(`/api/orders/${o._id}/payments`, { method: 'POST', body: { amount: $('#amt').value.trim(), mode } });
    toast('Payment recorded');
    await order(o._id);
  }));
  $('#ready') && ($('#ready').onclick = () => act(async () => {
    await api(`/api/orders/${o._id}/status`, { method: 'POST', body: { status: 'ready' } });
    state.readyPrompt = o._id;
    await order(o._id);
  }));
  $('#deliver') && ($('#deliver').onclick = () => act(async () => {
    if (o.balancePaise > 0 && !confirm(`${rupees(o.balancePaise)} is still unpaid. Mark delivered anyway?`)) return;
    await api(`/api/orders/${o._id}/status`, { method: 'POST', body: { status: 'delivered' } });
    toast('Marked delivered');
    await order(o._id);
  }));
}

// ---------- owner dashboard ----------
async function dashboard() {
  const d = await api('/api/dashboard');
  const days = [...Array(7)].map((_, i) => new Date(todayStart() - (6 - i) * 86400000 + 330 * 60000).toISOString().slice(0, 10));
  const byDay = Object.fromEntries(d.week.map((w) => [w._id, w]));
  const max = Math.max(1, ...d.week.map((w) => w.paise));
  const collected = d.collected.cashPaise + d.collected.upiPaise;
  view.innerHTML = `
    <h1>today at <b class="p">washbae</b></h1>
    <p class="kicker">${fmtDate(Date.now())}</p>
    <div class="card dark hero">
      <div class="k">Billed today</div>
      <div class="v"><b>${rupees(d.today.billedPaise)}</b></div>
      <div class="mono" style="font-size:12px;color:#bdbdc4">${d.today.bills} bill${d.today.bills === 1 ? '' : 's'} · collected ${rupees(collected)}</div>
    </div>
    <div class="tiles">
      <div class="tile"><div class="k">Cash in</div><div class="v">${rupees(d.collected.cashPaise)}</div></div>
      <div class="tile"><div class="k">UPI in</div><div class="v">${rupees(d.collected.upiPaise)}</div></div>
      <a class="tile pink" href="#/orders" data-view="unpaid" style="text-decoration:none"><div class="k">Pending money</div><div class="v">${rupees(d.pending.paise)}</div><div class="mono" style="font-size:11px">${d.pending.orders} orders</div></a>
      <a class="tile" href="#/orders" data-view="ready" style="text-decoration:none"><div class="k">Ready for pickup</div><div class="v">${d.readyCount}</div></a>
      <div class="tile"><div class="k">Due today</div><div class="v">${d.dueToday}</div></div>
      <div class="tile"><div class="k">Late</div><div class="v" style="color:${d.overdue.length ? 'var(--warn)' : 'inherit'}">${d.overdue.length}</div></div>
    </div>
    <h2>Last 7 days billed</h2>
    <div class="card"><div class="bars">${days.map((day, i) => {
      const w = byDay[day];
      const label = new Date(day + 'T12:00:00Z').toLocaleDateString('en-IN', { weekday: 'short' });
      return `<div class="${i === 6 ? 'today' : ''}" title="${label}: ${w ? rupees(w.paise) : '₹0'}"><i style="height:${w ? Math.max(3, (w.paise / max) * 100) : 0}%"></i><span>${label}</span></div>`;
    }).join('')}</div></div>
    ${d.overdue.length ? `<h2>Late orders</h2><div class="list">${d.overdue.map((o) => `
      <a class="o" href="#/order/${o._id}"><div class="l1"><span><span class="no">${esc(o.orderNo)}</span> · ${esc(o.customerName)}</span><span class="due late">Due ${fmtDate(o.dueDate)}</span></div></a>`).join('')}</div>` : ''}`;
  view.querySelectorAll('[data-view]').forEach((a) => (a.onclick = () => (state.list.view = a.dataset.view)));
}

// ---------- owner price list ----------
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
    state.prices = null; // reload the bill screen's list next time
    toast('Saved');
  });
  view.querySelectorAll('.prow[data-id] input').forEach((inp) => (inp.onchange = () => {
    const row = inp.closest('.prow');
    save(row, { [inp.dataset.f]: inp.value.trim() });
  }));
  view.querySelectorAll('.prow[data-id] .sw').forEach((b) => (b.onclick = async () => {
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

// ---------- start ----------
(async () => {
  try {
    const s = await api('/api/session');
    state.role = s.role;
  } catch { /* stay logged out */ }
  route();
})();
