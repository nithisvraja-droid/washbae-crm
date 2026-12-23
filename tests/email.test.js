import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setStoredKeys, TEMPLATES } from '../server/integrations.js';
import { updateEmail, codeEmail, sendEmail, normalizeEmail, readGoogleToken, emailOn, EMAIL_SUBJECTS } from '../server/email.js';
import { TA } from '../public/i18n.js';

const shop = { shopName: 'Washbae', address: 'Thindal', phone: '98429 27474' };
const link = 'https://washbae.onrender.com/b/tok';
const order = { orderNo: 'WB-0012', items: [{ name: 'Shirt – Wash & Iron', qty: 2, linePaise: 6000 }], totalPaise: 6000, paidPaise: 1000, balancePaise: 5000, dueDate: new Date('2026-12-26T06:00:00Z') };

test('the bill email lists the items, keeps names safe and turns the link into a button', () => {
  const m = updateEmail('order_received', ['<b>Asha</b>', 'WB-0012', '₹60', 'Sat, 26 Dec', link], 'WB-0012', { shop, order });
  assert.equal(m.subject, 'Your bill WB-0012');
  assert.ok(m.html.includes('&lt;b&gt;Asha&lt;/b&gt;') && !m.html.includes('<b>Asha'));
  assert.ok(m.html.includes(`href="${link}"`) && m.html.includes('× 2') && m.html.includes('₹50'));
  assert.ok(!/here: /.test(m.html), 'no dangling "here:"');
  assert.ok(m.text.endsWith(link));
});

test('every update has an email in both languages with no blanks left over', () => {
  for (const [kind, t] of Object.entries(TEMPLATES)) {
    if (kind === 'otp') continue;
    const n = (t.body.match(/\{\{/g) || []).length;
    for (const lang of ['en', 'ta']) {
      const params = Array.from({ length: n }, (_, i) => (/Track and pay|Bill: |Pay here|10 seconds/.test(t.body) && i === n - 1 ? link : `P${i + 1}`));
      const m = updateEmail(kind, params, 'WB-0012', { lang, shop });
      assert.ok(m.subject && !/[{}]|undefined/.test(m.subject + m.text), `${kind} ${lang}: ${m.subject} / ${m.text}`);
      params.filter((p) => p !== link).forEach((p) => assert.ok(m.text.includes(p), `${kind} ${lang} lost ${p}`));
    }
  }
  assert.deepEqual(EMAIL_SUBJECTS.filter((x) => !TA[x]), []);
  assert.match(codeEmail('123456', { shop }).subject, /^123456 is your Washbae/);
  assert.match(codeEmail('123456', { lang: 'ta', shop }).html, /உங்கள்/);
});

test('sending: off without keys, right request with them, clear error when refused', async () => {
  assert.equal(emailOn(), false);
  assert.equal((await sendEmail({ to: 'a@b.com', subject: 's', html: 'h', text: 't' })).skipped, true);
  setStoredKeys({ BREVO_API_KEY: 'xkeysib-1', EMAIL_FROM: 'shop@washbae.in' });
  let got;
  const ok = await sendEmail({ to: 'a@b.com', subject: 's', html: 'h', text: 't', attachments: [{ name: 'x.pdf', content: Buffer.from('%PDF') }] }, async (url, o) => { got = { url, key: o.headers['api-key'], ...JSON.parse(o.body) }; return { ok: true, json: async () => ({ messageId: 'm' }) }; });
  assert.equal(ok.ok, true);
  assert.equal(got.url, 'https://api.brevo.com/v3/smtp/email');
  assert.equal(got.sender.email, 'shop@washbae.in');
  assert.equal(Buffer.from(got.attachment[0].content, 'base64').toString(), '%PDF');
  const bad = await sendEmail({ to: 'a@b.com', subject: 's', html: 'h', text: 't' }, async () => ({ ok: false, status: 400, json: async () => ({ message: 'sender not valid' }) }));
  assert.deepEqual([bad.ok, bad.error, bad.retry], [false, 'sender not valid', false]);
  setStoredKeys({});
});

test('email addresses are cleaned and nonsense is refused', () => {
  assert.equal(normalizeEmail('  Asha.R@Gmail.COM '), 'asha.r@gmail.com');
  for (const x of ['', 'a', 'a@b', 'a b@c.com', 'a@b.com,c@d.com', 'a..b@c.com', '<a@b.com>']) assert.throws(() => normalizeEmail(x), x);
});

test('a Google token counts only if it is for this app, this login, still valid and verified', () => {
  const good = { iss: 'https://accounts.google.com', aud: 'me', nonce: 'n', exp: 2000, email: 'A@b.com', email_verified: true, name: 'A' };
  const tok = (c) => `x.${Buffer.from(JSON.stringify(c)).toString('base64url')}.y`;
  const read = (c) => readGoogleToken(tok(c), { clientId: 'me', nonce: 'n', now: 1000_000 });
  assert.deepEqual(read(good), { email: 'a@b.com', name: 'A' });
  for (const bad of [{ iss: 'evil' }, { aud: 'other' }, { nonce: 'old' }, { exp: 900 }, { email_verified: false }, { email: '' }]) assert.equal(read({ ...good, ...bad }), null, JSON.stringify(bad));
  assert.equal(readGoogleToken('junk', { clientId: 'me', nonce: 'n' }), null);
});
