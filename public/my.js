import { tr, itemName, dateText, pageLang, hasLang, setPageLang, SLOTS } from '/i18n.js?v=3';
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
const prices = {}; // one price list per branch
let branches = []; // [{ code, name, address, phone, hours }]
const branchLabel = (code) => T(branches.find((b) => b.code === code)?.name || '');
// The branch to suggest: where they were last, else the one used on this phone, else they choose.
let near = '';
try { near = [new URLSearchParams(location.search).get('branch'), localStorage.getItem('wb-my-branch')].find(Boolean) || ''; } catch { /* private mode */ }
const branchSeg = (id, on) => `<div class="seg" id="${id}">${branches.map((b) => `<button type="button" data-v="${b.code}" class="${b.code === on ? 'on' : ''}">${T(b.name)}</button>`).join('')}</div>`;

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
  branches = shopInfo.branches || [];
  const ref = new URLSearchParams(location.search).get('ref') || '';
  const otp = !!shopInfo.otp;
  const mail = !!shopInfo.email, google = !!shopInfo.google;
  const gerr = new URLSearchParams(location.search).get('gerr');
  view.innerHTML = `
    <h1>${T('My orders')}</h1>
    <p class="kicker">${T('Track orders, pay dues and book pickups')}</p>
    ${google || mail ? `<div class="card" id="mailbox">
      ${google ? `<a class="btn block gbtn" id="gbtn" href="/api/my/google${ref ? `?ref=${encodeURIComponent(ref)}` : ''}"><svg viewBox="0 0 18 18" width="18" height="18" aria-hidden="true"><path fill="#4285F4" d="M17.6 9.2c0-.6-.1-1.2-.2-1.7H9v3.3h4.8a4.1 4.1 0 0 1-1.8 2.7v2.2h2.9c1.7-1.6 2.7-3.9 2.7-6.5z"/><path fill="#34A853" d="M9 18c2.4 0 4.5-.8 6-2.2l-2.9-2.2c-.8.5-1.8.9-3.1.9-2.4 0-4.4-1.6-5.1-3.8H.9V13A9 9 0 0 0 9 18z"/><path fill="#FBBC05" d="M3.9 10.7a5.4 5.4 0 0 1 0-3.4V5H.9a9 9 0 0 0 0 8.1z"/><path fill="#EA4335" d="M9 3.6c1.3 0 2.5.5 3.4 1.3L15 2.3A9 9 0 0 0 .9 5l3 2.3C4.6 5.200 6.600 3.600 9 3.600z"/></svg>${T('Continue with Google')}</a>` : ''}
      ${google && mail ? `<div class="or">${T('or')}</div>` : ''}
      ${mail ? `<form id="mf"><div class="field"><label for="em">${T('Email address')}</label><input id="em" type="email" autocomplete="email" maxlength="120" required placeholder="you@gmail.com"></div>
        <div class="field hidden" id="emRow"><label for="emcode">${T('6-digit code')}</label><input id="emcode" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="••••••"></div>
        <button class="btn ${google ? '' : 'primary'} block" id="emgo">${T('Email me a code')}</button></form>` : ''}
      <p class="err" id="emerr" role="alert">${gerr === '2' ? T('This email already belongs to another account') : gerr ? T('Google sign-in did not finish. Please try again.') : ''}</p>
      <p class="mono muted" style="font-size:12px;margin:0">${T('New here? This creates your account.')}</p>
    </div>
    <div class="or">${T('or use your mobile number')}</div>` : ''}
    <form class="card" id="f">
      <div class="field"><label for="phone">${T('Your mobile number')}</label><input id="phone" type="tel" inputmode="numeric" maxlength="14" autocomplete="tel" required placeholder="98429 27474"></div>
      ${otp ? `<div class="field hidden" id="codeRow"><label for="code">${T('6-digit code')}</label><input id="code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="••••••"></div>`
        : `<div class="field"><label for="ref">${T('Any bill or booking number')}</label><input id="ref" type="text" maxlength="12" required placeholder="WB-0012 or J-0004" value="${esc(ref)}" style="text-transform:uppercase"></div>`}
      <p class="err" id="err" role="alert">${esc(err)}</p>
      <button class="btn ${google || mail ? '' : 'primary'} block" id="go">${T(otp ? 'Send me a code' : 'Open my account')}</button>
      ${otp ? '<button type="button" class="link hidden" id="resend" style="margin-top:8px">' + T('Send a new code') + '</button>' : ''}
    </form>
    <p class="mono muted" style="font-size:12px;line-height:1.6">${T(otp ? 'New customers can sign up the same way.' : 'Your bill number is on the WhatsApp bill we sent you.')} <a href="/book">${T('Or book a pickup without logging in.')}</a></p>
    <div id="prices"></div>`;
  if (!google && !mail) $('#phone').focus();
  if (mail) wireEmail($('#mf'), $('#emerr'), false);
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

/** The "email me a code" form, on the login page and in My details (link = add it to the account that is open). */
function wireEmail(form, errBox, link) {
  let to = '';
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('#emgo');
    btn.disabled = true;
    errBox.textContent = '';
    const email = $('#em').value.trim();
    try {
      if (to !== email) {
        await api('/api/my/email/otp', { method: 'POST', body: { email } });
        to = email;
        $('#emRow').classList.remove('hidden');
        btn.textContent = T(link ? 'Add this email' : 'Log in');
        errBox.innerHTML = `<span style="color:var(--ok)">${esc(T('Code sent to {email}. It works for 10 minutes. Check spam too.', { email }))}</span>`;
        $('#emcode').value = '';
        $('#emcode').focus();
        return;
      }
      await api('/api/my/email/verify', { method: 'POST', body: { email, code: $('#emcode').value, link } });
      if (!link) keepRef();
      await account();
    } catch (x) { errBox.textContent = x.message; } finally { btn.disabled = false; }
  };
}
// The bill number a customer arrived with (from the link on their bill) fills itself in when they add their number.
let cameWith = new URLSearchParams(location.search).get('ref') || '';
const keepRef = () => history.replaceState(null, '', '/my');

/** After an email or Google login that has no mobile number yet. */
function addPhone(d) {
  const p = d.profile;
  $('#brand').innerHTML = brandHtml(d.shop, T('Account'));
  view.innerHTML = `
    <h1>${esc(T('Hi {name}', { name: p.name ? p.name.split(' ')[0] : T('there') }))}</h1>
    <p class="kicker">${esc(p.email)}</p>
    ${p.claimPhone ? `<div class="card" id="pend"><b>${T('Almost done')}</b><p style="margin:6px 0 0;font-size:14px">${esc(T('Give the number {phone} at the shop. We link your orders to this account at the counter, or enter a bill number below to do it now.', { phone: p.claimPhone }))}</p></div>` : ''}
    <h2>${T(p.claimPhone ? 'See your orders now' : 'Add your mobile number')}</h2>
    <form class="card" id="pf">
      <p class="mono muted" style="margin:0 0 12px;font-size:13px">${T('Your bills are saved under your mobile number.')}</p>
      <div class="field"><label for="pfname">${T('Your name')}</label><input id="pfname" type="text" maxlength="60" autocomplete="name" required value="${esc(p.name)}"></div>
      <div class="field"><label for="pfphone">${T('Your mobile number')}</label><input id="pfphone" type="tel" inputmode="numeric" maxlength="14" autocomplete="tel" required placeholder="98429 27474" value="${esc(p.claimPhone)}"></div>
      ${d.otp ? `<div class="field hidden" id="pfRow"><label for="pfcode">${T('6-digit code')}</label><input id="pfcode" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="••••••"></div>`
        : `<div class="field"><label for="pfref">${T('A bill number, if you have one')}</label><input id="pfref" type="text" maxlength="12" placeholder="WB-0012" value="${esc(cameWith)}" style="text-transform:uppercase"></div>`}
      <p class="err" id="pferr" role="alert"></p>
      <button class="btn primary block" id="pfgo">${T(d.otp ? 'Send me a code' : 'Save')}</button>
    </form>
    ${p.claimPhone ? bookForm(p) : ''}
    ${bookingList(d.bookings)}
    <p style="margin-top:20px"><button class="link" type="button" id="delacct">${T('Delete my account')}</button></p>
    <div id="prices"></div>`;
  let sent = '';
  $('#pf').onsubmit = async (e) => {
    e.preventDefault();
    $('#pfgo').disabled = true;
    $('#pferr').textContent = '';
    const phone = $('#pfphone').value;
    try {
      const r = await api('/api/my/phone', { method: 'POST', body: { name: $('#pfname').value, phone, ...(d.otp ? (sent === phone ? { code: $('#pfcode').value || '0' } : {}) : { ref: $('#pfref').value }) } });
      if (r.need === 'code') {
        sent = phone;
        $('#pfRow').classList.remove('hidden');
        $('#pfgo').textContent = T('Show my orders');
        $('#pferr').innerHTML = `<span style="color:var(--ok)">${esc(T('Code sent on {via}. It works for 10 minutes.', { via: r.via }))}</span>`;
        $('#pfcode').focus();
        return;
      }
      cameWith = '';
      keepRef();
      toast(T('Saved'));
      await account();
    } catch (x) { $('#pferr').textContent = x.message; } finally { if ($('#pfgo')) $('#pfgo').disabled = false; }
  };
  wireBooking(p);
  wireDelete();
  drawPrices();
}

function bookForm(p) {
  return `<h2>${T('Book a pickup')}</h2>
    <form class="card" id="book">
      ${branches.length > 1 ? `<div class="field" role="group" aria-label="${T('Branch')}"><label>${T('Which branch is near you?')}</label>${branchSeg('bbr', near)}</div>` : ''}
      ${p.name ? '' : `<div class="field"><label for="bname">${T('Your name')}</label><input id="bname" type="text" maxlength="60" autocomplete="name" required></div>`}
      <div class="field"><label for="baddr">${T('Pickup address')}</label>
        ${p.addresses.length ? `<select id="bsel">${p.addresses.map((a, i) => `<option value="${i}">${esc(a)}</option>`).join('')}<option value="new">${T('+ New address')}</option></select>` : ''}
        <textarea id="baddr" maxlength="200" placeholder="${T('Door no, street, area, landmark')}" class="${p.addresses.length ? 'hidden' : ''}" style="margin-top:8px"></textarea></div>
      <div class="row"><div class="field"><label for="bday">${T('Day')}</label><select id="bday">${days()}</select></div>
        <div class="field"><label for="btime">${T('Time')}</label><select id="btime">${slotOptions()}</select></div></div>
      <div class="field"><label for="bnotes">${T('Notes (optional)')}</label><input id="bnotes" type="text" maxlength="200" placeholder="${T('e.g. 2 silk sarees for dry clean')}"></div>
      <p class="err" id="berr" role="alert"></p>
      <button class="btn primary block">${T('Book pickup')}</button>
    </form>`;
}
const slotOptions = () => Object.keys(SLOTS).map((x) => `<option value="${x}" ${x === '3 – 6 pm' ? 'selected' : ''}>${dateText(lang, x)}</option>`).join('');
const bookingList = (list) => (list.length ? `<div class="list" id="bookings" style="margin-top:10px">${list.map((j) => `<div class="o"><div class="l1"><b>${T('Pickup {no}', { no: esc(j.jobNo) })}</b><span class="pill">${T(j.status === 'assigned' ? 'Assigned' : 'Booked')}</span></div>
      <div class="l2"><span>${esc(branchLabel(j.branch) ? `${branchLabel(j.branch)} · ` : '')}${esc(j.slot ? dateText(lang, j.slot) : T('Earliest slot'))}</span><button class="link" type="button" data-cancel="${esc(j.jobNo)}">${T('Cancel')}</button></div></div>`).join('')}</div>` : '');
function wireBooking(p) {
  $$('[data-cancel]').forEach((b) => (b.onclick = async () => {
    if (!confirm(T('Cancel this pickup?'))) return;
    try { await api(`/api/my/bookings/${encodeURIComponent(b.dataset.cancel)}/cancel`, { method: 'POST' }); toast(T('Pickup cancelled')); await account(); } catch (x) { toast(x.message); }
  }));
  if (!$('#book')) return;
  $$('#bbr button').forEach((b) => (b.onclick = () => { near = b.dataset.v; $$('#bbr button').forEach((x) => x.classList.toggle('on', x === b)); $('#berr').textContent = ''; }));
  const sel = $('#bsel');
  if (sel) sel.onchange = () => $('#baddr').classList.toggle('hidden', sel.value !== 'new');
  const bookId = (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^\w-]/g, '');
  $('#book').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('#book button.primary');
    if (btn.disabled) return;
    if (branches.length > 1 && !branches.some((b) => b.code === near)) { $('#berr').textContent = T('Please choose a branch first.'); return; }
    btn.disabled = true;
    $('#berr').textContent = '';
    const address = sel && sel.value !== 'new' ? p.addresses[Number(sel.value)] : $('#baddr').value;
    try {
      const r = await api('/api/my/book', { method: 'POST', body: { name: $('#bname')?.value || undefined, address, slot: `${$('#bday').value}, ${$('#btime').value}`, notes: $('#bnotes').value, branch: near || undefined, clientId: bookId } });
      try { localStorage.setItem('wb-my-branch', near); } catch { /* private mode */ }
      const nm = $('#bname')?.value.trim();
      if (p.phone && ((!sel && address.trim() && !p.addresses.includes(address.trim())) || nm)) await api('/api/my/profile', { method: 'PATCH', body: { ...(address.trim() && !p.addresses.includes(address.trim()) ? { addresses: [address.trim()] } : {}), ...(nm ? { name: nm } : {}) } }).catch(() => {});
      toast(T(r.duplicate ? 'You already have pickup {no} booked' : 'Pickup {no} booked', { no: r.jobNo }));
      await account();
    } catch (x) { $('#berr').textContent = x.message; btn.disabled = false; }
  };
}
function wireDelete() {
  $('#delacct').onclick = async () => {
    if (!confirm(T('Delete your account? Your saved details are removed and open pickup requests are cancelled. This cannot be undone.'))) return;
    try { await api('/api/my/delete', { method: 'POST' }); toast(T('Your account was deleted')); login(); } catch (x) { toast(x.message); }
  };
}

// Where an order is, in four steps a customer cares about.
const STEPS = ['Received', 'Cleaning', 'Ready', 'Delivered'];
const stepOf = (o) => (o.status === 'delivered' ? 3 : o.status === 'ready' ? 2 : o.stage && o.stage !== 'received' ? 1 : 0);
const steps = (o) => `<ol class="steps4" aria-label="${T(STEPS[stepOf(o)])}">${STEPS.map((x, i) => `<li class="${i < stepOf(o) ? 'past' : i === stepOf(o) ? 'now' : ''}">${T(x)}</li>`).join('')}</ol>`;
function orderBox(o) {
  const live = ['received', 'ready'].includes(o.status);
  const due = o.balancePaise > 0 && o.status !== 'cancelled';
  return `<div class="o" data-no="${esc(o.orderNo)}">
        <div class="l1"><span><span class="no">${esc(o.orderNo)}</span> · ${fmtDate(o.createdAt)}${branchLabel(o.branch) ? ` · ${esc(branchLabel(o.branch))}` : ''}</span><span class="pill ${o.status}">${statusText(o)}</span></div>
        ${live ? `${steps(o)}<p class="when">${o.status === 'ready' ? T('Ready to collect') : T('Ready by {date}', { date: fmtDate(o.dueDate) })}</p>` : ''}
        <p class="what">${o.items.map((i) => `${i.qty} × ${esc(itemName(lang, i.name))}`).join(', ')}</p>
        <div class="l2"><span>${T('{n} pcs', { n: o.pieces })} · ${rupees(o.totalPaise)}${due ? ` · <b class="bal">${T('{amount} due', { amount: rupees(o.balancePaise) })}</b>` : ''}</span><span class="acts"><a href="${esc(o.pdfUrl)}" target="_blank" rel="noopener">PDF</a><a href="${esc(o.billUrl)}">${due ? T('Pay / track') : esc(T('Bill & tracking'))}</a></span></div>
        ${o.delivery ? `<p class="when">${esc(T('Home delivery booked: {slot}', { slot: o.delivery.slot ? dateText(lang, o.delivery.slot) : T('Earliest slot') }))}</p>`
          : live ? `<button class="btn sm" type="button" data-home="${esc(o.orderNo)}">${T('Deliver it to my home')}</button>` : ''}
        ${o.status === 'delivered' ? (o.feedback?.rating ? `<div class="mono gold" style="margin-top:8px">${'★'.repeat(o.feedback.rating)}${'☆'.repeat(5 - o.feedback.rating)}</div>`
          : `<div class="stars" data-order="${esc(o.orderNo)}" aria-label="${T('Rate {no}', { no: esc(o.orderNo) })}">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-n="${n}" aria-label="${n} star${n > 1 ? 's' : ''}">★</button>`).join('')}</div>`) : ''}
      </div>`;
}
function wireHome(p) {
  $$('[data-home]').forEach((b) => (b.onclick = () => {
    const no = b.dataset.home;
    b.insertAdjacentHTML('afterend', `<form class="home"><div class="field"><label>${T('Delivery address')}<textarea maxlength="200" name="address" required placeholder="${T('Door no, street, area, landmark')}">${esc(p.addresses[0] || '')}</textarea></label></div>
      <div class="row"><div class="field"><label>${T('Day')}<select name="day">${days()}</select></label></div><div class="field"><label>${T('Time')}<select name="time">${slotOptions()}</select></label></div></div>
      <p class="err" role="alert"></p><button class="btn primary block">${T('Book home delivery')}</button></form>`);
    const f = b.nextElementSibling;
    b.remove();
    f.onsubmit = async (e) => {
      e.preventDefault();
      const btn = $('button', f);
      btn.disabled = true;
      try {
        await api(`/api/my/orders/${encodeURIComponent(no)}/deliver`, { method: 'POST', body: { address: f.address.value, slot: `${f.day.value}, ${f.time.value}` } });
        toast(T('Home delivery booked'));
        await account();
      } catch (x) { $('.err', f).textContent = x.message; btn.disabled = false; }
    };
  }));
}

async function drawPrices(at = branches.some((b) => b.code === near) ? near : branches[0]?.code || '') {
  prices[at] = prices[at] || await api(`/api/public/prices${at ? `?branch=${at}` : ''}`).catch(() => []);
  const groups = [...new Set(prices[at].map((p) => p.group))];
  const box = $('#prices');
  if (!box || !groups.length) return;
  box.innerHTML = `<h2>${T('Price list')}</h2>${branches.length > 1 ? `<div style="margin-bottom:12px">${branchSeg('pbr', at)}</div>` : ''}${groups.map((g, i) => `<details class="card" style="margin-bottom:10px" ${i === 0 ? 'open' : ''}><summary>${esc(itemName(lang, g))}</summary><div class="plist">
    ${prices[at].filter((p) => p.group === g).map((p) => `<div class="kv"><span>${esc(itemName(lang, p.name))} <small class="muted mono">· ${plural(p.days, '{n} day', '{n} days')}</small></span><b class="mono">${rupees(p.pricePaise)}</b></div>`).join('')}</div></details>`).join('')}`;
  $$('#pbr button').forEach((b) => (b.onclick = () => drawPrices(b.dataset.v)));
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
  branches = d.branches || [];
  if (!branches.some((b) => b.code === near)) near = d.orders?.[0]?.branch || '';
  // First visit on this phone: use the language the customer chose before (or the counter chose for them).
  if (d.needsPhone) return addPhone(d);
  if (p.lang && !hasLang() && p.lang !== lang) { lang = p.lang; setPageLang(lang); header(); }
  $('#brand').innerHTML = brandHtml(d.shop, T('Account'));
  const active = d.orders.filter((o) => ['received', 'ready'].includes(o.status));
  const past = d.orders.filter((o) => !active.includes(o));
  view.innerHTML = `
    <h1>${esc(T('Hi {name}', { name: p.name ? p.name.split(' ')[0] : T('there') }))}</h1>
    <p class="kicker">${esc(p.phone)} · ${plural(d.orders.length, '{n} order', '{n} orders')}</p>
    <div class="card dark hero">
      <div class="k">${T('To pay')}</div><div class="v"><b>${rupees(d.duePaise)}</b></div>
      <div class="mono" style="font-size:12px;color:#bdbdc4">${plural(active.length, '{n} order in progress', '{n} orders in progress')}</div>
      ${d.pay.filter((x) => x.url).map((x) => `<a class="btn primary block" style="margin-top:12px" href="${esc(x.url)}">${d.pay.length > 1 ? T('Pay {amount} to {branch} by UPI', { amount: rupees(x.duePaise), branch: T(x.name) }) : T('Pay {amount} by UPI', { amount: rupees(x.duePaise) })}</a>`).join('')}
    </div>

    ${active.length ? `<h2>${T('In progress')}</h2><div class="list" id="live">${active.map(orderBox).join('')}</div>` : ''}

    ${bookForm(p)}
    ${bookingList(d.bookings)}

    <h2>${T('Past orders')}</h2>
    ${past.length > 5 ? `<div class="field"><input type="search" id="find" placeholder="${T('Find by bill number or garment')}" aria-label="${T('Find by bill number or garment')}"></div>` : ''}
    <div class="list" id="past">${past.map(orderBox).join('') || `<p class="empty">${T('No orders yet.')}</p>`}</div>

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
      ${p.email ? `<label class="mini" style="margin:0 0 14px"><input type="checkbox" id="pmail" ${p.emailUpdates ? 'checked' : ''}> ${esc(T('Send bills and updates to {email}', { email: p.email }))}</label>` : ''}
      <div class="field"><label for="plang">${T('Language for pages and WhatsApp messages')}</label><select id="plang"><option value="en" ${lang === 'en' ? 'selected' : ''}>English</option><option value="ta" ${lang === 'ta' ? 'selected' : ''}>தமிழ்</option></select></div>
      <button class="btn black block">${T('Save details')}</button>
    </form>
    ${p.logins.length || d.canEmail || d.canGoogle ? `<div class="card" style="margin-top:12px" id="logins"><b>${T('Email login')}</b>
      ${p.logins.length ? p.logins.map((l) => `<div class="kv"><span>${esc(l.email)}</span><span class="muted">${l.google ? 'Google' : T('Code by email')}</span></div>`).join('') : `<p class="mono muted" style="margin:6px 0 12px;font-size:13px">${T('Add your email to log in with it and get every bill in your inbox.')}</p>
      ${d.canGoogle ? `<a class="btn block" href="/api/my/google?link=1">${T('Connect Google')}</a>` : ''}${d.canGoogle && d.canEmail ? `<div class="or">${T('or')}</div>` : ''}
      ${d.canEmail ? `<form id="mf"><div class="field"><label for="em">${T('Email address')}</label><input id="em" type="email" autocomplete="email" maxlength="120" required value="${esc(p.email)}" placeholder="you@gmail.com"></div>
        <div class="field hidden" id="emRow"><label for="emcode">${T('6-digit code')}</label><input id="emcode" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6"></div>
        <p class="err" id="emerr" role="alert"></p><button class="btn block" id="emgo">${T('Email me a code')}</button></form>` : ''}`}</div>` : ''}
    <div class="card" style="margin-top:12px">
      <p class="mono muted" style="margin:0 0 10px;font-size:13px">${T('Delete your account, saved addresses and offer settings. Past bills stay with the shop for tax records.')} <a href="/privacy">${T('Privacy policy')}</a></p>
      <button class="btn block" id="delacct" type="button" style="background:#fff;color:#b91c1c;border:1px solid #fecaca">${T('Delete my account')}</button>
    </div>
    <div id="prices"></div>`;

  wireBooking(p);
  wireHome(p);
  if ($('#mf')) wireEmail($('#mf'), $('#emerr'), true);
  if ($('#find')) $('#find').oninput = (e) => { const q = e.target.value.trim().toLowerCase(); $$('#past .o').forEach((x) => { x.hidden = !x.textContent.toLowerCase().includes(q); }); };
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
      await api('/api/my/profile', { method: 'PATCH', body: { name: $('#pname').value, addresses: $$('[data-addr]').map((i) => i.value.trim()).filter(Boolean), promos: $('#promos').checked, ...($('#pmail') ? { emailUpdates: $('#pmail').checked } : {}), lang: $('#plang').value } });
      if ($('#plang').value !== lang) { lang = $('#plang').value; setPageLang(lang); header(); }
      toast(T('Saved'));
      await account();
    } catch (x) { toast(x.message); }
  };
  wireDelete();
  drawPrices();
}

$('#out').onclick = async () => { await api('/api/my/logout', { method: 'POST' }).catch(() => {}); login(); };
header();
account().catch((x) => { view.innerHTML = `<p class="empty">${esc(x.message)}</p>`; });
