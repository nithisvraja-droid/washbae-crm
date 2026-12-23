import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizePhone, priceItems, dueDate, istDayRange, rupees, billMessage, whatsappLink, escapeHtml, InputError, rupeesOrZero,
} from '../server/bill.js';
import { PRICES } from '../server/prices.js';

test('normalizePhone accepts common Indian formats', () => {
  assert.equal(normalizePhone('98429 27474'), '9842927474');
  assert.equal(normalizePhone('+91 98429-27474'), '9842927474');
  assert.equal(normalizePhone('09842927474'), '9842927474');
});

test('normalizePhone rejects bad numbers', () => {
  for (const bad of ['12345', '1842927474', '', null, '98429274745']) {
    assert.throws(() => normalizePhone(bad), InputError);
  }
});

test('priceItems uses server prices, merges duplicates, and sums correctly', () => {
  const r = priceItems(
    [{ code: 'shirt-wi', qty: 3 }, { code: 'saree-dc', qty: 1 }, { code: 'shirt-wi', qty: 1 }],
    PRICES
  );
  assert.equal(r.items.length, 2);
  assert.equal(r.items[0].qty, 4);
  assert.equal(r.items[0].linePaise, 12000); // 4 x Rs 30
  assert.equal(r.totalPaise, 12000 + 25000);
  assert.equal(r.days, 4); // dry clean is the slowest
});

test('priceItems rejects empty, unknown, and bad quantities', () => {
  assert.throws(() => priceItems([], PRICES), InputError);
  assert.throws(() => priceItems([{ code: 'nope', qty: 1 }], PRICES), InputError);
  assert.throws(() => priceItems([{ code: 'shirt-wi', qty: 0 }], PRICES), InputError);
  assert.throws(() => priceItems([{ code: 'shirt-wi', qty: 1.5 }], PRICES), InputError);
  assert.throws(() => priceItems([{ code: 'shirt-wi', qty: 501 }], PRICES), InputError);
});

test('dueDate works in India time and skips Sunday', () => {
  // Wed 16 Dec 2026, 11:30 PM IST (18:00 UTC) + 2 days = Fri 18 Dec
  const d = dueDate(new Date('2026-12-16T18:00:00Z'), 2);
  assert.equal(d.toISOString(), '2026-12-17T18:30:00.000Z'); // midnight IST, 18 Dec
  // Fri 18 Dec + 2 days = Sun 20 Dec -> Mon 21 Dec
  const s = dueDate(new Date('2026-12-18T06:00:00Z'), 2);
  assert.equal(s.toISOString(), '2026-12-20T18:30:00.000Z'); // midnight IST, 21 Dec
});

test('istDayRange covers one India-time day', () => {
  const { start, end } = istDayRange(new Date('2026-12-16T20:00:00Z')); // 17 Dec 1:30 AM IST
  assert.equal(start.toISOString(), '2026-12-16T18:30:00.000Z');
  assert.equal(end.getTime() - start.getTime(), 86400000);
});

test('rupees uses Indian grouping', () => {
  assert.equal(rupees(150000000), '₹15,00,000');
  assert.equal(rupees(3050), '₹30.5');
});

test('WhatsApp message and link', () => {
  const order = {
    orderNo: 'WB-0001', customerName: 'Ravi', totalPaise: 12000,
    dueDate: new Date('2026-12-17T18:30:00Z'), items: [{ qty: 3 }, { qty: 1 }],
  };
  const msg = billMessage(order, 'https://x/b/abc');
  assert.match(msg, /WB-0001: 4 items/);
  assert.match(msg, /Total: ₹120/);
  assert.match(msg, /Ready by: Fri, 18 Dec/);
  const link = whatsappLink('9842927474', msg);
  assert.ok(link.startsWith('https://wa.me/919842927474?text='));
  assert.equal(decodeURIComponent(link.split('text=')[1]), msg);
});

test('escapeHtml blocks injected markup in names', () => {
  assert.equal(escapeHtml('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
});

import { parseRupees, upiLink, readyMessage } from '../server/bill.js';

test('parseRupees converts and validates amounts', () => {
  assert.equal(parseRupees('120'), 12000);
  assert.equal(parseRupees('120.5'), 12050);
  assert.equal(parseRupees(' 99.99 '), 9999);
  for (const bad of ['0', '-5', 'abc', '1.234', '', '1e3']) assert.throws(() => parseRupees(bad), InputError);
});

test('upiLink fills amount and payee', () => {
  const u = upiLink('washbae@okaxis', 'Washbae', 12050, 'WB-0007');
  assert.ok(u.startsWith('upi://pay?'));
  const q = new URLSearchParams(u.split('?')[1]);
  assert.equal(q.get('pa'), 'washbae@okaxis');
  assert.equal(q.get('am'), '120.50');
  assert.equal(q.get('cu'), 'INR');
});

test('readyMessage mentions balance only when something is due', () => {
  const base = { customerName: 'Ravi', orderNo: 'WB-0002' };
  assert.match(readyMessage({ ...base, balancePaise: 5000 }, 'L'), /Balance to pay: ₹50/);
  assert.doesNotMatch(readyMessage({ ...base, balancePaise: 0 }, 'L'), /Balance/);
});

import { computeTotals, csvCell, istDateRange, istYmd } from '../server/bill.js';

test('computeTotals: no GST, with discount', () => {
  const t = computeTotals(41000, 1000, 0, true);
  assert.equal(t.totalPaise, 40000);
  assert.equal(t.gstPaise, 0);
});

test('computeTotals: 18% GST included in prices', () => {
  const t = computeTotals(11800, 0, 18, true);
  assert.equal(t.taxablePaise, 10000);
  assert.equal(t.gstPaise, 1800);
  assert.equal(t.cgstPaise + t.sgstPaise, 1800);
  assert.equal(t.totalPaise, 11800);
});

test('computeTotals: 18% GST added on top, odd paise split', () => {
  const t = computeTotals(10001, 0, 18, false);
  assert.equal(t.gstPaise, 1800);
  assert.equal(t.totalPaise, 11801);
  const u = computeTotals(1001, 0, 5, false); // gst 50.05 -> 50
  assert.equal(u.cgstPaise + u.sgstPaise, u.gstPaise);
});

test('computeTotals rejects bad input', () => {
  assert.throws(() => computeTotals(1000, 2000, 0, true), InputError);
  assert.throws(() => computeTotals(1000, 0, 7, true), InputError);
});

test('csvCell quotes commas and blocks formulas', () => {
  assert.equal(csvCell('Ravi, Kumar'), '"Ravi, Kumar"');
  assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  assert.equal(csvCell(12), '12');
});

test('istDateRange and istYmd agree', () => {
  const { start } = istDateRange('2026-12-17');
  assert.equal(start.toISOString(), '2026-12-16T18:30:00.000Z');
  assert.equal(istYmd(new Date('2026-12-16T19:00:00Z')), '2026-12-17');
  assert.throws(() => istDateRange('17-12-2026'), InputError);
});

test('expandRacks turns ranges into rack labels', async () => {
  const { expandRacks } = await import('../server/bill.js');
  assert.deepEqual(expandRacks('A1-A3, b1-b2, Hanger, A2'), ['A1', 'A2', 'A3', 'B1', 'B2', 'HANGER']);
  assert.deepEqual(expandRacks('1-3'), ['1', '2', '3']);
  assert.deepEqual(expandRacks(''), []);
  assert.throws(() => expandRacks('A5-A1'), InputError);
  assert.throws(() => expandRacks('A1-B3'), InputError);
});

test('zero is a real answer for a drawer count or opening balance, but not for a payment', () => {
  for (const z of ['0', '0.00', '00', ' 0 ', 0]) assert.equal(rupeesOrZero(z), 0);
  assert.equal(rupeesOrZero('12.50'), 1250);
  for (const bad of ['', null, '-1', 'abc']) assert.throws(() => rupeesOrZero(bad), InputError);
  assert.throws(() => parseRupees('0'), InputError);
});
