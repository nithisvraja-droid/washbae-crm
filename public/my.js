// Brand mark: the shop's uploaded logo, else the Washbae wordmark, else the shop name as text.
const brandHtml = (shop, label) => {
  const name = String(shop?.shopName || 'Washbae');
  const src = shop?.logoV > 1 ? `/logo?v=${Number(shop.logoV)}` : /^washbae\b/i.test(name) ? '/brand/washbae-wordmark.png' : '';
  const safe = name.replace(/[&<>"']/g, '');
  return `${src ? `<img class="wordmark" src="${src}" alt="${safe}">` : safe} <b>${label}</b>`;
};
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const view = $('#view');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const rupees = (p) => '₹' + ((p || 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const IST = { timeZone: 'Asia/Kolkata' };
const fmtDate = (d) => new Date(d).toLocaleDateString('en-IN', { ...IST, day: 'numeric', month: 'short', year: 'numeric' });
const STATUS = { received: 'In process', ready: 'Ready', delivered: 'Delivered', cancelled: 'Cancelled' };
const STAGE = { received: 'Received', washing: 'Washing', drycleaning: 'Dry cleaning', drying: 'Drying', ironing: 'Ironing', packing: 'Packing' };
const statusText = (o) => (o.status === 'received' ? STAGE[o.stage] || 'Received' : STATUS[o.status]);
let prices = null;

async function api(path, { method = 'GET', body } = {}) {
  const r = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(r.status === 429 ? 'Too many tries. Please wait a few minutes.' : data.error || 'Something went wrong');
    err.status = r.status;
    throw err;
  }
  return data;
}
function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  document.body.append(t);
  setTimeout(() => t.remove(), 2600);
}

let shopInfo = null;
async function login(err = '') {
  $('#out').classList.add('hidden');
  shopInfo = shopInfo || await api('/api/public/shop').catch(() => ({}));
  const ref = new URLSearchParams(location.search).get('ref') || '';
  const otp = !!shopInfo.otp;
  view.innerHTML = `
    <h1>my <b class="p">orders</b></h1>
    <p class="kicker">Track orders, pay dues and book pickups</p>
    <form class="card" id="f">
      <div class="field"><label for="phone">Your mobile number</label><input id="phone" type="tel" inputmode="numeric" maxlength="14" autocomplete="tel" required placeholder="98429 27474"></div>
      ${otp ? `<div class="field hidden" id="codeRow"><label for="code">6-digit code</label><input id="code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="••••••"></div>`
        : `<div class="field"><label for="ref">Any bill or booking number</label><input id="ref" type="text" maxlength="12" required placeholder="WB-0012 or J-0004" value="${esc(ref)}" style="text-transform:uppercase"></div>`}
      <p class="err" id="err" role="alert">${esc(err)}</p>
      <button class="btn primary block" id="go">${otp ? 'Send me a code' : 'Open my account'}</button>
      ${otp ? '<button type="button" class="link hidden" id="resend" style="margin-top:8px">Send a new code</button>' : ''}
    </form>
    <p class="mono muted" style="font-size:12px;line-height:1.6">${otp ? 'New customers can sign up the same way.' : 'Your bill number is on the WhatsApp bill we sent you.'} Or <a href="/book">book a pickup</a> without logging in.</p>
    <div id="prices"></div>`;
  $('#phone').focus();
  let sent = false;
  const ask = async () => {
    const r = await api('/api/my/otp', { method: 'POST', body: { phone: $('#phone').value } });
    sent = true;
    $('#codeRow').classList.remove('hidden');
    $('#resend').classList.remove('hidden');
    $('#go').textContent = 'Log in';
    $('#err').textContent = '';
    $('#err').insertAdjacentHTML('afterbegin', `<span style="color:var(--ok)">Code sent on ${esc(r.via)}. It works for 10 minutes.</span>`);
    $('#code').focus();
  };
  if (otp) $('#resend').onclick = () => ask().catch((x) => { $('#err').textContent = x.message; });
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
    $('#go').disabled = true;
    try {
      if (otp && !sent) { await ask(); return; }
      if (otp) await api('/api/my/verify', { method: 'POST', body: { phone: $('#phone').value, code: $('#code').value } });
      else await api('/api/my/login', { method: 'POST', body: { phone: $('#phone').value, ref: $('#ref').value } });
      history.replaceState(null, '', '/my');
      await account();
    } catch (x) { $('#err').textContent = x.message; } finally { $('#go').disabled = false; }
  };
  drawPrices();
}

async function drawPrices() {
  prices = prices || await api('/api/public/prices').catch(() => []);
  const groups = [...new Set(prices.map((p) => p.group))];
  const box = $('#prices');
  if (!box || !groups.length) return;
  box.innerHTML = `<h2>Price list</h2>${groups.map((g, i) => `<details class="card" style="margin-bottom:10px" ${i === 0 ? 'open' : ''}><summary>${esc(g)}</summary><div class="plist">
    ${prices.filter((p) => p.group === g).map((p) => `<div class="kv"><span>${esc(p.name)} <small class="muted mono">· ${p.days} day${p.days === 1 ? '' : 's'}</small></span><b class="mono">${rupees(p.pricePaise)}</b></div>`).join('')}</div></details>`).join('')}`;
}

function days() {
  return [...Array(6)].map((_, i) => {
    const d = new Date(Date.now() + i * 86400000);
    const v = d.toLocaleDateString('en-IN', { ...IST, weekday: 'short', day: 'numeric', month: 'short' });
    return `<option value="${v}">${i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : v}</option>`;
  }).join('');
}

async function account() {
  let d;
  try { d = await api('/api/my'); } catch (x) { if (x.status === 401) return login(); throw x; }
  $('#out').classList.remove('hidden');
  const p = d.profile;
  $('#brand').innerHTML = brandHtml(d.shop, 'Account');
  const active = d.orders.filter((o) => ['received', 'ready'].includes(o.status));
  view.innerHTML = `
    <h1>hi <b class="p">${esc((p.name || 'there').split(' ')[0])}</b></h1>
    <p class="kicker">${esc(p.phone)} · ${d.orders.length} order${d.orders.length === 1 ? '' : 's'}</p>
    <div class="card dark hero">
      <div class="k">To pay</div><div class="v"><b>${rupees(d.duePaise)}</b></div>
      <div class="mono" style="font-size:12px;color:#bdbdc4">${active.length} order${active.length === 1 ? '' : 's'} in progress</div>
      ${d.payAll ? `<a class="btn primary block" style="margin-top:12px" href="${esc(d.payAll)}">Pay ${rupees(d.duePaise)} by UPI</a>` : ''}
    </div>

    <h2>Book a pickup</h2>
    <form class="card" id="book">
      ${p.name ? '' : '<div class="field"><label for="bname">Your name</label><input id="bname" type="text" maxlength="60" autocomplete="name" required></div>'}
      <div class="field"><label for="baddr">Pickup address</label>
        ${p.addresses.length ? `<select id="bsel">${p.addresses.map((a, i) => `<option value="${i}">${esc(a)}</option>`).join('')}<option value="new">+ New address</option></select>` : ''}
        <textarea id="baddr" maxlength="200" placeholder="Door no, street, area, landmark" class="${p.addresses.length ? 'hidden' : ''}" style="margin-top:8px"></textarea></div>
      <div class="row"><div class="field"><label for="bday">Day</label><select id="bday">${days()}</select></div>
        <div class="field"><label for="btime">Time</label><select id="btime"><option>9 am – 12 pm</option><option>12 – 3 pm</option><option selected>3 – 6 pm</option><option>6 – 8 pm</option></select></div></div>
      <div class="field"><label for="bnotes">Notes (optional)</label><input id="bnotes" type="text" maxlength="200" placeholder="e.g. 2 silk sarees for dry clean"></div>
      <p class="err" id="berr" role="alert"></p>
      <button class="btn primary block">Book pickup</button>
    </form>
    ${d.bookings.length ? `<div class="list" style="margin-top:10px">${d.bookings.map((j) => `<div class="o"><div class="l1"><b>Pickup ${esc(j.jobNo)}</b><span class="pill">${j.status === 'assigned' ? 'Assigned' : 'Booked'}</span></div><div class="l2"><span>${esc(j.slot || 'Earliest slot')}</span></div></div>`).join('')}</div>` : ''}

    <h2>My orders</h2>
    <div class="list">${d.orders.map((o) => `
      <div class="o">
        <div class="l1"><span><span class="no">${esc(o.orderNo)}</span> · ${fmtDate(o.createdAt)}</span><span class="pill ${o.status}">${statusText(o)}</span></div>
        <div class="l2"><span>${o.pieces} pcs · ${rupees(o.totalPaise)}${o.balancePaise > 0 && o.status !== 'cancelled' ? ` · <b class="bal">${rupees(o.balancePaise)} due</b>` : ''}</span><a href="${esc(o.billUrl)}">${o.balancePaise > 0 && o.status !== 'cancelled' ? 'Pay / track →' : 'Bill &amp; tracking →'}</a></div>
        ${o.status === 'delivered' ? (o.feedback?.rating ? `<div class="mono gold" style="margin-top:8px">${'★'.repeat(o.feedback.rating)}${'☆'.repeat(5 - o.feedback.rating)}</div>`
          : `<div class="stars" data-order="${esc(o.orderNo)}" aria-label="Rate ${esc(o.orderNo)}">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-n="${n}" aria-label="${n} star${n > 1 ? 's' : ''}">★</button>`).join('')}</div>`) : ''}
      </div>`).join('') || '<p class="empty">No orders yet.</p>'}</div>

    <h2>Something wrong?</h2>
    <form class="card" id="iss">
      <div class="row"><div class="field"><label for="iord">Order</label><select id="iord"><option value="">Not about one order</option>${d.orders.slice(0, 20).map((o) => `<option>${esc(o.orderNo)}</option>`).join('')}</select></div>
        <div class="field"><label for="itop">About</label><select id="itop" required><option value="">Choose…</option>${['Damage or stain', 'Missing item', 'Delay', 'Billing or payment', 'Other'].map((t) => `<option>${t}</option>`).join('')}</select></div></div>
      <div class="field"><label for="imsg">What happened</label><textarea id="imsg" maxlength="600" required></textarea></div>
      <p class="err" id="ierr" role="alert"></p>
      <button class="btn block">Send to the shop</button>
    </form>

    <h2>Payments</h2>
    <div class="card">${d.payments.map((x) => `<div class="kv"><span>${esc(x.receiptNo || '')} · ${fmtDate(x.at)} · ${esc(x.orderNo)} · ${x.mode.toUpperCase()}</span><span>${rupees(x.amountPaise)}</span></div>`).join('') || '<p class="mono muted" style="margin:0;font-size:13px">No payments yet.</p>'}</div>

    <h2>My details</h2>
    <form class="card" id="prof">
      <div class="field"><label for="pname">Name</label><input id="pname" type="text" maxlength="60" value="${esc(p.name)}" required></div>
      <label>Saved addresses</label>
      <div class="addr">${[0, 1, 2].map((i) => `<input type="text" maxlength="200" data-addr="${i}" placeholder="Address ${i + 1}" value="${esc(p.addresses[i] || '')}" aria-label="Address ${i + 1}">`).join('')}</div>
      <label class="mini" style="margin:14px 0"><input type="checkbox" id="promos" ${p.promos ? 'checked' : ''}> Send me offers on WhatsApp</label>
      <button class="btn black block">Save details</button>
    </form>
    <div class="card" style="margin-top:12px">
      <p class="mono muted" style="margin:0 0 10px;font-size:13px">Delete your account, saved addresses and offer settings. Past bills stay with the shop for tax records. <a href="/privacy">Privacy policy</a></p>
      <button class="btn block" id="delacct" type="button" style="background:#fff;color:#b91c1c;border:1px solid #fecaca">Delete my account</button>
    </div>
    <div id="prices"></div>`;

  const sel = $('#bsel');
  if (sel) sel.onchange = () => $('#baddr').classList.toggle('hidden', sel.value !== 'new');
  const bookId = (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^\w-]/g, '');
  $('#book').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('#book button.primary');
    if (btn.disabled) return;
    btn.disabled = true;
    $('#berr').textContent = '';
    const address = sel && sel.value !== 'new' ? p.addresses[Number(sel.value)] : $('#baddr').value;
    try {
      const r = await api('/api/my/book', { method: 'POST', body: { name: $('#bname')?.value || undefined, address, slot: `${$('#bday').value}, ${$('#btime').value}`, notes: $('#bnotes').value, clientId: bookId } });
      const nm = $('#bname')?.value.trim();
      if ((!sel && address.trim() && !p.addresses.includes(address.trim())) || nm) await api('/api/my/profile', { method: 'PATCH', body: { ...(address.trim() && !p.addresses.includes(address.trim()) ? { addresses: [address.trim()] } : {}), ...(nm ? { name: nm } : {}) } }).catch(() => {});
      toast(r.duplicate ? `You already have pickup ${r.jobNo} booked` : `Pickup ${r.jobNo} booked`);
      await account();
    } catch (x) { $('#berr').textContent = x.message; btn.disabled = false; }
  };
  $$('.stars[data-order]').forEach((box) => {
    const btns = $$('button', box);
    btns.forEach((b) => {
      b.onmouseenter = () => btns.forEach((x) => x.classList.toggle('on', Number(x.dataset.n) <= Number(b.dataset.n)));
      b.onclick = async () => {
        const comment = prompt('Thanks! Anything we can do better? (optional)') || '';
        try {
          await api('/api/my/feedback', { method: 'POST', body: { orderNo: box.dataset.order, rating: Number(b.dataset.n), comment } });
          toast('Thanks for rating us!');
          await account();
        } catch (x) { toast(x.message); }
      };
    });
  });
  $('#iss').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('#iss button');
    if (btn.disabled) return;
    btn.disabled = true;
    $('#ierr').textContent = '';
    try {
      const r = await api('/api/my/issues', { method: 'POST', body: { orderNo: $('#iord').value || undefined, topic: $('#itop').value, message: $('#imsg').value } });
      toast(`Sent (${r.issueNo}). The shop will contact you.`);
      $('#iss').reset();
    } catch (x) { $('#ierr').textContent = x.message; } finally { btn.disabled = false; }
  };
  $('#prof').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/api/my/profile', { method: 'PATCH', body: { name: $('#pname').value, addresses: $$('[data-addr]').map((i) => i.value.trim()).filter(Boolean), promos: $('#promos').checked } });
      toast('Saved');
      await account();
    } catch (x) { toast(x.message); }
  };
  $('#delacct').onclick = async () => {
    if (!confirm('Delete your account? Your saved details are removed and open pickup requests are cancelled. This cannot be undone.')) return;
    try { await api('/api/my/delete', { method: 'POST' }); toast('Your account was deleted'); login(); } catch (x) { toast(x.message); }
  };
  drawPrices();
}

$('#out').onclick = async () => { await api('/api/my/logout', { method: 'POST' }).catch(() => {}); login(); };
account().catch((x) => { view.innerHTML = `<p class="empty">${esc(x.message)}</p>`; });
