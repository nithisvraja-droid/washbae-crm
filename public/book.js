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
for (let i = 0; i < 6; i++) {
  const d = new Date(Date.now() + i * 86400000);
  const label = i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
  day.add(new Option(i < 2 ? `${label} (${d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })})` : label, d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })));
}
fetch('/api/public/shop').then((r) => r.json()).then((s) => {
  $('#brand').innerHTML = brandHtml(s, 'Pickup');
  if (s.hours) $('.kicker').insertAdjacentText('beforeend', ` · Open ${String(s.hours)}`);
}).catch(() => {});

$('#f').onsubmit = async (e) => {
  e.preventDefault();
  $('#err').textContent = '';
  const body = {
    name: $('#name').value, phone: $('#phone').value, address: $('#address').value,
    slot: `${day.value}, ${$('#time').value}`, notes: $('#notes').value, website: $('#website').value, clientId: formId,
  };
  if ($('#go').disabled) return;
  if (!body.name.trim() || body.phone.replace(/\D/g, '').length < 10 || !body.address.trim()) {
    $('#err').textContent = 'Please fill in your name, a 10-digit mobile number and your address.';
    return;
  }
  $('#go').disabled = true;
  try {
    let r;
    try {
      r = await fetch('/api/public/book', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    } catch {
      throw new Error('No internet right now. Check your connection and tap Book pickup again. You will not be booked twice.');
    }
    const data = await r.json().catch(() => ({}));
    if (!r.ok && r.status >= 500) throw new Error('The shop server is busy. Please try again in a moment.');
    if (!r.ok) throw new Error(r.status === 429 ? 'Too many bookings from this phone. Please call the shop.' : data.error || 'Could not book. Please try again.');
    $('#ref').textContent = data.duplicate ? `You already booked this pickup: ${data.jobNo} · ${data.slot || body.slot}` : `Booking ${data.jobNo} · ${body.slot}`;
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
