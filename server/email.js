// Email: login codes, bills and order updates, plus "Continue with Google" for customers.
// Off until the keys are set (More → Connect apps, or Render's environment):
//   Email (Brevo):   BREVO_API_KEY, EMAIL_FROM (a sender address verified in Brevo)
//   Google sign-in:  GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET
import { env, TEMPLATES } from './integrations.js';
import { escapeHtml, rupees, formatDate, InputError } from './bill.js';
import { tr, itemName } from '../public/i18n.js';

const FAKE = process.env.APP_ENV === 'test' ? process.env.FAKE_API_BASE : '';
const BREVO = FAKE ? `${FAKE}/brevo` : 'https://api.brevo.com';
const GOOGLE_AUTH = FAKE ? `${FAKE}/google/auth` : 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = FAKE ? `${FAKE}/google/token` : 'https://oauth2.googleapis.com/token';

export const emailOn = () => Boolean(env('BREVO_API_KEY') && env('EMAIL_FROM'));
export const googleOn = () => Boolean(env('GOOGLE_CLIENT_ID') && env('GOOGLE_CLIENT_SECRET'));

export function normalizeEmail(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (s.length > 120 || !/^[a-z0-9._%+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,24}$/.test(s) || s.includes('..')) throw new InputError('Enter a valid email address');
  return s;
}

// The test copy only emails the addresses in TEST_EMAILS, like TEST_PHONES for WhatsApp.
const blocked = (to) => process.env.APP_ENV === 'staging' && !String(process.env.TEST_EMAILS || '').toLowerCase().split(',').map((x) => x.trim()).includes(to);

/** Sends one email. attachments: [{ name, content: Buffer }] */
export async function sendEmail({ to, name, subject, html, text, attachments = [], shopName = 'Washbae' }, fetchImpl = fetch) {
  if (!emailOn()) return { ok: false, skipped: true, error: 'Email is not set up' };
  if (blocked(to)) return { ok: false, skipped: true, error: 'Test copy: only TEST_EMAILS get messages' };
  try {
    const r = await fetchImpl(`${BREVO}/v3/smtp/email`, {
      method: 'POST', headers: { 'api-key': env('BREVO_API_KEY'), 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        sender: { name: shopName, email: env('EMAIL_FROM') }, to: [{ email: to, ...(name ? { name } : {}) }], subject, htmlContent: html, textContent: text,
        ...(attachments.length ? { attachment: attachments.map((a) => ({ name: a.name, content: a.content.toString('base64') })) } : {}),
      }),
      signal: AbortSignal.timeout(15000),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, error: data?.message || `Email error ${r.status}`, retry: r.status === 429 || r.status >= 500 };
    return { ok: true, id: data?.messageId };
  } catch (e) {
    return { ok: false, error: e.message, retry: true };
  }
}

const SUBJECT = {
  order_received: 'Your bill {no}', processing: 'Order {no}: work has started', order_ready: 'Order {no} is ready',
  out_for_delivery: 'Order {no} is out for delivery', payment_receipt: 'Payment receipt for {no}', payment_reminder: 'Payment pending at {shop}',
  feedback_request: 'How did we do? Order {no}', pickup_confirmed: 'Pickup {no} booked', order_delayed: 'Order {no} needs a little more time',
  shop_alert: 'Shop alert: {no}',
};
export const EMAIL_SUBJECTS = Object.values(SUBJECT);

const frame = (lang, shop, inner, why) => `<!doctype html><html lang="${lang}"><body style="margin:0;background:#f6f4ef;font-family:Arial,'Noto Sans Tamil',sans-serif;color:#1b1813">
<div style="max-width:520px;margin:0 auto;padding:24px 16px"><div style="font-size:22px;font-weight:bold;margin:0 0 14px">${escapeHtml(shop.shopName)}</div>
<div style="background:#fff;border:1px solid #e8e3d8;border-radius:14px;padding:22px;font-size:15px;line-height:1.6">${inner}</div>
<p style="font-size:12px;line-height:1.6;color:#7a7365;margin:14px 4px">${[shop.address, shop.phone].filter(Boolean).map(escapeHtml).join(' · ')}${why ? `<br>${escapeHtml(why)}` : ''}</p></div></body></html>`;
const button = (url, label) => `<p style="margin:20px 0 4px"><a href="${escapeHtml(url)}" style="background:#1b1813;color:#fff;text-decoration:none;padding:12px 20px;border-radius:10px;display:inline-block;font-weight:bold">${escapeHtml(label)}</a></p>`;

/** The email for one order update. Uses the same approved wording as WhatsApp; the bill email also lists the items. Pure. */
export function updateEmail(kind, params, ref, { lang = 'en', shop, order } = {}) {
  const t = TEMPLATES[kind];
  const ta = lang === 'ta' && t.ta;
  const L = ta ? 'ta' : 'en';
  const T = (x, v) => tr(L, x, v);
  const link = params.map(String).find((p) => /^https?:\/\//.test(p));
  // A link reads better as a button than in the middle of a sentence, so drop the clause that introduces it.
  let body = ta ? t.ta : t.body;
  const li = params.findIndex((p) => p === link);
  if (link) body = body.replace(new RegExp(`[^.?!]*\\{\\{${li + 1}\\}\\}\\s*`), ' ');
  const text = body.replace(/\{\{(\d+)\}\}/g, (m, n) => String(params[n - 1] ?? '')).replace(/\s+/g, ' ').trim();
  const subject = T(SUBJECT[kind], { no: ref || '', shop: shop.shopName });
  let table = '';
  if (kind === 'order_received' && order) {
    const row = (l, r, b) => `<tr><td style="padding:6px 0;border-top:1px solid #eee7da${b ? ';font-weight:bold' : ''}">${l}</td><td style="padding:6px 0;border-top:1px solid #eee7da;text-align:right;white-space:nowrap${b ? ';font-weight:bold' : ''}">${r}</td></tr>`;
    table = `<table style="width:100%;border-collapse:collapse;margin-top:14px;font-size:14px">${order.items.map((i) => row(`${escapeHtml(itemName(L, i.name))} × ${i.qty}`, rupees(i.linePaise))).join('')}
      ${order.discountPaise ? row(T('Discount'), `− ${rupees(order.discountPaise)}`) : ''}${order.gstPaise ? row(`GST ${order.gstRate}%`, rupees(order.gstPaise)) : ''}
      ${row(T('Total'), rupees(order.totalPaise), true)}${row(T('Paid'), rupees(order.paidPaise))}${row(T('Balance'), rupees(order.balancePaise), true)}</table>
      <p style="margin:12px 0 0;font-size:14px">${escapeHtml(T('Ready by {date}', { date: formatDate(order.dueDate, L) }))}</p>`;
  }
  const label = kind === 'feedback_request' ? 'Rate your order' : kind === 'payment_reminder' ? 'Pay / track' : 'View bill & tracking';
  const html = frame(L, shop, `<p style="margin:0">${escapeHtml(text)}</p>${table}${link ? button(link, T(label)) : ''}`,
    kind === 'shop_alert' ? '' : T('You get these updates because this email is on your {shop} account. You can switch them off in My details.', { shop: shop.shopName }));
  return { subject, html, text: `${text}${link ? `\n\n${link}` : ''}` };
}

export function codeEmail(code, { lang = 'en', shop }) {
  const T = (x, v) => tr(lang, x, v);
  const line = T('Your login code is');
  return {
    subject: T('{code} is your {shop} login code', { code, shop: shop.shopName }),
    html: frame(lang, shop, `<p style="margin:0">${escapeHtml(line)}</p><p style="font-size:32px;letter-spacing:6px;font-weight:bold;margin:10px 0">${code}</p><p style="margin:0">${escapeHtml(T('It works for 10 minutes. If you did not ask for it, ignore this email.'))}</p>`),
    text: `${line}: ${code}`,
  };
}

// ---------- Continue with Google (OpenID Connect, server flow) ----------
export const googleUrl = ({ redirectUri, state, nonce }) => `${GOOGLE_AUTH}?${new URLSearchParams({ client_id: env('GOOGLE_CLIENT_ID'), redirect_uri: redirectUri, response_type: 'code', scope: 'openid email profile', state, nonce, prompt: 'select_account' })}`;
/** Checks what Google said about the person. The token comes straight from Google over HTTPS, so its claims are checked, not its signature. Pure. */
export function readGoogleToken(idToken, { clientId, nonce, now = Date.now() }) {
  let c;
  try { c = JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString('utf8')); } catch { return null; }
  if (!['https://accounts.google.com', 'accounts.google.com'].includes(c.iss) || c.aud !== clientId || c.nonce !== nonce || !(c.exp * 1000 > now) || c.email_verified !== true || !c.email) return null;
  return { email: String(c.email).toLowerCase(), name: String(c.name || '').slice(0, 60) };
}
export async function googleProfile({ code, redirectUri, nonce }, fetchImpl = fetch) {
  const r = await fetchImpl(GOOGLE_TOKEN, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(15000),
    body: new URLSearchParams({ code, client_id: env('GOOGLE_CLIENT_ID'), client_secret: env('GOOGLE_CLIENT_SECRET'), redirect_uri: redirectUri, grant_type: 'authorization_code' }) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error_description || data.error || `Google error ${r.status}`);
  return readGoogleToken(data.id_token, { clientId: env('GOOGLE_CLIENT_ID'), nonce });
}
