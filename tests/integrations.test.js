import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  config, otpEnabled, waPayload, sendWhatsApp, sendOtp, createPaymentLink, verifyLinkCallback, verifyWebhook, TEMPLATES,
} from '../server/integrations.js';

const KEYS = ['WA_TOKEN', 'WA_PHONE_ID', 'WA_LANG', 'MSG91_AUTH_KEY', 'MSG91_OTP_TEMPLATE_ID', 'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET'];
const clear = () => KEYS.forEach((k) => delete process.env[k]);
const fake = (status, body, calls = []) => {
  const f = async (url, opts) => { calls.push({ url, opts }); return { ok: status < 400, status, json: async () => body }; };
  f.calls = calls;
  return f;
};

test('everything is off until keys are set', async () => {
  clear();
  assert.deepEqual(config(), { whatsapp: false, sms: false, payments: false, paymentsMode: '', webhook: false, templatesManaged: false, email: false, google: false });
  assert.equal(otpEnabled(), false);
});

test('the test copy refuses live Razorpay keys but takes test keys', () => {
  clear();
  const was = process.env.APP_ENV;
  try {
    process.env.APP_ENV = 'staging';
    process.env.RAZORPAY_KEY_ID = 'rzp_live_abc'; process.env.RAZORPAY_KEY_SECRET = 's';
    assert.equal(config().payments, false);
    process.env.RAZORPAY_KEY_ID = 'rzp_test_abc';
    assert.equal(config().payments, true);
    assert.equal(config().paymentsMode, 'test');
    process.env.APP_ENV = 'production-like';
    process.env.RAZORPAY_KEY_ID = 'rzp_live_abc';
    assert.equal(config().payments, true);
  } finally { if (was === undefined) delete process.env.APP_ENV; else process.env.APP_ENV = was; clear(); }
});

test('nothing is sent while WhatsApp is off', async () => {
  clear();
  const r = await sendWhatsApp('9000000002', 'order_ready', ['A', 'WB-1', '₹0', 'x'], fake(200, {}));
  assert.equal(r.skipped, true);
});

test('template payload has the 91 prefix, template name and params in order', () => {
  clear();
  const p = waPayload('9000000002', 'order_ready', ['Asha', 'WB-0007', '₹120', 'https://x/b/t']);
  assert.equal(p.to, '919000000002');
  assert.equal(p.template.name, TEMPLATES.order_ready.name);
  assert.equal(p.template.language.code, 'en');
  assert.deepEqual(p.template.components[0].parameters.map((x) => x.text), ['Asha', 'WB-0007', '₹120', 'https://x/b/t']);
});

test('template params never contain new lines and are never empty', () => {
  const p = waPayload('9000000002', 'pickup_confirmed', ['Ravi\nKumar', 'J-0001', '']);
  assert.deepEqual(p.template.components[0].parameters.map((x) => x.text), ['Ravi Kumar', 'J-0001', '-']);
});

test('login code template also fills the copy-code button', () => {
  const p = waPayload('9000000002', 'otp', ['123456']);
  assert.equal(p.template.components[1].type, 'button');
  assert.equal(p.template.components[1].parameters[0].text, '123456');
});

test('WhatsApp send calls Meta with the token and reports errors', async () => {
  clear();
  Object.assign(process.env, { WA_TOKEN: 'tok', WA_PHONE_ID: '555' });
  const ok = fake(200, { messages: [{ id: 'wamid.1' }] });
  const r = await sendWhatsApp('9000000002', 'order_ready', ['A', 'B', 'C', 'D'], ok);
  assert.equal(r.ok, true);
  assert.match(ok.calls[0].url, /graph\.facebook\.com\/v\d+\.0\/555\/messages$/);
  assert.equal(ok.calls[0].opts.headers.Authorization, 'Bearer tok');
  const bad = await sendWhatsApp('9000000002', 'order_ready', ['A', 'B', 'C', 'D'], fake(400, { error: { message: 'Template not approved' } }));
  assert.deepEqual([bad.ok, bad.error], [false, 'Template not approved']);
  clear();
});

test('login code falls back to SMS when WhatsApp fails', async () => {
  clear();
  Object.assign(process.env, { WA_TOKEN: 't', WA_PHONE_ID: '1', MSG91_AUTH_KEY: 'k', MSG91_OTP_TEMPLATE_ID: 'tpl' });
  const calls = [];
  const f = async (url, opts) => {
    calls.push(url);
    return url.includes('facebook') ? { ok: false, status: 400, json: async () => ({ error: { message: 'no' } }) } : { ok: true, status: 200, json: async () => ({ type: 'success' }) };
  };
  const r = await sendOtp('9000000002', '123456', f);
  assert.equal(r.ok, true);
  assert.equal(r.via, 'SMS');
  assert.match(calls[1], /msg91\.com.*mobile=919000000002.*otp=123456|msg91\.com.*otp=123456/);
  clear();
});

test('payment link asks for the balance in paise and comes back to the bill', async () => {
  clear();
  Object.assign(process.env, { RAZORPAY_KEY_ID: 'rzp_test_x', RAZORPAY_KEY_SECRET: 's' });
  const f = fake(200, { id: 'plink_1', short_url: 'https://rzp.io/i/abc' });
  const link = await createPaymentLink({ order: { _id: 'o1', orderNo: 'WB-0007', customerName: 'Asha', customerPhone: '9000000002' }, amountPaise: 12000, callbackUrl: 'https://w/b/t/paid', shopName: 'Washbae' }, f);
  assert.equal(link.short_url, 'https://rzp.io/i/abc');
  const body = JSON.parse(f.calls[0].opts.body);
  assert.equal(body.amount, 12000);
  assert.equal(body.callback_url, 'https://w/b/t/paid');
  assert.equal(body.notes.orderId, 'o1');
  assert.equal(body.customer.contact, '+919000000002');
  assert.ok(body.reference_id.startsWith('WB-0007-') && body.reference_id.length <= 40);
  assert.equal(f.calls[0].opts.headers.Authorization, `Basic ${Buffer.from('rzp_test_x:s').toString('base64')}`);
  clear();
});

test('payment return is accepted only with a correct signature', () => {
  const secret = 'shh';
  const q = { razorpay_payment_id: 'pay_1', razorpay_payment_link_id: 'plink_1', razorpay_payment_link_reference_id: 'WB-0007-x', razorpay_payment_link_status: 'paid' };
  q.razorpay_signature = createHmac('sha256', secret).update('plink_1|WB-0007-x|paid|pay_1').digest('hex');
  assert.equal(verifyLinkCallback(q, secret), true);
  assert.equal(verifyLinkCallback({ ...q, razorpay_payment_id: 'pay_2' }, secret), false);
  assert.equal(verifyLinkCallback({ ...q, razorpay_signature: 'x' }, secret), false);
  assert.equal(verifyLinkCallback(q, ''), false);
});

test('webhook is accepted only with a correct signature', () => {
  const body = '{"event":"payment_link.paid"}';
  const sig = createHmac('sha256', 'wh').update(body).digest('hex');
  assert.equal(verifyWebhook(body, sig, 'wh'), true);
  assert.equal(verifyWebhook(body + ' ', sig, 'wh'), false);
  assert.equal(verifyWebhook(body, sig, ''), false);
});

import { setStoredKeys, keySource, templateDefinition, createTemplates, templateList } from '../server/integrations.js';

test('keys saved in the app switch features on; Render keys win', () => {
  clear();
  setStoredKeys({ RAZORPAY_KEY_ID: 'rzp_test_app', RAZORPAY_KEY_SECRET: 'appsecret1' });
  assert.equal(config().payments, true);
  assert.equal(keySource('RAZORPAY_KEY_ID'), 'app');
  process.env.RAZORPAY_KEY_ID = 'rzp_test_render';
  assert.equal(keySource('RAZORPAY_KEY_ID'), 'render');
  setStoredKeys({});
  clear();
  assert.equal(config().payments, false);
});

test('every template has exactly one example per placeholder', () => {
  for (const kind of Object.keys(TEMPLATES)) {
    const d = templateDefinition(kind);
    if (kind === 'otp') { assert.equal(d.category, 'AUTHENTICATION'); continue; }
    const n = (d.components[0].text.match(/\{\{\d+\}\}/g) || []).length;
    assert.equal(d.category, 'UTILITY');
    assert.equal(d.components[0].example.body_text[0].length, n, kind);
    assert.match(d.name, /^[a-z0-9_]+$/);
  }
});

test('creating templates skips ones that already exist', async () => {
  clear();
  setStoredKeys({ WA_TOKEN: 'x'.repeat(50), WA_PHONE_ID: '111', WA_BUSINESS_ID: '222' });
  const posted = [];
  const f = async (url, opts) => {
    if (opts.method === 'POST') { const b = JSON.parse(opts.body); posted.push(`${b.name}|${b.language}`); return { ok: true, status: 200, json: async () => ({ status: 'PENDING' }) }; }
    return { ok: true, status: 200, json: async () => ({ data: [{ name: 'wb_order_ready', language: 'en', status: 'APPROVED' }] }) };
  };
  const out = await createTemplates(f);
  assert.equal(out.length, templateList().length);
  assert.ok(!posted.includes('wb_order_ready|en'));
  assert.ok(posted.includes('wb_order_ready|ta'), 'the Tamil version is still created');
  assert.equal(posted.length, templateList().length - 1);
  setStoredKeys({});
});

test('templates follow Meta rules in both languages: same variables, none at the start or end', () => {
  for (const { kind, lang } of templateList()) {
    if (kind === 'otp') continue;
    const t = TEMPLATES[kind];
    const body = lang === 'ta' ? t.ta : t.body;
    const vars = body.match(/\{\{\d+\}\}/g) || [];
    assert.deepEqual(vars, (t.body.match(/\{\{\d+\}\}/g) || []), `${kind} ${lang}: variables differ or are out of order`);
    assert.deepEqual(vars, vars.map((_, i) => `{{${i + 1}}}`), `${kind} ${lang}: variables must run 1, 2, 3`);
    assert.ok(!/^\{\{/.test(body) && !/\}\}$/.test(body), `${kind} ${lang}: starts or ends with a variable`);
    const def = templateDefinition(kind, lang);
    assert.equal(def.language, lang);
    assert.equal(def.components[0].text, body);
  }
});

test('a customer who reads Tamil gets Tamil, or English while Meta has not approved the Tamil text', async () => {
  clear();
  setStoredKeys({ WA_TOKEN: 'x'.repeat(50), WA_PHONE_ID: '111' });
  const sent = [];
  const approved = async (url, o) => { sent.push(JSON.parse(o.body).template.language.code); return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'm1' }] }) }; };
  assert.equal((await sendWhatsApp('9842927474', 'order_ready', ['A', 'B', 'C', 'D'], approved, 'ta')).ok, true);
  assert.deepEqual(sent, ['ta']);
  sent.length = 0;
  const pending = async (url, o) => {
    const code = JSON.parse(o.body).template.language.code;
    sent.push(code);
    return code === 'ta' ? { ok: false, status: 404, json: async () => ({ error: { code: 132001, message: 'Template name does not exist in the translation' } }) }
      : { ok: true, status: 200, json: async () => ({ messages: [{ id: 'm2' }] }) };
  };
  const r = await sendWhatsApp('9842927474', 'order_ready', ['A', 'B', 'C', 'D'], pending, 'ta');
  assert.deepEqual(sent, ['ta', 'en']);
  assert.equal(r.ok, true);
  assert.equal(r.fellBack, true);
  setStoredKeys({});
});
