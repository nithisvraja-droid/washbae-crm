// Outside services. Each one stays off until its keys are set in Render's environment,
// so the app keeps working (with one-tap WhatsApp links and UPI) when they are missing.
//
//   WhatsApp Cloud API (Meta):  WA_TOKEN, WA_PHONE_ID, optional WA_LANG (default en), WA_API_VERSION
//   SMS OTP (MSG91):            MSG91_AUTH_KEY, MSG91_OTP_TEMPLATE_ID
//   Online payments (Razorpay): RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET
import { createHmac, timingSafeEqual } from 'node:crypto';

// Keys come from Render's environment first, then from what the owner saved in the app (More → Connect WhatsApp & payments).
let stored = {};
export const setStoredKeys = (k) => { stored = k || {}; };
export const env = (k) => String(process.env[k] || stored[k] || '').trim();
export const keySource = (k) => (String(process.env[k] || '').trim() ? 'render' : String(stored[k] || '').trim() ? 'app' : null);
// Automated tests (APP_ENV=test only) point both services at a local fake so a full run sends nothing real.
const TEST = process.env.APP_ENV === 'test';
const WA_BASE = TEST && process.env.FAKE_API_BASE ? `${process.env.FAKE_API_BASE}/graph` : 'https://graph.facebook.com';
const RZP_BASE = TEST && process.env.FAKE_API_BASE ? `${process.env.FAKE_API_BASE}/razorpay/v1` : 'https://api.razorpay.com/v1';
export const KEY_NAMES = ['WA_TOKEN', 'WA_PHONE_ID', 'WA_BUSINESS_ID', 'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET', 'MSG91_AUTH_KEY', 'MSG91_OTP_TEMPLATE_ID',
  'BREVO_API_KEY', 'EMAIL_FROM', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'];
export const SECRET_KEYS = new Set(['WA_TOKEN', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET', 'MSG91_AUTH_KEY', 'BREVO_API_KEY', 'GOOGLE_CLIENT_SECRET']);

export const config = () => ({
  whatsapp: !!(env('WA_TOKEN') && env('WA_PHONE_ID')),
  sms: !!(env('MSG91_AUTH_KEY') && env('MSG91_OTP_TEMPLATE_ID')),
  // The test copy (APP_ENV=staging) only takes Razorpay test keys, so no real money can move there.
  payments: !!(env('RAZORPAY_KEY_ID') && env('RAZORPAY_KEY_SECRET'))
    && !(['staging', 'test'].includes(process.env.APP_ENV) && /^rzp_live_/.test(env('RAZORPAY_KEY_ID'))),
  paymentsMode: /^rzp_test_/.test(env('RAZORPAY_KEY_ID')) ? 'test' : env('RAZORPAY_KEY_ID') ? 'live' : '',
  webhook: !!env('RAZORPAY_WEBHOOK_SECRET'),
  templatesManaged: !!(env('WA_TOKEN') && env('WA_BUSINESS_ID')),
  email: !!(env('BREVO_API_KEY') && env('EMAIL_FROM')),
  google: !!(env('GOOGLE_CLIENT_ID') && env('GOOGLE_CLIENT_SECRET')),
});
export const otpEnabled = () => config().whatsapp || config().sms;

const EXAMPLES = ['Asha', 'WB-0012', '₹240', 'Sat, 19 Dec', 'https://washbae.onrender.com/b/example'];
const EXAMPLE_FOR = { order_ready: ['Asha', 'WB-0012', '₹120', 'https://washbae.onrender.com/b/example'], out_for_delivery: ['Asha', 'WB-0012', 'Ravi'],
  payment_receipt: ['Asha', '₹120', 'WB-0012', 'R-0031', '₹0'], payment_reminder: ['Asha', '₹240', 'WB-0012', 'https://washbae.onrender.com/b/example'],
  feedback_request: ['Asha', 'WB-0012', 'https://washbae.onrender.com/b/example'], pickup_confirmed: ['Asha', 'J-0007', 'Sat 19 Dec, 3 – 6 pm'],
  processing: ['Asha', 'WB-0012', 'washing'], order_delayed: ['Asha', 'WB-0012'],
  shop_alert: ['pickup booking', 'J-0061', 'Deepa N', '9790011122', 'Today 3 – 6 pm · 22 Brough Road, Erode'] };

/** What Meta needs to create one template. Pure, so it is unit-tested. */
const waLang = (lang) => (lang === 'ta' ? 'ta' : env('WA_LANG') || 'en');
export function templateDefinition(kind, lang = 'en') {
  const t = TEMPLATES[kind];
  const language = waLang(lang);
  const body = lang === 'ta' && t.ta ? t.ta : t.body;
  if (kind === 'otp') {
    return { name: t.name, language, category: 'AUTHENTICATION', components: [
      { type: 'BODY', add_security_recommendation: true }, { type: 'FOOTER', code_expiration_minutes: 10 },
      { type: 'BUTTONS', buttons: [{ type: 'OTP', otp_type: 'COPY_CODE', text: 'Copy code' }] }] };
  }
  const n = (body.match(/\{\{\d+\}\}/g) || []).length;
  const example = (EXAMPLE_FOR[kind] || EXAMPLES).slice(0, n);
  return { name: t.name, language, category: 'UTILITY', components: [{ type: 'BODY', text: body, ...(n ? { example: { body_text: [example] } } : {}) }] };
}

const graph = async (path, { method = 'GET', body } = {}, fetchImpl = fetch) => {
  const r = await fetchImpl(`${WA_BASE}/${env('WA_API_VERSION') || 'v23.0'}/${path}`, {
    method, headers: { Authorization: `Bearer ${env('WA_TOKEN')}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error?.error_user_msg || data?.error?.message || `Meta error ${r.status}`);
  return data;
};

/** Approval status of every Washbae template in the owner's WhatsApp account. */
export async function templateStatus(fetchImpl = fetch) {
  const data = await graph(`${env('WA_BUSINESS_ID')}/message_templates?fields=name,language,status,rejected_reason&limit=200`, {}, fetchImpl);
  const have = new Map((data.data || []).map((t) => [`${t.name}|${t.language || waLang('en')}`, t]));
  return templateList().map(({ kind, lang }) => {
    const t = have.get(`${TEMPLATES[kind].name}|${waLang(lang)}`);
    return { kind, lang, name: TEMPLATES[kind].name, status: t?.status || 'MISSING', reason: t?.rejected_reason || '' };
  });
}
/** Creates any missing templates in one go, so the owner never types them. */
export async function createTemplates(fetchImpl = fetch) {
  const out = [];
  for (const { kind, lang, name, status } of await templateStatus(fetchImpl)) {
    if (status !== 'MISSING') { out.push({ name, lang, ok: true, already: true }); continue; }
    try {
      const r = await graph(`${env('WA_BUSINESS_ID')}/message_templates`, { method: 'POST', body: templateDefinition(kind, lang) }, fetchImpl);
      out.push({ name, lang, ok: true, status: r.status });
    } catch (e) { out.push({ name, lang, ok: false, error: e.message }); }
  }
  return out;
}
/** Sends Meta's ready-made hello_world template, which every new WhatsApp account has, to check the connection. */
export async function sendTestWhatsApp(phone, fetchImpl = fetch) {
  return graph(`${env('WA_PHONE_ID')}/messages`, { method: 'POST', body: {
    messaging_product: 'whatsapp', to: `91${phone}`, type: 'template', template: { name: 'hello_world', language: { code: 'en_US' } } } }, fetchImpl);
}
/** Checks Razorpay keys by listing one payment link. */
export async function testRazorpay(fetchImpl = fetch) {
  await rzp('/payment_links?count=1', {}, fetchImpl);
  return { ok: true, mode: env('RAZORPAY_KEY_ID').startsWith('rzp_live_') ? 'live' : 'test' };
}

// ---------- WhatsApp message templates (create these in Meta, same names, language English) ----------
// Business-started messages must use approved templates; {{n}} are filled in below.
// A template may not start or end with a variable (Meta refuses it), so each one closes with a few words.
export const TEMPLATES = {
  shop_alert: { name: 'wb_shop_alert', body: 'Washbae alert: new {{1}} {{2}} from {{3}} ({{4}}). Details: {{5}}. Open the Washbae app to see it.' },
  order_delayed: { name: 'wb_order_delayed', body: 'Hi {{1}}, sorry, your order {{2}} is taking a little longer than planned. We will message you as soon as it is ready.',
    ta: 'வணக்கம் {{1}}, மன்னிக்கவும். உங்கள் ஆர்டர் {{2}} தயாராக இன்னும் சிறிது நேரம் ஆகும். தயாரானதும் உடனே தெரிவிக்கிறோம்.' },
  order_received: { name: 'wb_order_received', body: 'Hi {{1}}, we have received your order {{2}}. Total: {{3}}. Ready by {{4}}. Track and pay here: {{5}} Thank you, Washbae.',
    ta: 'வணக்கம் {{1}}, உங்கள் ஆர்டர் {{2}} எங்களுக்குக் கிடைத்தது. மொத்தம்: {{3}}. தயாராகும் நாள்: {{4}}. நிலையைப் பார்க்கவும் பணம் செலுத்தவும்: {{5}} நன்றி, Washbae.' },
  processing: { name: 'wb_order_processing', body: 'Hi {{1}}, your order {{2}} is now in {{3}}. We will tell you when it is ready.',
    ta: 'வணக்கம் {{1}}, உங்கள் ஆர்டர் {{2}} வேலை தொடங்கிவிட்டது. தற்போதைய நிலை: {{3}}. தயாரானதும் தெரிவிக்கிறோம்.' },
  order_ready: { name: 'wb_order_ready', body: 'Hi {{1}}, your order {{2}} is ready. Balance to pay: {{3}}. Bill: {{4}} Thank you, Washbae.',
    ta: 'வணக்கம் {{1}}, உங்கள் ஆர்டர் {{2}} தயார். செலுத்த வேண்டிய மீதி: {{3}}. பில்: {{4}} நன்றி, Washbae.' },
  out_for_delivery: { name: 'wb_out_for_delivery', body: 'Hi {{1}}, your order {{2}} is out for delivery with {{3}} and will reach you soon.',
    ta: 'வணக்கம் {{1}}, உங்கள் ஆர்டர் {{2}} டெலிவரிக்குப் புறப்பட்டது. கொண்டு வருபவர்: {{3}}. விரைவில் வந்து சேரும்.' },
  payment_receipt: { name: 'wb_payment_receipt', body: 'Hi {{1}}, we received {{2}} for order {{3}}. Receipt: {{4}}. Balance: {{5}}. Thank you!',
    ta: 'வணக்கம் {{1}}, நீங்கள் செலுத்திய {{2}} ஆர்டர் {{3}}-க்குப் பெறப்பட்டது. ரசீது எண்: {{4}}. மீதி: {{5}}. நன்றி!' },
  payment_reminder: { name: 'wb_payment_reminder', body: 'Hi {{1}}, a balance of {{2}} is pending for your orders {{3}}. Pay here: {{4}} Thank you, Washbae.',
    ta: 'வணக்கம் {{1}}, இன்னும் செலுத்த வேண்டிய மீதி {{2}}. ஆர்டர்கள்: {{3}}. இங்கே செலுத்தலாம்: {{4}} நன்றி, Washbae.' },
  feedback_request: { name: 'wb_feedback_request', body: 'Hi {{1}}, your order {{2}} has been delivered. Could you rate us? It takes 10 seconds: {{3}} Thank you, Washbae.',
    ta: 'வணக்கம் {{1}}, உங்கள் ஆர்டர் {{2}} டெலிவரி ஆகிவிட்டது. எங்கள் சேவைக்கு மதிப்பெண் கொடுங்கள், 10 நொடி போதும்: {{3}} நன்றி, Washbae.' },
  pickup_confirmed: { name: 'wb_pickup_confirmed', body: 'Hi {{1}}, your pickup {{2}} is booked for {{3}}. We will message you before we arrive.',
    ta: 'வணக்கம் {{1}}, உங்கள் பிக்அப் {{2}} பதிவாகிவிட்டது. நேரம்: {{3}}. வருவதற்கு முன் தெரிவிக்கிறோம்.' },
  otp: { name: 'wb_login_code', body: '(Authentication template with a "Copy code" button. Meta writes the text.)', ta: '(Meta writes the text)' },
};
/** Every template to create in Meta: each message in English, and in Tamil where customers read it. */
export const templateList = () => Object.entries(TEMPLATES).flatMap(([kind, t]) => [{ kind, lang: 'en' }, ...(t.ta ? [{ kind, lang: 'ta' }] : [])]);

/** The JSON body for one template message. Pure, so it is unit-tested. */
export function waPayload(phone, kind, params, lang = 'en') {
  const t = TEMPLATES[kind];
  if (!t) throw new Error(`Unknown message ${kind}`);
  const text = (v) => ({ type: 'text', text: String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 900) || '-' });
  const components = [{ type: 'body', parameters: params.map(text) }];
  // Authentication templates also need the code on their copy-code button.
  if (kind === 'otp') components.push({ type: 'button', sub_type: 'url', index: '0', parameters: [text(params[0])] });
  return {
    messaging_product: 'whatsapp', to: `91${phone}`, type: 'template',
    template: { name: t.name, language: { code: waLang(lang === 'ta' && t.ta ? 'ta' : 'en') }, components },
  };
}

// The test copy (APP_ENV=staging) only messages the numbers in TEST_PHONES, so a real customer never
// gets a message from it, even if real customer data was copied there.
export const blockedOnStaging = (phone) => process.env.APP_ENV === 'staging'
  && !String(process.env.TEST_PHONES || '').split(',').map((x) => x.replace(/\D/g, '').slice(-10)).includes(String(phone).replace(/\D/g, '').slice(-10));
export async function sendWhatsApp(phone, kind, params, fetchImpl = fetch, lang = 'en') {
  if (!config().whatsapp) return { ok: false, skipped: true, error: 'WhatsApp is not set up' };
  if (blockedOnStaging(phone)) return { ok: false, skipped: true, error: 'Test copy: only TEST_PHONES get messages' };
  const url = `${WA_BASE}/${env('WA_API_VERSION') || 'v23.0'}/${env('WA_PHONE_ID')}/messages`;
  try {
    const r = await fetchImpl(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env('WA_TOKEN')}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(waPayload(phone, kind, params, lang)),
      signal: AbortSignal.timeout(10000),
    });
    const data = await r.json().catch(() => ({}));
    // Tamil version not approved yet (or paused) at Meta: the customer still gets the message, in English.
    if (!r.ok && lang === 'ta' && [132000, 132001, 132005, 132007, 132015, 132016].includes(Number(data?.error?.code))) {
      return { ...(await sendWhatsApp(phone, kind, params, fetchImpl, 'en')), fellBack: true };
    }
    if (!r.ok) return { ok: false, error: data?.error?.message || `WhatsApp error ${r.status}`, retry: r.status === 429 || r.status >= 500 };
    return { ok: true, id: data?.messages?.[0]?.id };
  } catch (e) {
    return { ok: false, error: e.message, retry: true }; // network trouble or timeout: worth another try
  }
}

export async function sendSmsOtp(phone, code, fetchImpl = fetch) {
  if (!config().sms) return { ok: false, skipped: true, error: 'SMS is not set up' };
  if (blockedOnStaging(phone)) return { ok: false, skipped: true, error: 'Test copy: only TEST_PHONES get messages' };
  const q = new URLSearchParams({ template_id: env('MSG91_OTP_TEMPLATE_ID'), mobile: `91${phone}`, otp: code });
  try {
    const r = await fetchImpl(`https://control.msg91.com/api/v5/otp?${q}`, {
      method: 'POST', headers: { authkey: env('MSG91_AUTH_KEY'), 'Content-Type': 'application/json' }, body: '{}',
      signal: AbortSignal.timeout(10000),
    });
    const data = await r.json().catch(() => ({}));
    return r.ok && data.type !== 'error' ? { ok: true } : { ok: false, error: data.message || `SMS error ${r.status}` };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/** Sends a login code by WhatsApp when set up, otherwise by SMS. */
export async function sendOtp(phone, code, fetchImpl = fetch, lang = 'en') {
  if (config().whatsapp) {
    const r = await sendWhatsApp(phone, 'otp', [code], fetchImpl, lang);
    if (r.ok || !config().sms) return { ...r, via: 'WhatsApp' };
  }
  return { ...(await sendSmsOtp(phone, code, fetchImpl)), via: 'SMS' };
}

// ---------- Razorpay payment links ----------
const hmacHex = (key, s) => createHmac('sha256', key).update(s).digest('hex');
const sameHex = (a, b) => {
  const x = Buffer.from(String(a || ''), 'utf8');
  const y = Buffer.from(String(b || ''), 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
};
const rzpAuth = () => `Basic ${Buffer.from(`${env('RAZORPAY_KEY_ID')}:${env('RAZORPAY_KEY_SECRET')}`).toString('base64')}`;

async function rzp(path, { method = 'GET', body } = {}, fetchImpl = fetch) {
  const r = await fetchImpl(`${RZP_BASE}${path}`, {
    method, headers: { Authorization: rzpAuth(), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error?.description || `Razorpay error ${r.status}`);
  return data;
}

export async function createPaymentLink({ order, amountPaise, callbackUrl, shopName }, fetchImpl = fetch) {
  return rzp('/payment_links', {
    method: 'POST',
    body: {
      amount: amountPaise, currency: 'INR', accept_partial: false,
      reference_id: `${order.orderNo}-${Date.now().toString(36)}`.slice(0, 40),
      description: `${shopName} order ${order.orderNo}`.slice(0, 2048),
      customer: { name: order.customerName, contact: `+91${order.customerPhone}` },
      notify: { sms: false, email: false }, reminder_enable: false,
      callback_url: callbackUrl, callback_method: 'get',
      notes: { orderId: String(order._id), orderNo: order.orderNo },
    },
  }, fetchImpl);
}
/** Sends money back to the customer for an online payment. Razorpay returns the refund (id, status). */
export const createRefund = (paymentId, amountPaise, notes, fetchImpl = fetch) => rzp(`/payments/${encodeURIComponent(paymentId)}/refund`,
  { method: 'POST', body: { amount: amountPaise, speed: 'normal', notes } }, fetchImpl);
export const fetchPaymentLink = (id, fetchImpl = fetch) => rzp(`/payment_links/${encodeURIComponent(id)}`, {}, fetchImpl);

/** Checks the signature Razorpay adds when it sends the customer back to the bill page. */
export function verifyLinkCallback(q, secret = env('RAZORPAY_KEY_SECRET')) {
  const { razorpay_payment_id: pay, razorpay_payment_link_id: link, razorpay_payment_link_reference_id: ref,
    razorpay_payment_link_status: status, razorpay_signature: sig } = q || {};
  if (!secret || !pay || !link || !status || !sig) return false;
  return sameHex(hmacHex(secret, `${link}|${ref || ''}|${status}|${pay}`), sig);
}
/** Checks a webhook from Razorpay against the raw request body. */
export function verifyWebhook(rawBody, signature, secret = env('RAZORPAY_WEBHOOK_SECRET')) {
  if (!secret || !rawBody || !signature) return false;
  return sameHex(hmacHex(secret, rawBody), signature);
}
