import { dateText } from '../public/i18n.js';
// Pure bill logic: no database, so it is unit-tested in tests/bill.test.js.

const IST_OFFSET_MS = 330 * 60 * 1000; // India is UTC+5:30

export class InputError extends Error {}

/** Accepts 98429 27474, +91 9842927474, 09842927474 -> "9842927474". */
export function normalizePhone(raw) {
  let d = String(raw ?? '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  if (!/^[6-9]\d{9}$/.test(d)) throw new InputError('Enter a valid 10-digit mobile number');
  return d;
}

/** Prices the requested lines from the server's price list; client prices are never trusted. */
export function priceItems(requested, priceList) {
  if (!Array.isArray(requested) || requested.length === 0) throw new InputError('Add at least one item');
  const byCode = new Map(priceList.map((p) => [p.code, p]));
  const merged = new Map();
  for (const r of requested) {
    const p = byCode.get(r?.code);
    if (!p) throw new InputError('Unknown item in bill');
    const qty = Number(r.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 500) throw new InputError(`Quantity for ${p.name} must be 1 to 500`);
    merged.set(p.code, (merged.get(p.code) || 0) + qty);
  }
  let totalPaise = 0;
  let days = 0;
  const items = [...merged].map(([code, qty]) => {
    const p = byCode.get(code);
    const linePaise = p.pricePaise * qty;
    totalPaise += linePaise;
    days = Math.max(days, p.days);
    return { code, name: `${p.name} – ${p.group}`, unitPaise: p.pricePaise, qty, linePaise };
  });
  return { items, totalPaise, days };
}

/**
 * Discount and GST on a bill. All amounts in paise.
 * Inclusive: listed prices already include GST, so GST is carved out of the total.
 * Exclusive: GST is added on top of the discounted amount.
 */
export function computeTotals(grossPaise, discountPaise = 0, gstRate = 0, inclusive = true) {
  if (!Number.isInteger(discountPaise) || discountPaise < 0) throw new InputError('Discount must be zero or more');
  if (discountPaise > grossPaise) throw new InputError('Discount is more than the bill');
  if (![0, 5, 12, 18].includes(gstRate)) throw new InputError('GST rate must be 0, 5, 12 or 18');
  const net = grossPaise - discountPaise;
  let taxablePaise, gstPaise;
  if (gstRate === 0) {
    taxablePaise = net;
    gstPaise = 0;
  } else if (inclusive) {
    taxablePaise = Math.round((net * 100) / (100 + gstRate));
    gstPaise = net - taxablePaise;
  } else {
    taxablePaise = net;
    gstPaise = Math.round((net * gstRate) / 100);
  }
  const cgstPaise = Math.floor(gstPaise / 2);
  return {
    grossPaise, discountPaise, taxablePaise, gstRate, gstPaise,
    cgstPaise, sgstPaise: gstPaise - cgstPaise, totalPaise: taxablePaise + gstPaise,
  };
}

/** One CSV cell, safe for Excel and Tally imports (quotes, commas, formula injection). */
export function csvCell(v) {
  let s = String(v ?? '');
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const csvRow = (cells) => cells.map(csvCell).join(',');
export const paiseToAmount = (p) => (p / 100).toFixed(2);

/** "2026-12-17" -> that day in India time, as UTC Dates. */
export function istDateRange(ymd) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(ymd))) throw new InputError('Pick a valid date');
  const [y, m, d] = ymd.split('-').map(Number);
  const start = Date.UTC(y, m - 1, d) - IST_OFFSET_MS;
  return { start: new Date(start), end: new Date(start + 86400000) };
}

export function istYmd(date = new Date()) {
  return new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Due date = today + days (India time); a Sunday moves to Monday. Returns midnight IST as a Date. */
export function dueDate(from, days) {
  const ist = new Date(from.getTime() + IST_OFFSET_MS);
  ist.setUTCDate(ist.getUTCDate() + days);
  if (ist.getUTCDay() === 0) ist.setUTCDate(ist.getUTCDate() + 1);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - IST_OFFSET_MS);
}

/** Start and end of "today" in India time, as UTC Dates for querying. */
export function istDayRange(now = new Date()) {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const start = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - IST_OFFSET_MS;
  return { start: new Date(start), end: new Date(start + 24 * 3600 * 1000) };
}

export function rupees(paise) {
  return '₹' + (paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });
}

export function formatDate(d, lang = 'en') {
  return dateText(lang, new Date(d).toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short',
  }));
}

// Ready-to-send WhatsApp texts for the one-tap buttons, in the customer's language.
export function billMessage(order, link, lang = order.lang) {
  const pieces = order.items.reduce((n, i) => n + i.qty, 0);
  if (lang === 'ta') {
    return [`வணக்கம் ${order.customerName}, Washbae-க்கு நன்றி!`, `ஆர்டர் ${order.orderNo}: ${pieces} துணிகள்`, `மொத்தம்: ${rupees(order.totalPaise)}`,
      `தயாராகும் நாள்: ${formatDate(order.dueDate, 'ta')}`, `பில்: ${link}`].join('\n');
  }
  return [
    `Hi ${order.customerName}, thanks for choosing Washbae!`,
    `Order ${order.orderNo}: ${pieces} item${pieces === 1 ? '' : 's'}`,
    `Total: ${rupees(order.totalPaise)}`,
    `Ready by: ${formatDate(order.dueDate)}`,
    `Bill: ${link}`,
  ].join('\n');
}

export function readyMessage(order, link, lang = order.lang) {
  const ta = lang === 'ta';
  const lines = [ta ? `வணக்கம் ${order.customerName}, உங்கள் Washbae ஆர்டர் ${order.orderNo} தயார்!` : `Hi ${order.customerName}, your Washbae order ${order.orderNo} is ready for pickup!`];
  if (order.balancePaise > 0) lines.push(`${ta ? 'செலுத்த வேண்டிய மீதி' : 'Balance to pay'}: ${rupees(order.balancePaise)}`);
  lines.push(`${ta ? 'பில்' : 'Bill'}: ${link}`);
  return lines.join('\n');
}

export function receiptMessage(order, payment, link, lang = order.lang) {
  if (lang === 'ta') {
    return [`வணக்கம் ${order.customerName}, Washbae ஆர்டர் ${order.orderNo}-க்கு ${rupees(payment.amountPaise)} (${payment.mode.toUpperCase()}) பெற்றுக்கொண்டோம்.`,
      `ரசீது எண்: ${payment.receiptNo}`, order.balancePaise > 0 ? `மீதி: ${rupees(order.balancePaise)}` : 'முழுத் தொகையும் செலுத்தப்பட்டது. நன்றி!', `பில்: ${link}`].join('\n');
  }
  return [
    `Hi ${order.customerName}, we received ${rupees(payment.amountPaise)} (${payment.mode.toUpperCase()}) for Washbae order ${order.orderNo}.`,
    `Receipt: ${payment.receiptNo}`,
    order.balancePaise > 0 ? `Balance: ${rupees(order.balancePaise)}` : 'Fully paid. Thank you!',
    `Bill: ${link}`,
  ].join('\n');
}

export function feedbackMessage(order, link, lang = order.lang) {
  return lang === 'ta' ? `வணக்கம் ${order.customerName}, உங்கள் ஆர்டர் ${order.orderNo} டெலிவரி ஆகிவிட்டது. நன்றி! எங்கள் சேவைக்கு மதிப்பெண் கொடுங்கள், 10 நொடி போதும்: ${link}`
    : `Hi ${order.customerName}, your order ${order.orderNo} has been delivered. Thank you! Could you rate us? It takes 10 seconds: ${link}`;
}

export function reminderMessage(name, duePaise, orderNos, payUrl, lang = 'en') {
  if (lang === 'ta') {
    return [`வணக்கம் ${name}, Washbae-லிருந்து ஒரு நினைவூட்டல்: ${rupees(duePaise)} இன்னும் செலுத்த வேண்டியுள்ளது. ஆர்டர்: ${orderNos.join(', ')}.`,
      payUrl ? `இங்கே செலுத்தலாம்: ${payUrl}` : 'கடையில் ரொக்கமாகவோ UPI மூலமாகவோ செலுத்தலாம்.', 'நன்றி!'].join('\n');
  }
  return [
    `Hi ${name}, a gentle reminder from Washbae: ${rupees(duePaise)} is pending for order${orderNos.length > 1 ? 's' : ''} ${orderNos.join(', ')}.`,
    payUrl ? `Pay here: ${payUrl}` : 'You can pay at the shop by cash or UPI.',
    'Thank you!',
  ].join('\n');
}

export function onTheWayMessage(j, lang = 'en') {
  if (lang === 'ta') {
    return j.type === 'pickup' ? `வணக்கம் ${j.customerName}, Washbae-லிருந்து பேசுகிறேன். உங்கள் துணிகளை வாங்க வந்துகொண்டிருக்கிறேன்.`
      : `வணக்கம் ${j.customerName}, Washbae-லிருந்து பேசுகிறேன். உங்கள் துணிகள்${j.orderNo ? ` (ஆர்டர் ${j.orderNo})` : ''} டெலிவரிக்குப் புறப்பட்டன. விரைவில் வந்து சேரும்.`;
  }
  return j.type === 'pickup' ? `Hi ${j.customerName}, this is Washbae. I'm on the way to pick up your clothes.`
    : `Hi ${j.customerName}, this is Washbae. Your clothes${j.orderNo ? ` (order ${j.orderNo})` : ''} are out for delivery and will reach you soon.`;
}

/** "120", "120.50" -> paise. Rejects zero, negatives, and more than 2 decimals. */
export function parseRupees(input) {
  const s = String(input ?? '').trim();
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(s)) throw new InputError('Enter a valid amount');
  const paise = Math.round(Number(s) * 100);
  if (paise < 1) throw new InputError('Amount must be more than zero');
  return paise;
}

/** For boxes where nothing is a real answer: an empty drawer, no opening balance, no advance. */
export const isZero = (input) => /^0+(\.0{0,2})?$/.test(String(input ?? '').trim());
export const rupeesOrZero = (input) => (isZero(input) ? 0 : parseRupees(input));

/** UPI deep link that opens GPay/PhonePe/Paytm with the amount filled in. */
export function upiLink(upiId, payeeName, amountPaise, note) {
  const q = new URLSearchParams({ pa: upiId, pn: payeeName, am: (amountPaise / 100).toFixed(2), cu: 'INR', tn: note });
  return `upi://pay?${q.toString()}`;
}

export function whatsappLink(phone10, text) {
  return `https://wa.me/91${phone10}?text=${encodeURIComponent(text)}`;
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/** Rack labels: "A1-A10, B1-B5, Hanger" -> A1 … A10, B1 … B5, HANGER */
export function expandRacks(input) {
  const out = [];
  for (const part of String(input).split(',').map((x) => x.trim().toUpperCase()).filter(Boolean)) {
    const m = part.match(/^([A-Z]*)(\d+)\s*-\s*([A-Z]*)(\d+)$/);
    if (m && (!m[3] || m[3] === m[1])) {
      const [a, b] = [Number(m[2]), Number(m[4])];
      if (b < a || b - a > 200) throw new InputError(`Check the rack range ${part}`);
      for (let i = a; i <= b; i += 1) out.push(`${m[1]}${i}`);
    } else {
      if (m) throw new InputError(`A range needs the same letters on both ends (check "${part}")`);
      if (!/^[A-Z0-9-]{1,10}$/.test(part)) throw new InputError(`Rack names are letters and numbers, up to 10 (check "${part}")`);
      out.push(part);
    }
  }
  if (out.length > 300) throw new InputError('Up to 300 racks');
  return [...new Set(out)];
}
