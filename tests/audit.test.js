import { test } from 'node:test';
import assert from 'node:assert/strict';
import { entryText, hashEntry, redact } from '../server/audit.js';

const e = (seq, extra = {}) => ({ seq, at: new Date('2026-12-18T06:00:00Z'), action: 'Bill created', kind: 'money', by: { id: 'u1', name: 'Owner', role: 'owner' }, ref: `WB-000${seq}`, summary: '₹200', ...extra });

test('the hash covers every field and does not depend on key order', () => {
  const a = e(1, { after: { b: 2, a: 1 } });
  const b = e(1, { after: { a: 1, b: 2 } });
  assert.equal(entryText(a), entryText(b));
  assert.equal(hashEntry('', a), hashEntry('', b));
  assert.notEqual(hashEntry('', a), hashEntry('', e(1, { after: { a: 1, b: 3 } })));
  assert.notEqual(hashEntry('', a), hashEntry('', { ...a, by: { ...a.by, name: 'Someone else' } }));
});

test('a chain breaks where an entry is changed, removed or reordered', () => {
  const chain = [];
  let prev = '';
  for (let i = 1; i <= 4; i++) { const x = e(i); x.prevHash = prev; x.hash = hashEntry(prev, x); chain.push(x); prev = x.hash; }
  const check = (list) => {
    let p = '';
    for (const [i, x] of list.entries()) {
      if (x.seq !== i + 1 || x.prevHash !== p || hashEntry(p, x) !== x.hash) return x.seq;
      p = x.hash;
    }
    return null;
  };
  assert.equal(check(chain), null);
  assert.equal(check(chain.map((x) => (x.seq === 2 ? { ...x, summary: '₹20' } : x))), 2);
  assert.equal(check(chain.filter((x) => x.seq !== 3)), 4);
  assert.equal(check([chain[0], chain[2], chain[1], chain[3]]), 3);
});

test('PINs, keys and login codes never reach the log', () => {
  const r = redact({ name: 'Ravi', pin: '1234', RAZORPAY_KEY_SECRET: 'x', nested: { code: '123456', ok: 1 }, clientId: 'abc12345' });
  assert.deepEqual(r, { name: 'Ravi', pin: '[hidden]', RAZORPAY_KEY_SECRET: '[hidden]', nested: { code: '[hidden]', ok: 1 }, clientId: 'abc12345' });
});
