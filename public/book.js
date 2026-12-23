import { tr, dateText, pageLang, setPageLang } from '/i18n.js?v=3';
let lang = pageLang();
const T = (x, v) => tr(lang, x, v);
const $ = (s) => document.querySelector(s);
// Brand mark: the shop's uploaded logo, else the Washbae wordmark, else the shop name as text.
const brandHtml = (shop, label) => {
  const name = String(shop?.shopName || 'Washbae');
  const src = shop?.logoV > 1 ? `/logo?v=${Number(shop.logoV)}` : /^washbae\b/i.test(name) ? '/brand/washbae-wordmark.png' : '';
  const safe = name.replace(/[&<>"']/g, '');
  return `${src ? `<img class="wordmark" src="${src}" alt="${safe}">` : safe} <b>${label}</b>`;
};

const day = $('#day');
const formId = (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^\w-]/g, '');
// The day and time are always sent to the shop in English; only what the customer reads changes.
for (let i = 0; i < 6; i++) {
  const d = new Date(Date.now() + i * 86400000);
  const o = new Option('', d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }));
  o.dataset.i = i;
  o.dataset.short = d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  day.add(o);
}
for (const o of $('#time').options) o.value = o.textContent;
let shopInfo = null;
// The branch: from the link (?branch=tiruppur), else the one used last on this phone, else the customer picks.
const CODES = [...document.querySelectorAll('#branch button')].map((b) => b.dataset.v);
let branch = '';
try { branch = [new URLSearchParams(location.search).get('branch'), localStorage.getItem('wb-my-branch')].find((x) => CODES.includes(x)) || ''; } catch { /* private mode */ }
document.querySelectorAll('#branch button').forEach((b) => { b.onclick = () => { branch = b.dataset.v; $('#err').textContent = ''; paint(); }; });
const english = new Map(); // element -> its English text, so the switch works both ways
function paint() {
  document.documentElement.lang = lang;
  document.title = `${T('Book a pickup')} · ${shopInfo?.shopName || 'Washbae'}`;
  document.querySelectorAll('[data-t]').forEach((el) => {
    if (!english.has(el)) english.set(el, el.textContent.trim());
    el.textContent = T(english.get(el));
  });
  document.querySelectorAll('[data-tp]').forEach((el) => {
    if (!english.has(el)) english.set(el, el.placeholder);
    el.placeholder = T(english.get(el));
  });
  for (const o of day.options) {
    const i = Number(o.dataset.i);
    o.textContent = i === 0 ? `${T('Today')} (${dateText(lang, o.dataset.short)})` : i === 1 ? `${T('Tomorrow')} (${dateText(lang, o.dataset.short)})` : dateText(lang, o.value);
  }
  for (const o of $('#time').options) o.textContent = dateText(lang, o.value);
  $('#lang').textContent = lang === 'ta' ? 'English' : 'தமிழ்';
  $('#lang').lang = lang === 'ta' ? 'en' : 'ta';
  $('#brand').innerHTML = brandHtml(shopInfo, T('Pickup'));
  document.querySelectorAll('#branch button').forEach((b) => { b.classList.toggle('on', b.dataset.v === branch); b.setAttribute('aria-pressed', b.dataset.v === branch); });
  const at = shopInfo?.branches?.find((b) => b.code === branch);
  $('#brinfo').textContent = at ? [at.address, at.phone, at.hours && T('Open {hours}', { hours: at.hours })].filter(Boolean).join(' · ') : '';
  if (done) $('#ref').textContent = T(done.duplicate ? 'You already booked this pickup: {no} · {slot}' : 'Booking {no} · {slot}', { no: done.jobNo, slot: dateText(lang, done.slot) });
}
let done = null;
$('#lang').onclick = () => { lang = lang === 'ta' ? 'en' : 'ta'; setPageLang(lang); $('#err').textContent = ''; paint(); };
paint();
fetch('/api/public/shop').then((r) => r.json()).then((s) => { shopInfo = s; paint(); }).catch(() => {});

$('#f').onsubmit = async (e) => {
  e.preventDefault();
  $('#err').textContent = '';
  const body = {
    name: $('#name').value, phone: $('#phone').value, address: $('#address').value,
    slot: `${day.value}, ${$('#time').value}`, notes: $('#notes').value, branch, website: $('#website').value, clientId: formId, lang,
  };
  if ($('#go').disabled) return;
  if (!branch) { $('#err').textContent = T('Please choose a branch first.'); $('#branch').scrollIntoView({ block: 'center' }); return; }
  if (!body.name.trim() || body.phone.replace(/\D/g, '').length < 10 || !body.address.trim()) {
    $('#err').textContent = T('Please fill in your name, a 10-digit mobile number and your address.');
    return;
  }
  $('#go').disabled = true;
  try {
    let r;
    try {
      r = await fetch('/api/public/book', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    } catch {
      throw new Error(T('No internet right now. Check your connection and tap Book pickup again. You will not be booked twice.'));
    }
    const data = await r.json().catch(() => ({}));
    if (!r.ok && r.status >= 500) throw new Error(T('The shop server is busy. Please try again in a moment.'));
    if (!r.ok) throw new Error(r.status === 429 ? T('Too many bookings from this phone. Please call the shop.') : data.error || T('Could not book. Please try again.'));
    done = { jobNo: data.jobNo, slot: data.slot || body.slot, duplicate: data.duplicate };
    try { localStorage.setItem('wb-my-branch', branch); } catch { /* private mode */ }
    paint();
    if (data.waShop) { $('#wa').href = data.waShop; $('#wa').classList.remove('hidden'); }
    $('#formView').classList.add('hidden');
    $('#doneView').classList.remove('hidden');
    window.scrollTo(0, 0);
  } catch (err) {
    $('#err').textContent = err.message;
  } finally {
    $('#go').disabled = false;
  }
};
