import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TA, tr, itemName, dateText, SLOTS } from '../public/i18n.js';
import { billMessage, readyMessage } from '../server/bill.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('every sentence a customer page asks for has a Tamil version', () => {
  const asked = new Set();
  const src = [read('public/book.js'), read('public/my.js'), read('server/index.js')].join('\n');
  for (const m of src.matchAll(/\b(?:T|plural)\(([^\n]*)/g)) for (const q of m[1].matchAll(/'((?:[^'\\]|\\.)*)'/g)) asked.add(q[1].replace(/\\'/g, "'"));
  for (const m of read('public/book.html').matchAll(/data-tp? [^>]*?placeholder="([^"]+)"|data-t>([^<]+)</g)) asked.add((m[1] || m[2]).replace(/&amp;/g, '&').trim());
  // Only real sentences: codes, ids and styles inside the same line are not texts.
  const texts = [...asked].filter((x) => /^[A-Z+{e]/.test(x) && / /.test(x) && !/[<>=$]|^e\w* \w*:/.test(x));
  assert.ok(texts.length > 60, `found only ${texts.length}`);
  const missing = texts.filter((x) => TA[x] === undefined);
  assert.deepEqual(missing, []);
});

test('Tamil versions keep the same blanks as the English', () => {
  for (const [en, ta] of Object.entries(TA)) {
    const blanks = (x) => (x.match(/\{\w+\}/g) || []).sort();
    assert.deepEqual(blanks(ta), blanks(en), en);
  }
});

test('dates, slots and garments read naturally in Tamil and are untouched in English', () => {
  assert.equal(dateText('ta', 'Sat, 19 Dec, 9 am – 12 pm'), 'சனி, 19 டிச, காலை 9 – 12');
  assert.equal(dateText('ta', 'Fri, 1 May, 12 – 3 pm'), 'வெள்ளி, 1 மே, மதியம் 12 – 3');
  assert.equal(dateText('en', 'Sat, 19 Dec, 3 – 6 pm'), 'Sat, 19 Dec, 3 – 6 pm');
  assert.equal(Object.keys(SLOTS).length, 4);
  assert.equal(itemName('ta', 'Silk saree – Dry Clean'), 'பட்டுப் புடவை – டிரை கிளீன்');
  assert.equal(itemName('ta', 'Sofa cover – Wash & Iron'), 'Sofa cover – சலவை & இஸ்திரி');
  assert.equal(tr('ta', 'Not in the list'), 'Not in the list');
  assert.equal(tr('en', 'Hi {name}', { name: 'Asha' }), 'Hi Asha');
});

test('one-tap WhatsApp texts follow the customer language', () => {
  const o = { customerName: 'Asha', orderNo: 'WB-0012', items: [{ qty: 3 }], totalPaise: 24000, balancePaise: 12000, dueDate: new Date('2026-12-26T06:00:00Z') };
  assert.match(billMessage(o, 'L'), /^Hi Asha/);
  assert.match(billMessage({ ...o, lang: 'ta' }, 'L'), /^வணக்கம் Asha[\s\S]*சனி, 26 டிச/);
  assert.match(readyMessage({ ...o, lang: 'ta' }, 'L'), /மீதி: ₹120/);
});
