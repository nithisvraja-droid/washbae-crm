const $ = (s) => document.querySelector(s);
const day = $('#day');
for (let i = 0; i < 6; i++) {
  const d = new Date(Date.now() + i * 86400000);
  const label = i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
  day.add(new Option(i < 2 ? `${label} (${d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })})` : label, d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })));
}
fetch('/api/public/shop').then((r) => r.json()).then((s) => {
  if (s.shopName) $('#brand').innerHTML = `${s.shopName.toLowerCase().replace(/[<>&]/g, '')} <b>pickup</b>`;
}).catch(() => {});

$('#f').onsubmit = async (e) => {
  e.preventDefault();
  $('#err').textContent = '';
  const body = {
    name: $('#name').value, phone: $('#phone').value, address: $('#address').value,
    slot: `${day.value}, ${$('#time').value}`, notes: $('#notes').value, website: $('#website').value,
  };
  if (!body.name.trim() || body.phone.replace(/\D/g, '').length < 10 || !body.address.trim()) {
    $('#err').textContent = 'Please fill in your name, a 10-digit mobile number and your address.';
    return;
  }
  $('#go').disabled = true;
  try {
    const r = await fetch('/api/public/book', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(r.status === 429 ? 'Too many bookings from this phone. Please call the shop.' : data.error || 'Could not book. Please try again.');
    $('#ref').textContent = `Booking ${data.jobNo} · ${body.slot}`;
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
