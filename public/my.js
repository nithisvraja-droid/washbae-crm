import { tr, itemName, dateText, pageLang, hasLang, setPageLang, SLOTS } from '/i18n.js?v=1';
let lang = pageLang();
const T = (x, v) => tr(lang, x, v);
const plural = (n, one, many) => T(n === 1 ? one : many, { n });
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
const fmtDate = (d) => dateText(lang, new Date(d).toLocaleDateString('en-IN', { ...IST, day: 'numeric', month: 'short', year: 'numeric' }));
const STATUS = { received: 'In process', ready: 'Ready', delivered: 'Delivered', cancelled: 'Cancelled' };
const STAGE = { received: 'Received', washing: 'Washing', drycleaning: 'Dry cleaning', drying: 'Drying', ironing: 'Ironing', packing: 'Packing' };
const statusText = (o) => T(o.status === 'received' ? STAGE[o.stage] || 'Received' : STATUS[o.status]);
let prices = null;

async function api(path, { method = 'GET', body } = {}) {
  const r = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(r.status === 429 ? T('Too many tries. Please wait a few minutes.') : data.error || T('Something went wrong'));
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
let signedIn = false;
function header() {
  document.documentElement.lang = lang;
  document.title = `${T('My orders')} · Washbae`;
  $('#out').textContent = T('Log out');
  $('#lang').textContent = lang === 'ta' ? 'English' : 'தமிழ்';
  $('#lang').lang = lang === 'ta' ? 'en' : 'ta';
  $('#brand').innerHTML = brandHtml(shopInfo, T('Account'));
}
$('#lang').onclick = async () => {
  lang = lang === 'ta' ? 'en' : 'ta';
  setPageLang(lang);
  header();
  if (signedIn) { await api('/api/my/profile', { method: 'PATCH', body: { lang } }).catch(() => {}); await account(); } else await login();
};
async function login(err = '') {
  signedIn = false;
  $('#out').classList.add('hidden');
  shopInfo = shopInfo || await api('/api/public/shop').catch(() => ({}));
  const ref = new URLSearchParams(location.search).get('ref') || '';
  const otp = !!shopInfo.otp;
  view.innerHTML = `
    <h1>${T('My orders')}</h1>
    <p class="kicker">${T('Track orders, pay dues and book pickups')}</p>
    <form class="card" id="f">
      <div class="field"><label for="phone">${T('Your mobile number')}</label><input id="phone" type="tel" inputmode="numeric" maxlength="14" autocomplete="tel" required placeholder="98429 27474"></div>
      ${otp ? `<div class="field hidden" id="codeRow"><label for="code">${T('6-digit code')}</label><input id="code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="••••••"></div>`
        : `<div class="field"><label for="ref">${T('Any bill or booking number')}</label><input id="ref" type="text" maxlength="12" required placeholder="WB-0012 or J-0004" value="${esc(ref)}" style="text-transform:uppercase"></div>`}
      <p class="err" id="err" role="alert">${esc(err)}</p>
      <button class="btn primary block" id="go">${T(otp ? 'Send me a code' : 'Open my account')}</button>
      ${otp ? '<button type="button" class="link hidden" id="resend" style="margin-top:8px">' + T('Send a new code') + '</button>' : ''}
    </form>
    <p class="mono muted" style="font-size:12px;line-height:1.6">${T(otp ? 'New customers can sign up the same way.' : 'Your bill number is on the WhatsApp bill we sent you.')} <a href="/book">${T('Or book a pickup without logging in.')}</a></p>
    <div id="prices"></div>`;
  $('#phone').focus();
  let sent = false;
  const ask = async () => {
    const r = await api('/api/my/otp', { method: 'POST', body: { phone: $('#phone').value } });
    sent = true;
    $('#codeRow').classList.remove('hidden');
    $('#resend').classList.remove('hidden');
    $('#go').textContent = T('Log in');
    $('#err').textContent = '';
    $('#err').insertAdjacentHTML('afterbegin', `<span style="color:var(--ok)">${esc(T('Code sent on {via}. It works for 10 minutes.', { via: r.via }))}</span>`);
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
  box.innerHTML = `<h2>${T('Price list')}</h2>${groups.map((g, i) => `<details class="card" style="margin-bottom:10px" ${i === 0 ? 'open' : ''}><summary>${esc(itemName(lang, g))}</summary><div class="plist">
    ${prices.filter((p) => p.group === g).map((p) => `<div class="kv"><span>${esc(itemName(lang, p.name))} <small class="muted mono">· ${plural(p.days, '{n} day', '{n} days')}</small></span><b class="mono">${rupees(p.pricePaise)}</b></div>`).join('')}</div></details>`).join('')}`;
}

function days() {
  return [...Array(6)].map((_, i) => {
    const d = new Date(Date.now() + i * 86400000);
    const v = d.toLocaleDateString('en-IN', { ...IST, weekday: 'short', day: 'numeric', month: 'short' });
    return `<option value="${v}">${i === 0 ? T('Today') : i === 1 ? T('Tomorrow') : dateText(lang, v)}</option>`;
  }).join('');
}

async function account() {
  let d;
  try { d = await api('/api/my'); } catch (x) { if (x.status === 401) return login(); throw x; }
  $('#out').classList.remove('hidden');
  const p = d.profile;
  signedIn = true;
  // First visit on this phone: use the language the customer chose before (or the counter chose for them).
  if (p.lang && !hasLang() && p.lang !== lang) { lang = p.lang; setPageLang(lang); header(); }
  $('#brand').innerHTML = brandHtml(d.shop, T('Account'));
  const active = d.orders.filter((o) => ['received', 'ready'].includes(o.status));
  view.innerHTML = `
    <h1>${esc(T('Hi {name}', { name: p.name ? p.name.split(' ')[0] : T('there') }))}</h1>
    <p class="kicker">${esc(p.phone)} · ${plural(d.orders.length, '{n} order', '{n} orders')}</p>
    <div class="card dark hero">
      <div class="k">${T('To pay')}</div><div class="v"><b>${rupees(d.duePaise)}</b></div>
      <div class="mono" style="font-size:12px;color:#bdbdc4">${plural(active.length, '{n} order in progress', '{n} orders in progress')}</div>
      ${d.payAll ? `<a class="btn primary block" style="margin-top:12px" href="${esc(d.payAll)}">${T('Pay {amount} by UPI', { amount: rupees(d.duePaise) })}</a>` : ''}
    </div>

    <h2>${T('Book a pickup')}</h2>
    <form class="card" id="book">
      ${p.name ? '' : `<div class="field"><label for="bname">${T('Your name')}</label><input id="bname" type="text" maxlength="60" autocomplete="name" required></div>`}
      <div class="field"><label for="baddr">${T('Pickup address')}</label>
        ${p.addresses.length ? `<select id="bsel">${p.addresses.map((a, i) => `<option value="${i}">${esc(a)}</option>`).join('')}<option value="new">${T('+ New address')}</option></select>` : ''}
        <textarea id="baddr" maxlength="200" placeholder="${T('Door no, street, area, landmark')}" class="${p.addresses.length ? 'hidden' : ''}" style="margin-top:8px"></textarea></div>
      <div class="row"><div class="field"><label for="bday">${T('Day')}</label><select id="bday">${days()}</select></div>
        <div class="field"><label for="btime">${T('Time')}</label><select id="btime">${Object.keys(SLOTS).map((x) => `<option value="${x}" ${x === '3 – 6 pm' ? 'selected' : ''}>${dateText(lang, x)}</option>`).join('')}</select></div></div>
      <div class="field"><label for="bnotes">${T('Notes (optional)')}</label><input id="bnotes" type="text" maxlength="200" placeholder="${T('e.g. 2 silk sarees for dry clean')}"></div>
      <p class="err" id="berr" role="alert"></p>
      <button class="btn primary block">${T('Book pickup')}</button>
    </form>
    ${d.bookings.length ? `<div class="list" style="margin-top:10px">${d.bookings.map((j) => `<div class="o"><div class="l1"><b>${T('Pickup {no}', { no: esc(j.jobNo) })}</b><span class="pill">${T(j.status === 'assigned' ? 'Assigned' : 'Booked')}</span></div><div class="l2"><span>${esc(j.slot ? dateText(lang, j.slot) : T('Earliest slot'))}</span></div></div>`).join('')}</div>` : ''}

    <h2>${T('My orders')}</h2>
    <div class="list">${d.orders.map((o) => `
      <div class="o">
        <div class="l1"><span><span class="no">${esc(o.orderNo)}</span> · ${fmtDate(o.createdAt)}</span><span class="pill ${o.status}">${statusText(o)}</span></div>
        <div class="l2"><span>${T('{n} pcs', { n: o.pieces })} · ${rupees(o.totalPaise)}${o.balancePaise > 0 && o.status !== 'cancelled' ? ` · <b class="bal">${T('{amount} due', { amount: rupees(o.balancePaise) })}</b>` : ''}</span><a href="${esc(o.billUrl)}">${o.balancePaise > 0 && o.status !== 'cancelled' ? T('Pay / track') : esc(T('Bill & tracking'))} →</a></div>
        ${o.status === 'delivered' ? (o.feedback?.rating ? `<div class="mono gold" style="margin-top:8px">${'★'.repeat(o.feedback.rating)}${'☆'.repeat(5 - o.feedback.rating)}</div>`
          : `<div class="stars" data-order="${esc(o.orderNo)}" aria-label="${T('Rate {no}', { no: esc(o.orderNo) })}">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-n="${n}" aria-label="${n} star${n > 1 ? 's' : ''}">★</button>`).join('')}</div>`) : ''}
      </div>`).join('') || `<p class="empty">${T('No orders yet.')}</p>`}</div>

    <h2>${T('Something wrong?')}</h2>
    <form class="card" id="iss">
      <div class="row"><div class="field"><label for="iord">${T('Order')}</label><select id="iord"><option value="">${T('Not about one order')}</option>${d.orders.slice(0, 20).map((o) => `<option>${esc(o.orderNo)}</option>`).join('')}</select></div>
        <div class="field"><label for="itop">${T('About')}</label><select id="itop" required><option value="">${T('Choose…')}</option>${['Damage or stain', 'Missing item', 'Delay', 'Billing or payment', 'Other'].map((t) => `<option value="${t}">${T(t)}</option>`).join('')}</select></div></div>
      <div class="field"><label for="imsg">${T('What happened')}</label><textarea id="imsg" maxlength="600" required></textarea></div>
      <p class="err" id="ierr" role="alert"></p>
      <button class="btn block">${T('Send to the shop')}</button>
    </form>

    <h2>${T('Payments')}</h2>
    <div class="card">${d.payments.map((x) => `<div class="kv"><span>${esc(x.receiptNo || '')} · ${fmtDate(x.at)} · ${esc(x.orderNo)} · ${T({ cash: 'Cash', upi: 'UPI', card: 'Card', online: 'Online' }[x.mode] || x.mode)}</span><span>${rupees(x.amountPaise)}</span></div>`).join('') || `<p class="mono muted" style="margin:0;font-size:13px">${T('No payments yet.')}</p>`}</div>

    <h2>${T('My details')}</h2>
    <form class="card" id="prof">
      <div class="field"><label for="pname">${T('Name')}</label><input id="pname" type="text" maxlength="60" value="${esc(p.name)}" required></div>
      <label>${T('Saved addresses')}</label>
      <div class="addr">${[0, 1, 2].map((i) => `<input type="text" maxlength="200" data-addr="${i}" placeholder="${T('Address {n}', { n: i + 1 })}" value="${esc(p.addresses[i] || '')}" aria-label="${T('Address {n}', { n: i + 1 })}">`).join('')}</div>
      <label class="mini" style="margin:14px 0"><input type="checkbox" id="promos" ${p.promos ? 'checked' : ''}> ${T('Send me offers on WhatsApp')}</label>
      <div class="field"><label for="plang">${T('Language for pages and WhatsApp messages')}</label><select id="plang"><option value="en" ${lang === 'en' ? 'selected' : ''}>English</option><option value="ta" ${lang === 'ta' ? 'selected' : ''}>தமிழ்</option></select></div>
      <button class="btn black block">${T('Save details')}</button>
    </form>
    <div class="card" style="margin-top:12px">
      <p class="mono muted" style="margin:0 0 10px;font-size:13px">${T('Delete your account, saved addresses and offer settings. Past bills stay with the shop for tax records.')} <a href="/privacy">${T('Privacy policy')}</a></p>
      <button class="btn block" id="delacct" type="button" style="background:#fff;color:#b91c1c;border:1px solid #fecaca">${T('Delete my account')}</button>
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
      toast(T(r.duplicate ? 'You already have pickup {no} booked' : 'Pickup {no} booked', { no: r.jobNo }));
      await account();
    } catch (x) { $('#berr').textContent = x.message; btn.disabled = false; }
  };
  $$('.stars[data-order]').forEach((box) => {
    const btns = $$('button', box);
    btns.forEach((b) => {
      b.onmouseenter = () => btns.forEach((x) => x.classList.toggle('on', Number(x.dataset.n) <= Number(b.dataset.n)));
      b.onclick = async () => {
        const comment = prompt(T('Thanks! Anything we can do better? (optional)')) || '';
        try {
          await api('/api/my/feedback', { method: 'POST', body: { orderNo: box.dataset.order, rating: Number(b.dataset.n), comment } });
          toast(T('Thanks for rating us!'));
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
      toast(T('Sent ({no}). The shop will contact you.', { no: r.issueNo }));
      $('#iss').reset();
    } catch (x) { $('#ierr').textContent = x.message; } finally { btn.disabled = false; }
  };
  $('#prof').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/api/my/profile', { method: 'PATCH', body: { name: $('#pname').value, addresses: $$('[data-addr]').map((i) => i.value.trim()).filter(Boolean), promos: $('#promos').checked, lang: $('#plang').value } });
      if ($('#plang').value !== lang) { lang = $('#plang').value; setPageLang(lang); header(); }
      toast(T('Saved'));
      await account();
    } catch (x) { toast(x.message); }
  };
  $('#delacct').onclick = async () => {
    if (!confirm(T('Delete your account? Your saved details are removed and open pickup requests are cancelled. This cannot be undone.'))) return;
    try { await api('/api/my/delete', { method: 'POST' }); toast(T('Your account was deleted')); login(); } catch (x) { toast(x.message); }
  };
  drawPrices();
}

$('#out').onclick = async () => { await api('/api/my/logout', { method: 'POST' }).catch(() => {}); login(); };
header();
account().catch((x) => { view.innerHTML = `<p class="empty">${esc(x.message)}</p>`; });
