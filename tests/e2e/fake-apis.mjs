// Stand-ins for the WhatsApp Cloud API and Razorpay, used only by the end-to-end tests.
// The app talks to these instead of the real services when APP_ENV=test and FAKE_API_BASE is set.
// WhatsApp messages are kept in memory so a test can read the login code or check which updates went out.
// Razorpay has a small checkout page with "Pay" and "Fail" buttons that behave like the real one:
// on Pay it sends the signed webhook and then returns the customer to the bill with a signed link.
import http from 'node:http';
import { createHmac } from 'node:crypto';

const PORT = Number(process.env.FAKE_PORT || 4900);
const APP = process.env.APP_URL || 'http://127.0.0.1:4800';
const KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || 'test_key_secret';
const HOOK_SECRET = process.env.RAZORPAY_WEBHOOK_SECRET || 'test_webhook_secret';

const messages = [];
const emails = [];
const googleCodes = new Map();
let googleUser = {};
const links = new Map();
const sentHooks = new Map(); // payment id -> raw webhook body, for replays
const refunds = [];
let n = 0;
const id = (p) => `${p}_${Date.now().toString(36)}${(n++).toString(36)}`;
const hex = (key, s) => createHmac('sha256', key).update(s).digest('hex');

const readBody = (req) => new Promise((ok) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => ok(b)); });
const json = (res, code, data) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };

async function sendHook(event, link, payment) {
  const body = JSON.stringify({ event, payload: { payment_link: { entity: link }, payment: { entity: payment } } });
  if (payment?.id) sentHooks.set(payment.id, body);
  const r = await fetch(`${APP}/api/razorpay/webhook`, { method: 'POST', body, headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': hex(HOOK_SECRET, body) } });
  return r.status;
}

const checkout = (l) => `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Test checkout</title>
<body style="font-family:sans-serif;padding:24px"><h1>Test checkout</h1><p id="amt">Pay ₹${(l.amount / 100).toFixed(2)} for ${l.notes.orderNo}</p>
<form method="post" action="/pay/${l.id}/ok"><button id="payok" style="font-size:20px;padding:12px 24px">Pay</button></form><br>
<form method="post" action="/pay/${l.id}/fail"><button id="payfail" style="font-size:20px;padding:12px 24px">Fail</button></form></body>`;

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;
  try {
    // ---- WhatsApp Cloud API ----
    if (req.method === 'POST' && /^\/graph\/[^/]+\/[^/]+\/messages$/.test(p)) {
      const b = JSON.parse(await readBody(req));
      const params = (b.template?.components?.find((c) => c.type === 'body')?.parameters || []).map((x) => x.text);
      messages.push({ to: b.to, template: b.template?.name, lang: b.template?.language?.code, params, at: Date.now() });
      return json(res, 200, { messages: [{ id: id('wamid') }] });
    }
    if (p.startsWith('/graph/')) return json(res, 200, { data: [] });

    // ---- Brevo (email) ----
    if (req.method === 'POST' && p === '/brevo/v3/smtp/email') {
      const b = JSON.parse(await readBody(req));
      if (!req.headers['api-key']) return json(res, 401, { message: 'Key not found' });
      emails.push({ to: b.to[0].email, subject: b.subject, text: b.textContent, html: b.htmlContent, files: (b.attachment || []).map((a) => ({ name: a.name, head: Buffer.from(a.content, 'base64').subarray(0, 5).toString() })) });
      return json(res, 201, { messageId: id('mail') });
    }
    if (p === '/_emails') return json(res, 200, emails.filter((m) => m.to === url.searchParams.get('to')));

    // ---- Google sign-in: the person is whoever the test named with /_google?email=… ----
    if (p === '/_google') { googleUser = Object.fromEntries(url.searchParams); return json(res, 200, { ok: true }); }
    if (p === '/google/auth') {
      const code = id('gcode');
      googleCodes.set(code, { nonce: url.searchParams.get('nonce'), aud: url.searchParams.get('client_id'), ...googleUser });
      res.writeHead(302, { Location: `${url.searchParams.get('redirect_uri')}?${new URLSearchParams({ code, state: url.searchParams.get('state') })}` });
      return res.end();
    }
    if (p === '/google/token') {
      const g = googleCodes.get(new URLSearchParams(await readBody(req)).get('code'));
      if (!g) return json(res, 400, { error: 'invalid_grant' });
      const claims = { iss: 'https://accounts.google.com', aud: g.aud, nonce: g.nonce, email: g.email, email_verified: g.verified !== 'no', name: g.name, exp: Math.floor(Date.now() / 1000) + 3600 };
      return json(res, 200, { id_token: `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.x` });
    }

    // ---- Razorpay ----
    if (req.method === 'POST' && p === '/razorpay/v1/payment_links') {
      const b = JSON.parse(await readBody(req));
      const l = { id: id('plink'), amount: b.amount, amount_paid: 0, status: 'created', reference_id: b.reference_id, notes: b.notes, callback_url: b.callback_url };
      l.short_url = `http://127.0.0.1:${PORT}/pay/${l.id}`;
      links.set(l.id, l);
      return json(res, 200, l);
    }
    const rf = p.match(/^\/razorpay\/v1\/payments\/([\w-]+)\/refund$/);
    if (req.method === 'POST' && rf) {
      if (!sentHooks.has(rf[1])) return json(res, 400, { error: { description: 'The payment id provided is invalid' } });
      const b = JSON.parse(await readBody(req));
      const r = { id: id('rfnd'), payment_id: rf[1], amount: b.amount, status: 'processed', notes: b.notes };
      refunds.push(r);
      return json(res, 200, r);
    }
    const lm = p.match(/^\/razorpay\/v1\/payment_links\/([\w-]+)$/);
    if (lm) { const l = links.get(lm[1]); return l ? json(res, 200, l) : json(res, 404, { error: { description: 'not found' } }); }

    // ---- test checkout page ----
    const pm = p.match(/^\/pay\/([\w-]+)(?:\/(ok|fail))?$/);
    if (pm) {
      const l = links.get(pm[1]);
      if (!l) return json(res, 404, { error: 'no link' });
      if (!pm[2]) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(checkout(l)); }
      const payment = { id: id('pay'), amount: l.amount, method: 'upi', notes: l.notes };
      let status;
      if (pm[2] === 'ok') {
        Object.assign(l, { status: 'paid', amount_paid: l.amount });
        await sendHook('payment_link.paid', l, payment);
        status = 'paid';
      } else {
        await sendHook('payment.failed', l, { ...payment, error_description: 'Payment declined by the bank (test)' });
        status = 'failed';
      }
      const q = new URLSearchParams({ razorpay_payment_id: payment.id, razorpay_payment_link_id: l.id, razorpay_payment_link_reference_id: l.reference_id, razorpay_payment_link_status: status });
      q.set('razorpay_signature', hex(KEY_SECRET, `${l.id}|${l.reference_id}|${status}|${payment.id}`));
      res.writeHead(303, { Location: `${l.callback_url}?${q}` });
      return res.end();
    }

    // ---- helpers for the tests ----
    if (p === '/_messages') {
      const to = url.searchParams.get('to');
      return json(res, 200, messages.filter((m) => !to || m.to === to));
    }
    const rm = p.match(/^\/_replay\/([\w-]+)$/);
    if (rm) {
      const body = sentHooks.get(rm[1]);
      if (!body) return json(res, 404, { error: 'no such payment' });
      const r = await fetch(`${APP}/api/razorpay/webhook`, { method: 'POST', body, headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': hex(HOOK_SECRET, body) } });
      return json(res, 200, { status: r.status });
    }
    if (p === '/_payments') return json(res, 200, [...sentHooks.keys()]);
    if (p === '/_refunds') return json(res, 200, refunds);
    if (p === '/_health') return json(res, 200, { ok: true });
    json(res, 404, { error: 'unknown' });
  } catch (e) {
    json(res, 500, { error: e.message });
  }
}).listen(PORT, '127.0.0.1', () => console.log(`fake APIs on ${PORT}`));
