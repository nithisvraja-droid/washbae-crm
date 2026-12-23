import express from 'express';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import mongoose from 'mongoose';
import QRCode from 'qrcode';
import { audit, verifyAudit, redact } from './audit.js';
import { createHmac, randomBytes, randomInt, timingSafeEqual, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import {
  User, Settings, Order, Price, Job, Customer, Otp, Notice, ErrorLog, Counter, Supplier, Expense, CashEntry, CashClose, StockItem, StockMove, TallyExport, PaymentEvent, AuditLog, Issue, ISSUE_TOPICS, nextIssueNo, STAGES, STATIONS, nextOrderNo, nextReceiptNo, nextRefundNo, nextJobNo, getSettings, seedPrices, copyPrices, counterId,
  Account, GarmentPhoto, PHOTO_MAX_PER_ORDER, PHOTO_MAX_BYTES, PHOTO_STORE_MAX,
} from './models.js';
import {
  InputError, expandRacks, normalizePhone, priceItems, computeTotals, dueDate, istDayRange, istDateRange, istYmd, rupees, formatDate,
  billMessage, readyMessage, receiptMessage, reminderMessage, feedbackMessage, onTheWayMessage, whatsappLink, parseRupees, isZero, upiLink, escapeHtml,
  csvRow, paiseToAmount,
} from './bill.js';
import { writeInvoicePdf } from './pdf.js';
import { mountBooks } from './books.js';
import { gstin as checkGstin } from './accounts.js';
import { EJSON } from 'bson';
import { tr, itemName, dateText, LANGS } from '../public/i18n.js';
import { PRICES as SAMPLE_PRICES } from './prices.js';
import { newSecret, verify as verifyTotp, otpauthUrl, newBackupCodes } from './totp.js';
import {
  config as integrations, otpEnabled, sendWhatsApp, sendOtp, createPaymentLink, fetchPaymentLink, createRefund, verifyLinkCallback, verifyWebhook,
  setStoredKeys, keySource, KEY_NAMES, SECRET_KEYS, templateStatus, createTemplates, sendTestWhatsApp, testRazorpay,
} from './integrations.js';
import { sendEmail, updateEmail, codeEmail, emailOn, googleOn, googleUrl, googleProfile, normalizeEmail } from './email.js';
import { PassThrough } from 'node:stream';
import { BRANCHES, HOME, CODES, BRANCH_FIELDS, inBranch, currentBranch, needBranch, isBranch, branchInfo, branchName, branchOf, branchShop, matchBranch, allowedBranches, settingsId } from './branches.js';
async function loadKeys() {
  setStoredKeys((await Settings.findById('shop').select('+keys').lean())?.keys || {});
}

const PROD = process.env.NODE_ENV === 'production';
const PORT = process.env.PORT || 3000;
const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/washbae';
// Automated end-to-end tests make many requests from one address; real limits apply everywhere else.
const lim = (n) => (process.env.APP_ENV === 'test' ? n * 200 : n);
const OWNER_PIN = (process.env.OWNER_PIN || (PROD ? '' : '9999')).trim();
const STAFF_PIN = (process.env.STAFF_PIN || (PROD ? '' : '1111')).trim();
if (!OWNER_PIN) {
  console.error('OWNER_PIN must be set.');
  process.exit(1);
}

// ---------- settings (cached) ----------
let SECRET;
let shopCache = null; // the shared settings, which are also the home branch's
let ownCache = new Map(); // what the other branches set for themselves
const resetShop = () => { shopCache = null; ownCache = new Map(); };
/** The shop as the branch this request runs in sees it (address, phone, UPI, racks...). */
async function shop(branch = currentBranch()) {
  if (!shopCache) {
    const s = await getSettings();
    SECRET = Buffer.from(s.secret, 'hex');
    const { secret, ...pub } = s;
    shopCache = pub;
  }
  if (branch && branch !== HOME && !ownCache.has(branch)) ownCache.set(branch, await Settings.findById(settingsId(branch)).lean() || {});
  return branchShop(shopCache, ownCache.get(branch), branch);
}
// For anything printed or sent: the address line also says which branch.
const shopOnPaper = async () => { const s = await shop(); return { ...s, address: s.place }; };

// ---------- auth: each person has their own PIN; the cookie is signed with a key kept in the database ----------
const hmac = (s) => createHmac('sha256', SECRET).update(s).digest('base64url');
const pinKey = (pin) => hmac(`pin|${pin}`);
const sign = (u) => `${u._id}.${hmac(`${u._id}|${u.pinKey}`)}`;
const custSig = (phone) => hmac(`cust|${phone}`);
const same = (a, b) => {
  const x = createHash('sha256').update(String(a)).digest();
  const y = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(x, y);
};
const COOKIE = { httpOnly: true, sameSite: 'lax', secure: PROD, maxAge: 30 * 24 * 3600 * 1000 };

async function ensureBuiltIns() {
  for (const [role, pin, name] of [['owner', OWNER_PIN, 'Owner'], ['staff', STAFF_PIN, 'Counter staff']]) {
    if (!pin) continue;
    const key = pinKey(pin);
    const u = await User.findOne({ builtIn: true, role });
    try {
      if (!u) await User.create({ name, role, pinKey: key, builtIn: true, canDiscount: role === 'owner' });
      else if (u.pinKey !== key) await User.updateOne({ _id: u._id }, { pinKey: key, active: true });
    } catch (e) {
      console.error(`Could not set the ${role} PIN from the environment (is another user using it?):`, e.message);
    }
  }
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const needLogin = (req, res, next) => (req.user ? next() : res.status(401).json({ error: 'Please log in' }));
const needOwner = (req, res, next) => (req.user?.role === 'owner' ? next() : res.status(403).json({ error: 'Owner only' }));
const me = (req) => ({ id: req.user._id, name: req.user.name });

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

// ---------- response times ----------
// Per API route: how many calls, the typical (median) and slow (95th percentile) time over the last 300 calls,
// and server errors. Requests slower than 3 s are written to the error log. Shown on System health.
const timing = new Map();
const started = Date.now();
app.use((req, res, next) => {
  if (!req.path.startsWith('/api/') && !req.path.startsWith('/b/')) return next();
  const t0 = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    const key = `${req.method} ${req.baseUrl || ''}${req.route?.path || (req.path.startsWith('/b/') ? '/b/:token' : req.path)}`;
    const t = timing.get(key) || { n: 0, errors: 0, recent: [] };
    t.n += 1;
    if (res.statusCode >= 500) t.errors += 1;
    t.recent.push(ms);
    if (t.recent.length > 300) t.recent.shift();
    timing.set(key, t);
    if (ms > 3000) ErrorLog.create({ source: 'server', message: `Slow request: ${Math.round(ms)} ms`, where: key.slice(0, 120), user: req.user?.name }).catch(() => {});
  });
  next();
});
const pct = (arr, p) => { if (!arr.length) return 0; const a = [...arr].sort((x, y) => x - y); return Math.round(a[Math.min(a.length - 1, Math.floor(p * a.length))]); };
app.use(compression());
app.use(/^\/api\/orders\/[a-f0-9]{24}\/photos$/, express.json({ limit: '600kb' })); // garment photos are bigger than anything else sent here
app.use(express.json({ limit: '100kb', verify: (req, res, buf) => { if (req.url.startsWith('/api/razorpay/')) req.rawBody = buf.toString('utf8'); } }));
app.use(express.urlencoded({ extended: false, limit: '5kb' }));
app.use(cookieParser());
// The reader's language for customer pages: ?lang=ta (the switch on a page) is remembered in a cookie.
app.use((req, res, next) => {
  const q = LANGS.includes(req.query.lang) ? req.query.lang : null;
  if (q) res.cookie('lang', q, { sameSite: 'lax', secure: PROD, maxAge: 365 * 24 * 3600 * 1000 });
  req.langPicked = q;
  req.lang = q || (LANGS.includes(req.cookies.lang) ? req.cookies.lang : null);
  next();
});
app.use(wrap(async (req, res, next) => {
  res.set({
    'Content-Security-Policy':
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(), payment=()',
    ...(PROD ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
  });
  await shop();
  const [id] = String(req.cookies.wb || '').split('.');
  if (id && mongoose.isValidObjectId(id)) {
    const u = await User.findById(id).lean();
    if (u?.active && same(req.cookies.wb, sign(u))) req.user = u;
  }
  // Customer portal login: phone + signature, kept apart from the staff cookie.
  const [cp, cs] = String(req.cookies.wc || '').split('.');
  if (cp && cs && /^\d{10}$/.test(cp) && same(cs, custSig(cp))) req.customer = cp;
  // Email or Google login: opens the bills of the mobile number it is linked to, if any.
  const [ai, as] = String(req.cookies.wa || '').split('.');
  if (ai && as && mongoose.isValidObjectId(ai) && same(as, hmac(`acct|${ai}`))) {
    req.account = await Account.findById(ai).lean();
    if (req.account) req.customer = req.account.phone || undefined;
  }
  next();
}));

// ---------- which branch a request is about ----------
// Staff pages: the branch chosen at login (cookie), or the one the open tab says it shows (X-Branch header, or ?branch= on
// downloads), checked against where this person may work. Bill links and online payments: the branch of that bill.
const BRANCH_DOCS = { orders: Order, jobs: Job, expenses: Expense, 'cash-entries': CashEntry, stock: StockItem, prices: Price, issues: Issue };
app.use(wrap(async (req, res, next) => {
  const p = req.path;
  const token = p.match(/^\/b\/([\w-]{20,30})(?:\/|$)/);
  if (token) {
    const o = await Order.findOne({ token: token[1] }).select('branch').lean();
    return o ? inBranch(branchOf(o), next) : next();
  }
  if (!req.user || !/^\/(api|tag)\//.test(p) || /^\/api\/(my$|my\/|public\/|razorpay\/|login|logout|export\/backup)/.test(p)) return next();
  const allowed = allowedBranches(req.user);
  const may = (b) => allowed.includes(b) || (b === 'all' && req.user.role === 'owner');
  const asked = String(req.get('x-branch') || req.query.branch || '');
  if (asked && !may(asked)) return res.status(403).json({ denied: 'branch', error: isBranch(asked) ? `Your login does not cover the ${branchName(asked)} branch` : 'Unknown branch' });
  req.branch = asked || (may(req.cookies.br) ? req.cookies.br : allowed[0]);
  // One bill, booking or expense, by its id: it must belong to the branch on screen. When the owner has every branch
  // on screen, the work is done in the branch the record belongs to.
  const m = p.match(/^\/api\/(orders|jobs|expenses|cash-entries|stock|prices|issues)\/([a-f0-9]{24})(?:\/|$)/);
  const one = m ? [BRANCH_DOCS[m[1]], m[2]] : p === '/api/jobs' && req.body?.orderId ? [Order, req.body.orderId] : p === '/api/orders' && req.body?.jobId ? [Job, req.body.jobId] : null;
  let code = req.branch === 'all' ? null : req.branch;
  if (one && mongoose.isValidObjectId(one[1])) {
    const doc = await one[0].findById(one[1]).select('branch').lean();
    if (doc && !code) code = branchOf(doc);
    else if (doc && branchOf(doc) !== code) {
      const b = branchOf(doc);
      return res.status(allowed.includes(b) ? 409 : 403).json({ error: `This belongs to the ${branchName(b)} branch`, branch: b });
    }
  }
  return inBranch(code, next, req.branch === 'all');
}));

// ---------- audit trail: every change made through the app is written down ----------
// Each change made through the API gets one audit entry: who, when, from where, what it was before and after.
// Logins, online payments and refunds add their own entries with more detail.
const ACTIONS = {
  'POST /api/orders': ['Bill created', 'money'], 'PATCH /api/orders/:id': ['Bill edited', 'money'],
  'POST /api/orders/:id/payments': ['Payment received', 'money'], 'POST /api/orders/:id/refunds': ['Refund given', 'money'],
  'POST /api/orders/:id/cancel': ['Bill cancelled', 'money'], 'POST /api/orders/:id/status': ['Order status changed', 'order'],
  'POST /api/orders/:id/stage': ['Order moved to a station', 'order'], 'POST /api/orders/:id/handover': ['Pieces handed over', 'order'],
  'POST /api/orders/:id/worker': ['Worker assigned to order', 'order'], 'POST /api/orders/:id/photos': ['Garment photo added', 'order'], 'DELETE /api/photos/:id': ['Garment photo deleted', 'order'],
  'PATCH /api/customers/:phone': ['Customer details changed', 'customer'], 'POST /api/orders/:id/resend': ['Messages sent again', 'order'],
  'POST /api/my/phone': ['Customer added a mobile number', 'customer'], 'POST /api/my/orders/:orderNo/deliver': ['Customer asked for home delivery', 'customer'], 'POST /api/my/bookings/:jobNo/cancel': ['Customer cancelled a pickup', 'customer'], 'POST /api/golive/start': ['Test data cleared, went live', 'security'], 'POST /api/orders/late/notify': ['Late-order messages sent', 'order'],
  'POST /api/jobs': ['Pickup/delivery created', 'order'], 'POST /api/jobs/:id/assign': ['Pickup/delivery assigned', 'order'], 'POST /api/jobs/:id/close': ['Pickup/delivery closed', 'order'],
  'POST /api/dues/remind': ['Payment reminders sent', 'money'],
  'POST /api/expenses': ['Expense recorded', 'money'], 'POST /api/expenses/:id/pay': ['Supplier bill paid', 'money'], 'POST /api/expenses/:id/void': ['Expense cancelled', 'money'],
  'POST /api/cash-entries': ['Cash/bank entry', 'money'], 'POST /api/cash-entries/:id/void': ['Cash/bank entry cancelled', 'money'], 'POST /api/cash-close': ['Cash drawer closed', 'money'],
  'POST /api/suppliers': ['Supplier added', 'setup'], 'PATCH /api/suppliers/:id': ['Supplier changed', 'setup'],
  'POST /api/stock': ['Stock item added', 'setup'], 'POST /api/stock/:id/move': ['Stock moved', 'other'],
  'POST /api/prices': ['Price added', 'setup'], 'POST /api/prices/copy': ['Price list copied from another branch', 'setup'], 'PATCH /api/prices/:id': ['Price changed', 'setup'],
  'POST /api/staff': ['Staff added', 'security'], 'PATCH /api/staff/:id': ['Staff changed', 'security'],
  'PATCH /api/settings': ['Shop settings changed', 'setup'], 'POST /api/settings/logo': ['Logo changed', 'setup'], 'DELETE /api/settings/logo': ['Logo removed', 'setup'],
  'PATCH /api/setup': ['WhatsApp/payment keys changed', 'security'], 'POST /api/backup-key': ['Backup key changed', 'security'],
  'POST /api/2fa/enable': ['2-step login turned on', 'security'], 'POST /api/2fa/disable': ['2-step login turned off', 'security'],
  'PATCH /api/books/settings': ['Books settings changed', 'setup'], 'POST /api/customers/import': ['Customers imported', 'customer'],
  'POST /api/issues/:id': ['Customer issue updated', 'customer'],
  'POST /api/public/book': ['Pickup booked by customer', 'customer'], 'POST /api/my/book': ['Pickup booked by customer', 'customer'],
  'PATCH /api/my/profile': ['Customer changed profile', 'customer'], 'POST /api/my/delete': ['Customer deleted account', 'security'],
  'POST /api/my/feedback': ['Customer rated an order', 'customer'], 'POST /api/my/issues': ['Customer reported a problem', 'customer'],
  'GET /api/export/backup.json': ['Full backup downloaded', 'security'], 'GET /api/export/:type': ['Data exported', 'security'],
  'GET /api/books/tally.xml': ['Tally export downloaded', 'security'], 'GET /api/books/gst.csv': ['GST export downloaded', 'security'],
};
const SKIP_AUDIT = /^\/api\/(login|logout|branch|my\/otp|my\/verify|my\/login|my\/logout|my\/email|client-error|razorpay\/webhook|2fa\/setup|setup\/(whatsapp|razorpay|email)\/test)/;
const pickOrder = (o) => o && ({ orderNo: o.orderNo, status: o.status, stage: o.stage, shelf: o.shelf, worker: o.worker?.name,
  items: (o.items || []).map((i) => `${i.qty}× ${i.name} ${rupees(i.linePaise)}${i.deliveredQty ? ` (${i.deliveredQty} given)` : ''}`),
  discountPaise: o.discountPaise || 0, totalPaise: o.totalPaise, paidPaise: o.paidPaise, balancePaise: o.balancePaise,
  payments: (o.payments || []).map((p) => `${p.receiptNo || '—'} ${rupees(p.amountPaise)} ${p.mode}`), cancelReason: o.cancelReason });
const PICK = {
  orders: [Order, pickOrder],
  staff: [User, (u) => u && ({ name: u.name, role: u.role, active: u.active, canDiscount: u.canDiscount, canEdit: u.canEdit, branch: u.branch })],
  prices: [Price, (p) => p && ({ group: p.group, name: p.name, pricePaise: p.pricePaise, days: p.days, active: p.active })],
  jobs: [Job, (j) => j && ({ jobNo: j.jobNo, type: j.type, status: j.status, slot: j.slot, assignedTo: j.assignedTo?.name })],
};
const changed = (a, b) => {
  if (!a || !b) return { before: a || undefined, after: b || undefined };
  const before = {}, after = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) { before[k] = a[k]; after[k] = b[k]; }
  }
  return { before, after };
};
app.use(wrap(async (req, res, next) => {
  const isExport = req.method === 'GET' && /^\/api\/(export\/|books\/(tally\.xml|gst\.csv))/.test(req.path);
  if (!req.path.startsWith('/api/') || (req.method === 'GET' && !isExport) || SKIP_AUDIT.test(req.path)) return next();
  if (isExport && req.query.preview) return next();
  const m = req.path.match(/^\/api\/(orders|staff|prices|jobs)\/([a-f0-9]{24})(?:\/|$)/);
  let before = null;
  if (m && PICK[m[1]]) before = PICK[m[1]][1](await PICK[m[1]][0].findById(m[2]).lean());
  let body;
  const branch = currentBranch(); // kept here: the entry is written after the answer has gone out
  const json = res.json.bind(res);
  res.json = (data) => { body = data; return json(data); };
  res.on('finish', () => {
    if (res.statusCode >= 400) return;
    const route = `${req.method} ${req.baseUrl || ''}${req.route?.path || req.path}`;
    const [label, kind] = ACTIONS[route] || [route, 'other'];
    const after = m && PICK[m[1]] && body && !Array.isArray(body) ? PICK[m[1]][1](body) : route === 'POST /api/orders' ? pickOrder(body) : undefined;
    const diff = before ? changed(before, after) : { after: after || (req.method === 'GET' ? undefined : redact(req.body)) };
    const lastPay = body?.payments?.at?.(-1);
    let summary = '';
    if (route === 'POST /api/orders/:id/payments' && lastPay) summary = `${rupees(lastPay.amountPaise)} ${lastPay.mode} · receipt ${lastPay.receiptNo}`;
    else if (route === 'POST /api/orders' && body) summary = `${rupees(body.totalPaise)} for ${body.customerName}${lastPay ? ` · paid ${rupees(lastPay.amountPaise)} ${lastPay.mode}, receipt ${lastPay.receiptNo}` : ''}`;
    else if (route === 'POST /api/golive/start') summary = `Cleared: ${body?.reason || 'nothing'}`;
    else if (route === 'POST /api/orders/:id/photos') summary = req.body?.note ? `Note: ${String(req.body.note).slice(0, 200)}` : 'No note';
    else if (route === 'DELETE /api/photos/:id') summary = body?.note ? `Its note was: ${body.note}` : 'It had no note';
    else if (req.body?.reason) summary = `Reason: ${String(req.body.reason).slice(0, 200)}`;
    else if (isExport) summary = req.originalUrl.slice(0, 200);
    const by = req.user ? { id: req.user._id, name: req.user.name, role: req.user.role }
      : req.byKey ? { name: 'nightly backup job', role: 'system' } : req.customer ? { name: `customer ${req.customer}`, role: 'customer' } : req.account ? { name: `customer ${req.account.email}`, role: 'customer' } : { name: 'public', role: 'public' };
    audit({ action: label, kind, by, branch, ip: req.ip, ref: body?.orderNo || body?.jobNo || body?.no || before?.orderNo || before?.jobNo || before?.name || '', summary, ...diff });
  });
  next();
}));

const origin = (req) => `${req.protocol}://${req.get('host')}`;
const oid = (v, what = 'Order') => {
  if (!mongoose.isValidObjectId(v)) throw new InputError(`${what} not found`);
  return v;
};
const text = (v, max, label, required = false) => {
  const s = String(v ?? '').trim();
  if (required && !s) throw new InputError(`Enter ${label}`);
  if (s.length > max) throw new InputError(`${label[0].toUpperCase() + label.slice(1)} is too long`);
  return s;
};
const mapsLink = (address) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;

function view(o, req) {
  const billUrl = `${origin(req)}/b/${o.token}`;
  const { token, __v, ...rest } = o;
  const last = o.payments?.[o.payments.length - 1];
  return {
    ...rest,
    branch: branchOf(o),
    grossPaise: o.grossPaise ?? o.totalPaise,
    stage: o.stage || (o.status === 'received' ? 'received' : 'shelf'),
    billUrl,
    pdfUrl: `${billUrl}/pdf`,
    tagUrl: `/tag/${o._id}`,
    waBill: whatsappLink(o.customerPhone, billMessage(o, billUrl)),
    waReady: whatsappLink(o.customerPhone, readyMessage(o, billUrl)),
    waFeedback: o.status === 'delivered' ? whatsappLink(o.customerPhone, feedbackMessage(o, billUrl)) : null,
    waReceipt: last ? whatsappLink(o.customerPhone, receiptMessage(o, { ...last, receiptNo: last.receiptNo || '—' }, billUrl)) : null,
  };
}

// ---------- automatic WhatsApp messages (only when the WhatsApp API is set up and switched on) ----------
// `params` can be a function of the language, for messages that contain a date or a word like "washing".
const customerLang = async (phone) => (await Customer.findOne({ phone }).select('lang').lean())?.lang || 'en';
// Remembers a customer's language, and uses it on the orders and pickups they already have.
async function setCustomerLang(phone, lang) {
  if (!LANGS.includes(lang)) return;
  await Customer.updateOne({ phone }, { $set: { lang } }, { upsert: true });
  await inBranch(null, async () => { await Order.updateMany({ customerPhone: phone, lang: { $ne: lang } }, { $set: { lang } }, { timestamps: false }); }); // at every branch
}
// Every update goes out by WhatsApp (when connected) and by email (when connected and the customer gave one).
async function notify(kind, phone, params, ref, order) {
  const lang = kind === 'shop_alert' ? 'en' : await customerLang(phone);
  if (typeof params === 'function') params = params(lang);
  const [wa] = await Promise.all([
    notifyWhatsApp(kind, phone, params, ref, lang),
    kind === 'shop_alert' ? null : notifyEmail(kind, phone, params, ref, lang, order).catch((e) => console.error('email:', e.message)),
  ]);
  return wa;
}
async function withRetry(send, waits) {
  let r = await send();
  for (const wait of waits) {
    if (r.ok || !r.retry) break;
    await new Promise((ok) => setTimeout(ok, process.env.APP_ENV === 'test' ? 50 : wait));
    r = await send();
    if (r.ok) r.retried = true;
  }
  return r;
}
async function notifyWhatsApp(kind, phone, params, ref, lang) {
  const s = await shop();
  if (!integrations().whatsapp || s.autoWhatsApp === false) return null;
  // A message that failed because of the network or a busy WhatsApp server is tried again after 20 s and 2 min.
  // Messages WhatsApp refused (wrong number, template problem) are not retried. Login codes are never retried late.
  const r = await withRetry(() => sendWhatsApp(phone, kind, params, fetch, lang), kind === 'otp' ? [] : [20_000, 120_000]);
  await Notice.create({ kind, phone, ref, ok: r.ok, error: r.error || (r.retried ? 'sent on retry' : r.fellBack ? 'sent in English: the Tamil template is not approved yet' : undefined) }).catch(() => {});
  if (!r.ok) console.error(`WhatsApp ${kind} to ${phone} failed: ${r.error}`);
  return r;
}
async function notifyEmail(kind, phone, params, ref, lang, order) {
  if (!emailOn()) return null;
  const c = await Customer.findOne({ phone }).select('email emailUpdates name').lean();
  if (!c?.email || c.emailUpdates === false) return null;
  const s = await shopOnPaper();
  const m = updateEmail(kind, params, ref, { lang, shop: s, order });
  // The bill itself travels with the first email, so the customer keeps it even without the link.
  const attachments = kind === 'order_received' && order ? [{ name: `${order.orderNo}.pdf`, content: await invoiceBuffer(order) }] : [];
  const r = await withRetry(() => sendEmail({ to: c.email, name: c.name, ...m, attachments, shopName: s.shopName }), [20_000, 120_000]);
  await Notice.create({ kind, channel: 'email', to: c.email, phone, ref, ok: r.ok, error: r.error || (r.retried ? 'sent on retry' : undefined) }).catch(() => {});
  if (!r.ok) console.error(`Email ${kind} for ${ref} failed: ${r.error}`);
  return r;
}
async function invoiceShop() {
  const lg = await Settings.findById('shop').select('+logo logoType').lean();
  const sh = await shopOnPaper();
  return { ...sh, logo: lg?.logo ? Buffer.from(lg.logo.buffer || lg.logo) : isWashbae(sh) ? readFileSync(DEFAULT_LOGO) : null };
}
async function invoiceBuffer(o) {
  const out = new PassThrough();
  const chunks = [];
  out.on('data', (c) => chunks.push(c));
  const done = new Promise((ok, no) => { out.on('end', ok); out.on('error', no); });
  writeInvoicePdf({ ...o, grossPaise: o.grossPaise ?? o.totalPaise }, await invoiceShop(), out);
  await done;
  return Buffer.concat(chunks);
}
const later = (fn) => setImmediate(() => Promise.resolve().then(fn).catch((e) => console.error('notify:', e.message)));
const billLink = (req, o) => `${origin(req)}/b/${o.token}`;
const msg = {
  received: (req, o) => notify('order_received', o.customerPhone, (l) => [o.customerName, o.orderNo, rupees(o.totalPaise), formatDate(o.dueDate, l), billLink(req, o)], o.orderNo, o),
  processing: (req, o, stageName) => notify('processing', o.customerPhone, (l) => [o.customerName, o.orderNo, l === 'ta' ? tr('ta', stageName) : stageName.toLowerCase()], o.orderNo),
  ready: (req, o) => notify('order_ready', o.customerPhone, [o.customerName, o.orderNo, rupees(o.balancePaise), billLink(req, o)], o.orderNo),
  outForDelivery: (o, by) => notify('out_for_delivery', o.customerPhone, (l) => [o.customerName, o.orderNo, by || tr(l, 'our delivery staff')], o.orderNo),
  receipt: (req, o, p) => notify('payment_receipt', o.customerPhone, [o.customerName, rupees(p.amountPaise), o.orderNo, p.receiptNo, rupees(o.balancePaise)], p.receiptNo),
  feedback: (req, o) => notify('feedback_request', o.customerPhone, [o.customerName, o.orderNo, billLink(req, o)], o.orderNo),
  pickup: (j) => notify('pickup_confirmed', j.customerPhone, (l) => [j.customerName, j.jobNo, j.slot ? dateText(l, j.slot) : tr(l, 'the earliest slot')], j.jobNo),
  delayed: (o) => notify('order_delayed', o.customerPhone, [o.customerName, o.orderNo], o.orderNo),
  // Alert to the shop's own numbers (Shop settings → Alert numbers)
  shop: async (what, ref, name, phone, detail) => {
    const s = await shopOnPaper();
    if (s.branch && s.branch !== HOME) detail = `${s.branchName} · ${detail}`;
    if (s.alertEmail && emailOn()) {
      const r = await sendEmail({ to: s.alertEmail, ...updateEmail('shop_alert', [what, ref, name, phone, detail], `${what} ${ref}`, { shop: s }), shopName: s.shopName });
      await Notice.create({ kind: 'shop_alert', channel: 'email', to: s.alertEmail, phone, ref, ok: r.ok, error: r.error }).catch(() => {});
    }
    for (const to of s.alertPhones || []) await notify('shop_alert', to, [what, ref, name, phone, detail], ref);
  },
};

app.get('/healthz', wrap(async (req, res) => {
  let db = mongoose.connection.readyState === 1;
  if (db) { try { await mongoose.connection.db.admin().ping(); } catch { db = false; } }
  res.status(db ? 200 : 503).json({ ok: db, version: String(process.env.RENDER_GIT_COMMIT || 'dev').slice(0, 7), uptimeMin: Math.round(process.uptime() / 60) });
}));

// ---------- session ----------
const publicShop = (s) => ({
  branch: s.branch || null, branchName: s.branchName || '', place: s.place || s.address,
  shopName: s.shopName, address: s.address, phone: s.phone, upiId: s.upiId, gstin: s.gstin,
  gstRate: s.gstRate, gstInclusive: s.gstInclusive, billFooter: s.billFooter, machines: s.machines || [],
  autoWhatsApp: s.autoWhatsApp !== false, integrations: integrations(), alertPhones: s.alertPhones || [], alertEmail: s.alertEmail || '',
  staging: process.env.APP_ENV === 'staging', // the test copy shows a warning bar
  hours: s.hours || '', logoV: s.logoAt ? new Date(s.logoAt).getTime() : 0,
  racks: { labels: s.racks?.labels || [], perRack: s.racks?.perRack || 3 },
});
const BRANCH_COOKIE = { ...COOKIE, maxAge: 365 * 24 * 3600 * 1000 };
/** The branch to open: the one picked on the login page, if this person works there. Null = they do not. */
function loginBranch(req, u) {
  const want = String(req.body?.branch || '');
  const allowed = allowedBranches(u);
  if (want === 'all' && u.role === 'owner') return 'all';
  if (isBranch(want)) return allowed.includes(want) ? want : null;
  return allowed.includes(req.cookies.br) ? req.cookies.br : allowed[0];
}
app.post('/api/login', rateLimit({ windowMs: 15 * 60 * 1000, limit: lim(10), standardHeaders: true, legacyHeaders: false }), wrap(async (req, res) => {
  const pin = String(req.body?.pin || '').trim();
  const u = pin && pin.length <= 20 ? await User.findOne({ pinKey: pinKey(pin), active: true }).lean() : null;
  const who = (x) => ({ id: x._id, name: x.name, role: x.role });
  if (!u) {
    audit({ action: 'Staff login failed (wrong PIN)', kind: 'security', ip: req.ip, ok: false, summary: String(req.get('user-agent') || '').slice(0, 120) });
    return res.status(401).json({ error: 'Wrong PIN' });
  }
  const branch = loginBranch(req, u);
  if (!branch) {
    audit({ action: 'Staff login refused (other branch)', kind: 'security', by: who(u), ip: req.ip, ok: false, summary: `Asked for ${branchName(req.body.branch)}` });
    return res.status(403).json({ error: `Your PIN is for the ${branchName(allowedBranches(u)[0])} branch. Choose ${branchName(allowedBranches(u)[0])} and try again.` });
  }
  if (u.totpOn && process.env.DISABLE_2FA !== '1') {
    audit({ action: 'Staff PIN accepted, waiting for 2-step code', kind: 'security', by: who(u), ip: req.ip });
    // PIN is right; the authenticator code comes next. The ticket is valid for 5 minutes.
    const exp = Date.now() + 5 * 60000;
    return res.json({ need2fa: true, ticket: `${u._id}.${exp}.${hmac(`2fa|${u._id}|${exp}`)}` });
  }
  res.cookie('br', branch, BRANCH_COOKIE);
  audit({ action: 'Staff logged in', kind: 'security', by: who(u), branch: isBranch(branch) ? branch : undefined, ip: req.ip, summary: String(req.get('user-agent') || '').slice(0, 120) });
  res.cookie('wb', sign(u), COOKIE).json({ role: u.role });
}));
const sha = (v) => createHash('sha256').update(String(v)).digest('hex');
app.post('/api/login/2fa', rateLimit({ windowMs: 15 * 60 * 1000, limit: lim(10), standardHeaders: true, legacyHeaders: false }), wrap(async (req, res) => {
  const [id, exp, sig] = String(req.body?.ticket || '').split('.');
  if (!id || !exp || Number(exp) < Date.now() || !same(sig || '', hmac(`2fa|${id}|${exp}`)) || !mongoose.isValidObjectId(id)) {
    return res.status(401).json({ error: 'Took too long. Enter your PIN again.' });
  }
  const u = await User.findOne({ _id: id, active: true }).select('+totpSecret +totpLastStep +backupCodes').lean();
  if (!u?.totpOn) return res.status(401).json({ error: 'Enter your PIN again' });
  const code = String(req.body?.code || '').trim().toLowerCase();
  const step = verifyTotp(u.totpSecret, code, { notBefore: u.totpLastStep ?? -1 });
  if (step !== null) await User.updateOne({ _id: u._id }, { $set: { totpLastStep: step } });
  else if (/^[0-9a-f]{4}-?[0-9a-f]{4}$/.test(code) && (u.backupCodes || []).includes(sha(code.replace('-', '').replace(/^(.{4})/, '$1-')))) {
    await User.updateOne({ _id: u._id }, { $pull: { backupCodes: sha(code.replace('-', '').replace(/^(.{4})/, '$1-')) } });
  } else {
    audit({ action: 'Staff 2-step code wrong', kind: 'security', by: { id: u._id, name: u.name, role: u.role }, ip: req.ip, ok: false });
    return res.status(401).json({ error: 'Wrong code. Use the 6-digit code from your authenticator app.' });
  }
  const branch = loginBranch(req, u) || allowedBranches(u)[0];
  res.cookie('br', branch, BRANCH_COOKIE);
  audit({ action: step !== null ? 'Staff logged in (2-step)' : 'Staff logged in with a backup code', kind: 'security', branch: isBranch(branch) ? branch : undefined, by: { id: u._id, name: u.name, role: u.role }, ip: req.ip });
  res.cookie('wb', sign(u), COOKIE).json({ role: u.role });
}));
// Set up, confirm and turn off two-step login for yourself.
app.post('/api/2fa/setup', needLogin, wrap(async (req, res) => {
  if (req.user.role !== 'owner') throw new InputError('Two-step login is for the owner account');
  const secret = newSecret();
  await User.updateOne({ _id: req.user._id }, { $set: { totpPending: secret } });
  const url = otpauthUrl(secret, req.user.name, (await shop()).shopName || 'Washbae');
  res.json({ secret, qr: await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }) });
}));
app.post('/api/2fa/enable', needLogin, wrap(async (req, res) => {
  const u = await User.findById(req.user._id).select('+totpPending').lean();
  if (!u?.totpPending) throw new InputError('Start the setup again');
  const step = verifyTotp(u.totpPending, req.body?.code);
  if (step === null) throw new InputError('That code is not right. Check the phone time is automatic and try the newest code.');
  const codes = newBackupCodes();
  await User.updateOne({ _id: u._id }, { $set: { totpOn: true, totpSecret: u.totpPending, totpLastStep: step, backupCodes: codes.map(sha) }, $unset: { totpPending: 1 } });
  res.json({ backupCodes: codes });
}));
app.post('/api/2fa/disable', needLogin, wrap(async (req, res) => {
  const u = await User.findById(req.user._id).select('+totpSecret +totpLastStep').lean();
  if (!u?.totpOn) return res.json({ ok: true });
  if (verifyTotp(u.totpSecret, req.body?.code, { notBefore: u.totpLastStep ?? -1 }) === null) throw new InputError('Wrong code');
  await User.updateOne({ _id: u._id }, { $set: { totpOn: false }, $unset: { totpSecret: 1, totpLastStep: 1, backupCodes: 1, totpPending: 1 } });
  res.json({ ok: true });
}));
app.post('/api/logout', (req, res) => {
  if (req.user) audit({ action: 'Staff logged out', kind: 'security', by: { id: req.user._id, name: req.user.name, role: req.user.role }, ip: req.ip });
  res.clearCookie('wb', COOKIE).json({ ok: true });
});
// The branch on screen, for people who work in more than one.
app.post('/api/branch', needLogin, (req, res) => {
  const b = String(req.body?.branch || '');
  if (!allowedBranches(req.user).includes(b) && !(b === 'all' && req.user.role === 'owner')) throw new InputError('Your login does not cover that branch');
  res.cookie('br', b, BRANCH_COOKIE).json({ branch: b });
});
app.get('/api/session', wrap(async (req, res) => {
  const u = req.user;
  res.json({
    branches: BRANCHES.map(({ code, name, bill }) => ({ code, name, bill })),
    branch: u ? req.branch : null,
    allowed: u ? [...allowedBranches(u), ...(u.role === 'owner' ? ['all'] : [])] : [],
    user: u ? { id: u._id, name: u.name, role: u.role, canDiscount: u.role === 'owner' || u.canDiscount, canEdit: u.role === 'owner' || Boolean(u.canEdit), twoStep: Boolean(u.totpOn) } : null,
    role: u?.role || null,
    shop: publicShop(await shop()),
  });
}));

// ---------- shop settings ----------
app.get('/api/settings', needLogin, wrap(async (req, res) => res.json(publicShop(await shop()))));
app.patch('/api/settings', needLogin, needOwner, wrap(async (req, res) => {
  const b = req.body || {};
  const set = {};
  if (b.shopName !== undefined) set.shopName = text(b.shopName, 60, 'the shop name', true);
  if (b.address !== undefined) set.address = text(b.address, 200, 'address');
  if (b.phone !== undefined) set.phone = text(b.phone, 20, 'phone');
  if (b.billFooter !== undefined) set.billFooter = text(b.billFooter, 200, 'bill footer');
  if (b.upiId !== undefined) {
    const u = text(b.upiId, 60, 'UPI ID');
    if (u && !/^[\w.-]+@[\w.-]+$/.test(u)) throw new InputError('UPI ID looks wrong (example: washbae@okaxis)');
    set.upiId = u;
  }
  if (b.gstin !== undefined) {
    const g = text(b.gstin, 15, 'GSTIN').toUpperCase();
    if (g && !/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/.test(g)) throw new InputError('GSTIN should be 15 characters, like 33ABCDE1234F1Z5');
    set.gstin = g;
  }
  if (b.gstRate !== undefined) {
    const r = Number(b.gstRate);
    if (![0, 5, 12, 18].includes(r)) throw new InputError('GST rate must be 0, 5, 12 or 18');
    set.gstRate = r;
  }
  if (b.gstInclusive !== undefined) set.gstInclusive = Boolean(b.gstInclusive);
  if (b.autoWhatsApp !== undefined) set.autoWhatsApp = Boolean(b.autoWhatsApp);
  if (b.alertPhones !== undefined) {
    const list = (Array.isArray(b.alertPhones) ? b.alertPhones : String(b.alertPhones).split(',')).map((x) => String(x).trim()).filter(Boolean);
    if (list.length > 3) throw new InputError('Up to 3 alert numbers');
    set.alertPhones = [...new Set(list.map((x) => normalizePhone(x)))];
  }
  if (b.alertEmail !== undefined) set.alertEmail = String(b.alertEmail).trim() ? normalizeEmail(b.alertEmail) : '';
  if (b.machines !== undefined) {
    const list = (Array.isArray(b.machines) ? b.machines : String(b.machines).split(',')).map((m) => text(m, 30, 'machine name')).filter(Boolean);
    if (list.length > 20) throw new InputError('Up to 20 machines');
    set.machines = [...new Set(list)];
  }
  if (b.hours !== undefined) set.hours = text(b.hours, 120, 'opening hours');
  if (b.racks !== undefined) set['racks.labels'] = expandRacks(b.racks);
  if (b.perRack !== undefined) {
    const n = Number(b.perRack);
    if (!Number.isInteger(n) || n < 1 || n > 50) throw new InputError('Orders per rack should be 1 to 50');
    set['racks.perRack'] = n;
  }
  // Address, phone, UPI, racks and alerts belong to the branch on screen; name, GST and messages to the whole shop.
  const own = {}, shared = {};
  for (const [k, v] of Object.entries(set)) (k.split('.')[0] in BRANCH_FIELDS ? own : shared)[k] = v;
  if (Object.keys(own).length) await Settings.updateOne({ _id: settingsId(needBranch()) }, { $set: own }, { upsert: true, setDefaultsOnInsert: false });
  if (Object.keys(shared).length) await Settings.updateOne({ _id: 'shop' }, { $set: shared });
  resetShop();
  res.json(publicShop(await shop()));
}));
// Shop logo: a small PNG or JPEG (the app shrinks it before upload).
app.post('/api/settings/logo', needLogin, needOwner, wrap(async (req, res) => {
  const m = String(req.body?.image || '').match(/^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw new InputError('Choose a PNG or JPG image');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 200 * 1024) throw new InputError('The logo is too big (keep it under 200 KB)');
  await Settings.updateOne({ _id: 'shop' }, { $set: { logo: buf, logoType: m[1], logoAt: new Date() } });
  resetShop();
  res.json(publicShop(await shop()));
}));
app.delete('/api/settings/logo', needLogin, needOwner, wrap(async (req, res) => {
  await Settings.updateOne({ _id: 'shop' }, { $unset: { logo: 1, logoType: 1, logoAt: 1 } });
  resetShop();
  res.json(publicShop(await shop()));
}));
app.get('/logo', wrap(async (req, res) => {
  const s = await Settings.findById('shop').select('+logo logoType logoAt').lean();
  if (!s?.logo) return isWashbae(await shop()) ? res.set('Cache-Control', 'public, max-age=86400').sendFile(DEFAULT_LOGO) : res.status(404).end();
  res.set({ 'Content-Type': s.logoType || 'image/png', 'Cache-Control': 'public, max-age=86400' }).send(Buffer.from(s.logo.buffer || s.logo));
}));

// ---------- staff (owner manages) ----------
const validPin = (p) => {
  const s = String(p ?? '').trim();
  if (!/^\d{4,8}$/.test(s)) throw new InputError('PIN must be 4 to 8 digits');
  return s;
};
const staffView = (u) => ({ _id: u._id, name: u.name, role: u.role, canDiscount: u.canDiscount, canEdit: Boolean(u.canEdit), active: u.active, builtIn: u.builtIn, branch: u.role === 'owner' || u.branch === 'both' ? 'both' : allowedBranches(u)[0] });
const staffBranch = (v) => { if (!isBranch(v) && v !== 'both') throw new InputError('Choose the branch they work in'); return v; };
const worksHere = (u) => !currentBranch() || allowedBranches(u).includes(currentBranch());
app.get('/api/staff', needLogin, needOwner, wrap(async (req, res) => {
  res.json((await User.find().sort({ role: 1, name: 1 }).lean()).map(staffView));
}));
app.post('/api/staff', needLogin, needOwner, wrap(async (req, res) => {
  const name = text(req.body?.name, 40, 'a name', true);
  const pin = validPin(req.body?.pin);
  if (await User.exists({ pinKey: pinKey(pin) })) throw new InputError('That PIN is already used. Pick another.');
  const u = await User.create({ name, pinKey: pinKey(pin), role: 'staff', branch: staffBranch(req.body?.branch || needBranch()), canDiscount: Boolean(req.body?.canDiscount), canEdit: Boolean(req.body?.canEdit) });
  res.status(201).json(staffView(u));
}));
app.patch('/api/staff/:id', needLogin, needOwner, wrap(async (req, res) => {
  const u = await User.findById(oid(req.params.id, 'Staff member'));
  if (!u) throw new InputError('Staff member not found');
  const b = req.body || {};
  if (b.name !== undefined) u.name = text(b.name, 40, 'a name', true);
  if (b.canDiscount !== undefined) u.canDiscount = Boolean(b.canDiscount);
  if (b.canEdit !== undefined) u.canEdit = Boolean(b.canEdit);
  if (b.branch !== undefined && u.role !== 'owner') u.branch = staffBranch(b.branch);
  if (b.active !== undefined) {
    if (u.role === 'owner' && !b.active) throw new InputError("The owner account can't be switched off");
    u.active = Boolean(b.active);
  }
  if (b.pin !== undefined) {
    if (u.builtIn) throw new InputError('This PIN is set in Render (OWNER_PIN / STAFF_PIN)');
    const pin = validPin(b.pin);
    const other = await User.findOne({ pinKey: pinKey(pin) }).lean();
    if (other && String(other._id) !== String(u._id)) throw new InputError('That PIN is already used. Pick another.');
    u.pinKey = pinKey(pin);
  }
  await u.save();
  res.json(staffView(u));
}));

// ---------- price list ----------
app.get('/api/prices', needLogin, wrap(async (req, res) => {
  const filter = req.user.role === 'owner' && req.query.all ? {} : { active: true };
  res.json(await Price.find(filter).sort({ sort: 1, group: 1, name: 1 }).lean());
}));
function priceFields(b, partial) {
  const out = {};
  for (const k of ['group', 'name']) {
    if (b[k] === undefined && partial) continue;
    out[k] = text(b[k], 40, k === 'group' ? 'a service name' : 'an item name', true);
  }
  if (b.price !== undefined || !partial) {
    const s = String(b.price ?? '').trim();
    out.pricePaise = s === '0' ? 0 : parseRupees(s);
  }
  if (b.days !== undefined || !partial) {
    const d = Number(b.days);
    if (!Number.isInteger(d) || d < 0 || d > 30) throw new InputError('Days must be 0 to 30');
    out.days = d;
  }
  if (b.active !== undefined) out.active = Boolean(b.active);
  return out;
}
app.post('/api/prices', needLogin, needOwner, wrap(async (req, res) => {
  res.status(201).json(await Price.create({ ...priceFields(req.body || {}, false), sort: Date.now() % 1e9 }));
}));
app.post('/api/prices/copy', needLogin, needOwner, wrap(async (req, res) => {
  const to = needBranch();
  const from = String(req.body?.from || '');
  if (!isBranch(from) || from === to) throw new InputError('Choose the other branch');
  const changed = await inBranch(null, () => copyPrices(from, to));
  res.json({ changed, no: `${branchName(from)} to ${branchName(to)}` });
}));
app.patch('/api/prices/:id', needLogin, needOwner, wrap(async (req, res) => {
  const p = await Price.findByIdAndUpdate(oid(req.params.id, 'Item'), priceFields(req.body || {}, true), { new: true, runValidators: true });
  if (!p) throw new InputError('Item not found');
  res.json(p);
}));

// ---------- customers (built from orders, by phone) ----------
app.get('/api/customers/lookup', needLogin, wrap(async (req, res) => {
  let phone;
  try { phone = normalizePhone(req.query.phone); } catch { return res.json(null); }
  const last = await Order.findOne({ customerPhone: phone }).sort({ createdAt: -1 }).select('customerName address').lean();
  const job = last ? null : await Job.findOne({ customerPhone: phone }).sort({ createdAt: -1 }).select('customerName address').lean();
  const src = last || job;
  const c = await Customer.findOne({ phone }).select('name addresses lang email').lean(); // also imported or app-only customers
  // Email logins that say this is their number but have not proved it. Staff can confirm it with the customer standing here.
  const claims = (await Account.find({ claimPhone: phone, phone: null }).sort({ updatedAt: -1 }).limit(3).select('email name').lean()).map((a) => ({ id: a._id, email: a.email, name: a.name }));
  const extra = { email: c?.email || '', claims };
  if (src) return res.json({ name: src.customerName, address: src.address || '', lang: c?.lang || '', ...extra });
  if (c?.name) return res.json({ name: c.name, address: c.addresses?.[0] || '', lang: c.lang || '', ...extra });
  res.json(claims.length ? { name: '', address: '', lang: '', ...extra } : null);
}));
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
app.get('/api/customers', needLogin, wrap(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 40);
  const match = { status: { $ne: 'cancelled' } };
  if (q) match.$or = [{ customerName: new RegExp(escRe(q), 'i') }, { customerPhone: new RegExp(escRe(q)) }];
  res.json(await Order.aggregate([
    { $match: match }, { $sort: { createdAt: -1 } },
    { $group: { _id: '$customerPhone', name: { $first: '$customerName' }, orders: { $sum: 1 }, billedPaise: { $sum: '$totalPaise' }, duePaise: { $sum: '$balancePaise' }, lastAt: { $first: '$createdAt' } } },
    { $sort: { lastAt: -1 } }, { $limit: 200 },
  ]).then(async (rows) => {
    const prof = new Map((await Customer.find({ phone: { $in: rows.map((r) => r._id) } }).select('phone promos lastLoginAt').lean()).map((c) => [c.phone, c]));
    return rows.map((r) => ({ ...r, promos: prof.get(r._id)?.promos !== false, portal: !!prof.get(r._id)?.lastLoginAt }));
  }));
}));
app.get('/api/customers/:phone', needLogin, wrap(async (req, res) => {
  const phone = normalizePhone(req.params.phone);
  const [c, orders] = await Promise.all([
    Customer.findOne({ phone }).lean(),
    Order.find({ customerPhone: phone }).sort({ createdAt: -1 }).limit(100).select('orderNo customerName createdAt status totalPaise balancePaise feedback items.qty').lean(),
  ]);
  if (!c && !orders.length) throw new InputError('Customer not found');
  const live = orders.filter((o) => o.status !== 'cancelled');
  const rated = orders.filter((o) => o.feedback?.rating);
  res.json({
    phone, name: c?.name || orders[0]?.customerName, addresses: c?.addresses || [], promos: c?.promos !== false, portal: !!c?.lastLoginAt, lang: c?.lang || 'en', email: c?.email || '', emailUpdates: c?.emailUpdates !== false,
    logins: (await Account.find({ phone }).select('email google').lean()).map((a) => ({ email: a.email, google: a.google })),
    since: orders[orders.length - 1]?.createdAt || c?.createdAt, orders,
    billedPaise: live.reduce((n, o) => n + o.totalPaise, 0), duePaise: live.reduce((n, o) => n + o.balancePaise, 0),
    rating: rated.length ? rated.reduce((n, o) => n + o.feedback.rating, 0) / rated.length : null,
  });
}));

app.patch('/api/customers/:phone', needLogin, wrap(async (req, res) => {
  const phone = normalizePhone(req.params.phone);
  const b = req.body || {};
  if (b.lang === undefined && b.email === undefined) throw new InputError('Nothing to change');
  if (b.lang !== undefined && !LANGS.includes(b.lang)) throw new InputError('Choose English or Tamil');
  const email = b.email === undefined ? undefined : String(b.email).trim() ? normalizeEmail(b.email) : '';
  if (!(await Customer.exists({ phone })) && !(await Order.exists({ customerPhone: phone }))) throw new InputError('Customer not found');
  if (b.lang) await setCustomerLang(phone, b.lang);
  if (email !== undefined) await setCustomerEmail(phone, email);
  res.json({ ok: true, lang: b.lang, email });
}));

// The address staff type is the one updates go to. If that person already has an email login, it opens this number's bills.
async function setCustomerEmail(phone, email) {
  await Customer.updateOne({ phone }, { $set: { email } }, { upsert: true });
  if (email) await Account.updateOne({ email, phone: null }, { $set: { phone }, $unset: { claimPhone: 1 } });
}
async function linkAccount(accountId, phone) {
  const a = await Account.findOneAndUpdate({ _id: accountId, phone: null }, { $set: { phone }, $unset: { claimPhone: 1 } }, { new: true, lean: true });
  if (!a) return null;
  await Customer.updateOne({ phone }, { $setOnInsert: { name: a.name } }, { upsert: true });
  await Customer.updateOne({ phone, email: { $in: ['', null] } }, { $set: { email: a.email } });
  audit({ action: 'Customer email login linked', kind: 'security', by: { name: 'system', role: 'system' }, ref: phone, summary: a.email });
  return a;
}

// ---------- orders ----------
app.post('/api/orders', needLogin, wrap(async (req, res) => {
  const b = req.body || {};
  const s = await shop();
  // Bills made offline are sent again until the server answers; the same clientId always gives back the same bill.
  const clientId = /^[A-Za-z0-9-]{8,64}$/.test(String(b.clientId || '')) ? String(b.clientId) : undefined;
  if (clientId) {
    const dup = await Order.findOne({ clientId }).lean();
    if (dup) return res.status(200).json(view(dup, req));
  }
  // When the bill was really made (offline bills sync later). Only the last 3 days are accepted.
  let billedAt = new Date();
  const off = b.offlineAt ? new Date(b.offlineAt) : null;
  if (off && !Number.isNaN(off.getTime()) && off < new Date(Date.now() - 60000) && off > new Date(Date.now() - 3 * 86400000)) billedAt = off;
  const customerName = text(b.customerName, 60, 'the customer name', true);
  const customerPhone = normalizePhone(b.customerPhone);
  const list = (await Price.find({ active: true }).lean()).map((p) => ({ ...p, code: String(p._id) }));
  const { items, totalPaise: grossPaise, days } = priceItems(b.items, list);
  items.forEach((it) => { it.service = list.find((p) => p.code === it.code)?.group; });

  let discountPaise = 0;
  if (String(b.discount ?? '').trim() !== '' && !isZero(b.discount)) {
    if (!(req.user.role === 'owner' || req.user.canDiscount)) throw new InputError('You are not allowed to give discounts');
    discountPaise = parseRupees(b.discount);
  }
  const t = computeTotals(grossPaise, discountPaise, s.gstRate || 0, s.gstInclusive !== false);

  const payments = [];
  if (b.payment && String(b.payment.amount ?? '').trim() !== '' && !isZero(b.payment.amount)) {
    const amountPaise = parseRupees(b.payment.amount);
    if (amountPaise > t.totalPaise) throw new InputError('Advance is more than the bill total');
    if (!['cash', 'upi', 'card'].includes(b.payment.mode)) throw new InputError('Choose cash, UPI or card');
    payments.push({ receiptNo: await nextReceiptNo(), amountPaise, mode: b.payment.mode, at: billedAt, by: me(req) });
  }
  let job = null;
  if (b.jobId) {
    job = await Job.findOne({ _id: oid(b.jobId, 'Pickup'), type: 'pickup', status: { $in: ['open', 'assigned'] } });
    if (!job) throw new InputError('That pickup is already closed');
  }
  const paidPaise = payments.reduce((n, p) => n + p.amountPaise, 0);
  const customerGstin = checkGstin(b.customerGstin, 'Customer GSTIN') || undefined;
  const address = text(b.address || job?.address, 200, 'address');
  const notes = text(b.notes, 300, 'garment notes');
  // The language picked on the bill, else what this customer used before.
  if (LANGS.includes(b.lang)) await setCustomerLang(customerPhone, b.lang);
  const lang = LANGS.includes(b.lang) ? b.lang : await customerLang(customerPhone);
  const customerEmail = String(b.customerEmail || '').trim() ? normalizeEmail(b.customerEmail) : '';
  const firstBill = job?.account ? !(await inBranch(null, async () => Order.exists({ customerPhone }))) : false; // at any branch: this decides who may see the bills
  const { seq, orderNo } = await nextOrderNo();
  let order;
  try {
    order = await Order.create({
      orderNo, seq, clientId, lang, customerName, customerPhone, customerGstin, items, ...t, gstin: t.gstPaise > 0 ? s.gstin : '',
      paidPaise, balancePaise: t.totalPaise - paidPaise, payments,
      status: 'received', stage: 'received', history: [{ status: 'received', by: me(req), at: billedAt, ...(billedAt < new Date(Date.now() - 60000) ? { note: 'Billed offline' } : {}) }],
      address, notes, verified: Boolean(b.verified),
      dueDate: dueDate(billedAt, days), token: randomBytes(16).toString('base64url'), createdBy: me(req),
    });
  } catch (e) {
    // Two copies of the same offline bill arrived together: return the one that won.
    if (e?.code === 11000 && clientId) {
      const dup = await Order.findOne({ clientId }).lean();
      if (dup) return res.status(200).json(view(dup, req));
    }
    throw e;
  }
  if (billedAt < new Date(Date.now() - 60000)) {
    await Order.collection.updateOne({ _id: order._id }, { $set: { createdAt: billedAt } });
    order.createdAt = billedAt;
  }
  await Customer.updateOne({ phone: customerPhone }, { $setOnInsert: { name: customerName, addresses: order.address ? [order.address] : [] } }, { upsert: true }).catch(() => {});
  await Customer.updateOne({ phone: customerPhone, name: '' }, { $set: { name: customerName, ...(order.address ? { addresses: [order.address] } : {}) } }).catch(() => {});
  if (customerEmail) await setCustomerEmail(customerPhone, customerEmail).catch(() => {});
  // Staff asked the customer at the counter, or this is the first bill for a pickup booked from that login.
  if (b.linkAccount && mongoose.isValidObjectId(b.linkAccount) && await Account.exists({ _id: b.linkAccount, claimPhone: customerPhone })) await linkAccount(b.linkAccount, customerPhone).catch(() => {});
  else if (firstBill && await Account.exists({ _id: job.account, claimPhone: customerPhone })) await linkAccount(job.account, customerPhone).catch(() => {});
  if (job) {
    await Job.updateOne({ _id: job._id }, {
      $set: { status: 'done', order: order._id, orderNo, ...(job.assignedTo?.id ? {} : { assignedTo: me(req) }) },
      $push: { history: { status: 'done', by: me(req), note: `Billed as ${orderNo}` } },
    });
  }
  const created = order.toObject();
  later(() => msg.received(req, created));
  later(() => msg.shop('order', created.orderNo, created.customerName, created.customerPhone,
    `${created.items.reduce((n, i) => n + i.qty, 0)} pcs · ${rupees(created.totalPaise)} · billed by ${created.createdBy?.name || 'staff'}`));
  res.status(201).json(view(created, req));
}));

app.get('/api/orders', needLogin, wrap(async (req, res) => {
  const filter = {};
  const v = req.query.view || 'active';
  if (v === 'active') filter.status = { $in: ['received', 'ready'] };
  else if (['received', 'ready', 'delivered', 'cancelled'].includes(v)) filter.status = v;
  else if (v === 'unpaid') Object.assign(filter, { balancePaise: { $gt: 0 }, status: { $ne: 'cancelled' } });
  const q = String(req.query.q || '').trim().slice(0, 40);
  if (q) {
    const rx = new RegExp(escRe(q), 'i');
    filter.$or = [{ orderNo: rx }, { customerName: rx }, { customerPhone: rx }];
  }
  res.json(await Order.find(filter).sort({ createdAt: -1 }).limit(100)
    .select('orderNo customerName customerPhone totalPaise balancePaise status stage shelf dueDate createdAt items.qty worker branch').lean());
}));

// ---------- garment photos ----------
const photosOf = (id) => GarmentPhoto.find({ order: id }).sort({ at: 1 }).select('note size by at expiresAt').lean();
app.post('/api/orders/:id/photos', needLogin, wrap(async (req, res) => {
  const b = req.body || {};
  const key = cleanClientId(b.key);
  if (!key) throw new InputError('Take the photo again');
  const o = await Order.findById(oid(req.params.id)).lean();
  if (!o) throw new InputError('Order not found');
  if (o.status === 'cancelled') throw new InputError('This bill is cancelled');
  const done = async () => res.status(201).json({ ...view(o, req), photos: await photosOf(o._id) });
  if (await GarmentPhoto.exists({ key })) return done(); // the phone sent it again after a dropped connection
  const m = String(b.image || '').match(/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/);
  const data = m && Buffer.from(m[1], 'base64');
  if (!data || data.length < 200 || data.readUInt16BE(0) !== 0xffd8) throw new InputError('That is not a photo. Take it again.');
  if (data.length > PHOTO_MAX_BYTES) throw new InputError('The photo is too big. Take it again.');
  if ((await GarmentPhoto.countDocuments({ order: o._id })) >= PHOTO_MAX_PER_ORDER) throw new InputError(`Up to ${PHOTO_MAX_PER_ORDER} photos per bill`);
  const [used] = await GarmentPhoto.aggregate([{ $group: { _id: null, n: { $sum: '$size' } } }]);
  if ((used?.n || 0) + data.length > PHOTO_STORE_MAX) {
    critical('photo storage full', 'Garment photos have used their share of the database. Move to a bigger database plan.');
    throw new InputError('Photo storage is full. Tell the owner. The bill itself is saved.');
  }
  // Delivered already: the shorter time applies from now.
  const days = o.status === 'delivered' ? 14 : 60;
  await GarmentPhoto.create({ key, order: o._id, orderNo: o.orderNo, note: text(b.note, 120, 'photo note'), data, size: data.length, by: me(req), expiresAt: new Date(Date.now() + days * 86400000) })
    .catch((e) => { if (e?.code !== 11000) throw e; });
  return done();
}));
const sendPhoto = (res, p) => res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=3600' }).send(Buffer.from(p.data.buffer || p.data));
app.get('/api/photos/:id', needLogin, wrap(async (req, res) => {
  const p = await GarmentPhoto.findById(oid(req.params.id, 'Photo')).select('+data').lean();
  if (!p || !(await Order.exists({ _id: p.order }))) return res.status(404).json({ error: 'This photo was deleted' }); // or it is the other branch's
  sendPhoto(res, p);
}));
// Owner only: photos are evidence, so counter staff can add them but not remove them.
app.delete('/api/photos/:id', needLogin, needOwner, wrap(async (req, res) => {
  const p = await GarmentPhoto.findByIdAndDelete(oid(req.params.id, 'Photo')).select('orderNo note').lean();
  if (!p) throw new InputError('This photo was already deleted');
  res.json({ ok: true, orderNo: p.orderNo, note: p.note });
}));

app.get('/api/orders/:id', needLogin, wrap(async (req, res) => {
  const o = await Order.findById(oid(req.params.id)).lean();
  if (!o) throw new InputError('Order not found');
  const [jobs, photos, messages, c] = await Promise.all([Job.find({ order: o._id }).sort({ createdAt: 1 }).lean(), photosOf(o._id), messagesOf(o), Customer.findOne({ phone: o.customerPhone }).select('email').lean()]);
  const at = await shop(branchOf(o)); // what a printed receipt says, also when the owner has every branch on screen
  res.json({ ...view(o, req), jobs, photos, messages, customerEmail: c?.email || '', shopAt: { place: at.place, phone: at.phone, hours: at.hours || '', billFooter: at.billFooter || '' } });
}));
const messagesOf = (o) => Notice.find({ ref: { $in: [o.orderNo, ...(o.payments || []).map((p) => p.receiptNo).filter(Boolean)] }, kind: { $ne: 'shop_alert' } }).sort({ at: 1 }).limit(40).select('kind channel to phone ok error at').lean();
// Sends the message that fits the order right now again: the bill, or "ready".
app.post('/api/orders/:id/resend', needLogin, wrap(async (req, res) => {
  const o = await Order.findById(oid(req.params.id)).lean();
  if (!o) throw new InputError('Order not found');
  if (o.status === 'cancelled') throw new InputError('This bill is cancelled');
  if (!integrations().whatsapp && !emailOn()) throw new InputError('Connect WhatsApp or email first (More → Connect apps)');
  const kind = o.status === 'ready' ? 'order_ready' : 'order_received';
  if (await Notice.exists({ ref: o.orderNo, kind, ok: true, at: { $gt: new Date(Date.now() - 60_000) } })) throw new InputError('It was sent less than a minute ago');
  await (o.status === 'ready' ? msg.ready(req, o) : msg.received(req, o));
  res.json({ orderNo: o.orderNo, messages: await messagesOf(o) });
}));

app.post('/api/orders/:id/payments', needLogin, wrap(async (req, res) => {
  const amountPaise = parseRupees(req.body?.amount);
  const mode = req.body?.mode;
  if (!['cash', 'upi', 'card'].includes(mode)) throw new InputError('Choose cash, UPI or card');
  const receiptNo = await nextReceiptNo();
  // The balance check and the update happen in one step, so double taps can't overpay.
  const o = await Order.findOneAndUpdate(
    { _id: oid(req.params.id), status: { $ne: 'cancelled' }, balancePaise: { $gte: amountPaise } },
    { $inc: { paidPaise: amountPaise, balancePaise: -amountPaise }, $push: { payments: { receiptNo, amountPaise, mode, at: new Date(), by: me(req) } } },
    { new: true, lean: true }
  );
  if (!o) {
    const exists = await Order.exists({ _id: req.params.id });
    throw new InputError(exists ? 'Amount is more than the balance' : 'Order not found');
  }
  later(() => msg.receipt(req, o, o.payments[o.payments.length - 1]));
  res.json(view(o, req));
}));

const NEXT = { ready: ['received'], delivered: ['received', 'ready'] };
async function setStatus(id, status, by, note) {
  const set = { status };
  if (status === 'ready') set.stage = 'shelf';
  const o = await Order.findOneAndUpdate(
    { _id: id, status: { $in: NEXT[status] } },
    { $set: set, $push: { history: { status, at: new Date(), by, note } } },
    { new: true, lean: true }
  );
  // Photos are kept 14 days after delivery, unless the customer has reported a problem with this order.
  if (o && status === 'delivered') await GarmentPhoto.updateMany({ order: o._id, claim: { $ne: true } }, { $set: { expiresAt: new Date(Date.now() + 14 * 86400000) } });
  return o;
}
app.post('/api/orders/:id/status', needLogin, wrap(async (req, res) => {
  const status = req.body?.status;
  if (!NEXT[status]) throw new InputError('Unknown status');
  const o = await setStatus(oid(req.params.id), status, me(req));
  if (!o) throw new InputError(`Order can't be marked ${status} now`);
  if (status === 'delivered') {
    await Job.updateMany({ order: o._id, type: 'delivery', status: { $in: ['open', 'assigned'] } },
      { $set: { status: 'done' }, $push: { history: { status: 'done', by: me(req), note: 'Order delivered' } } });
  }
  later(() => (status === 'ready' ? msg.ready(req, o) : msg.feedback(req, o)));
  res.json(view(o, req));
}));

// Racks: where ready orders wait. Suggests the emptiest rack, filling them in order.
app.get('/api/racks', needLogin, wrap(async (req, res) => {
  const s = await shop();
  const labels = s.racks?.labels || [];
  const per = s.racks?.perRack || 3;
  const waiting = await Order.find({ status: 'ready', shelf: { $nin: [null, ''] } }).select('orderNo customerName shelf createdAt').sort({ createdAt: 1 }).lean();
  const by = new Map(labels.map((l) => [l, []]));
  const other = [];
  for (const o of waiting) (by.get(o.shelf) || other).push({ _id: o._id, orderNo: o.orderNo, customerName: o.customerName, shelf: o.shelf });
  const racks = labels.map((l) => ({ label: l, orders: by.get(l) }));
  const free = racks.filter((r) => r.orders.length < per);
  const least = free.reduce((m, r) => Math.min(m, r.orders.length), Infinity);
  res.json({ perRack: per, racks, other, next: free.find((r) => r.orders.length === least)?.label || null });
}));
// Scanner: a bill QR holds the customer link; staff need the order behind it.
app.get('/api/orders/by-token/:token', needLogin, wrap(async (req, res) => {
  const o = await inBranch(null, () => findByToken(String(req.params.token))); // opening it then says if it is the other branch's
  if (!o) throw new InputError('No bill for that code');
  res.json({ _id: o._id, orderNo: o.orderNo });
}));
// Hand over part of an order (some pieces now, the rest later). The order completes when every piece is handed over.
app.post('/api/orders/:id/handover', needLogin, wrap(async (req, res) => {
  const o = await Order.findOne({ _id: oid(req.params.id), status: { $in: ['received', 'ready'] } }).lean();
  if (!o) throw new InputError('Only orders not yet delivered can be handed over');
  const want = Array.isArray(req.body?.items) ? req.body.items : [];
  const inc = {};
  const said = [];
  for (const { i, qty } of want) {
    const it = o.items[Number(i)];
    const n = Number(qty);
    if (!it || !Number.isInteger(n) || n <= 0) continue;
    const left = it.qty - (it.deliveredQty || 0);
    if (n > left) throw new InputError(`Only ${left} ${it.name} left to hand over`);
    inc[`items.${Number(i)}.deliveredQty`] = n;
    said.push(`${n} x ${it.name}`);
  }
  if (!said.length) throw new InputError('Choose what is being handed over');
  const all = o.items.every((it, i) => (it.deliveredQty || 0) + (inc[`items.${i}.deliveredQty`] || 0) >= it.qty);
  const upd = await Order.findOneAndUpdate(
    { _id: o._id, status: { $in: ['received', 'ready'] }, ...Object.fromEntries(o.items.map((it, i) => [`items.${i}.deliveredQty`, it.deliveredQty ? it.deliveredQty : { $in: [0, null] }])) },
    { $inc: inc, $push: { history: { status: 'partial', at: new Date(), by: me(req), note: `Handed over ${said.join(', ')}` } } },
    { new: true, lean: true }
  );
  if (!upd) throw new InputError('Someone else just changed this order. Open it again.');
  if (all) {
    const done = await setStatus(o._id, 'delivered', me(req), 'All pieces handed over');
    await Job.updateMany({ order: o._id, type: 'delivery', status: { $in: ['open', 'assigned'] } },
      { $set: { status: 'done' }, $push: { history: { status: 'done', by: me(req), note: 'Order delivered' } } });
    if (done) later(() => msg.feedback(req, done));
    return res.json(view(done || upd, req));
  }
  res.json(view(upd, req));
}));

// Facility: move an order through the stations. Reaching the shelf marks it ready.
app.post('/api/orders/:id/stage', needLogin, wrap(async (req, res) => {
  const stage = req.body?.stage;
  if (!STAGES.includes(stage) || stage === 'received') throw new InputError('Unknown stage');
  const shelf = text(req.body?.shelf, 10, 'shelf');
  if (stage === 'shelf' && !shelf) throw new InputError('Enter the shelf (for example A3)');
  let machine = text(req.body?.machine, 30, 'machine');
  if (machine && !((await shop()).machines || []).includes(machine)) throw new InputError('Unknown machine');
  if (!['washing', 'drycleaning'].includes(stage)) machine = '';
  const set = { stage, ...(stage === 'shelf' ? { shelf: shelf.toUpperCase(), status: 'ready' } : {}) };
  const o = await Order.findOneAndUpdate(
    { _id: oid(req.params.id), status: 'received' },
    { $set: set, $push: { history: { status: stage === 'shelf' ? 'ready' : stage, at: new Date(), by: me(req), note: stage === 'shelf' ? `Shelf ${set.shelf}` : machine || undefined, machine: machine || undefined } } },
    { new: true, lean: true }
  );
  if (!o) throw new InputError('Only orders still in process can move between stations');
  const moves = o.history.filter((h) => STATIONS.includes(h.status)).length;
  if (stage === 'shelf') later(() => msg.ready(req, o));
  else if (moves === 1) later(() => msg.processing(req, o, STAGE_LABEL[stage]));
  res.json(view(o, req));
}));

// Change a saved bill: items, quantities, discount, notes. Owner, or staff the owner allowed.
// Always needs a reason; the old and new bill go into the activity log. Prices of items already on the
// bill stay as billed. A bill can't drop below what was paid: give a refund first.
app.patch('/api/orders/:id', needLogin, wrap(async (req, res) => {
  if (!(req.user.role === 'owner' || req.user.canEdit)) return res.status(403).json({ error: 'You are not allowed to change saved bills. Ask the owner.' });
  const b = req.body || {};
  const reason = text(b.reason, 200, 'why the bill is being changed', true);
  const o = await Order.findById(oid(req.params.id)).lean();
  if (!o) throw new InputError('Order not found');
  if (!['received', 'ready'].includes(o.status)) throw new InputError('Delivered or cancelled bills cannot be changed');
  const s = await shop();
  const list = (await Price.find({ active: true }).lean()).map((p) => ({ ...p, code: String(p._id) }));
  for (const it of o.items) { // keep the billed price for items already on the bill
    const cur = list.find((p) => p.code === it.code);
    const [name, group] = String(it.name).split(' – ');
    if (cur) cur.pricePaise = it.unitPaise; else list.push({ code: it.code, name, group: group || it.service || '', pricePaise: it.unitPaise, days: 0 });
  }
  const { items, totalPaise: grossPaise } = priceItems(b.items, list);
  items.forEach((it) => {
    const old = o.items.find((x) => x.code === it.code);
    it.service = old?.service || list.find((p) => p.code === it.code)?.group;
    it.deliveredQty = old?.deliveredQty || 0;
    if (it.qty < it.deliveredQty) throw new InputError(`${it.name}: ${it.deliveredQty} already handed over, so the quantity can't be less`);
  });
  for (const old of o.items) if (old.deliveredQty > 0 && !items.some((i) => i.code === old.code)) throw new InputError(`${old.name} was already handed over and can't be removed`);
  let discountPaise = o.discountPaise || 0;
  if (b.discount !== undefined && String(b.discount).trim() !== '') {
    const d = /^0*(\.0*)?$/.test(String(b.discount).trim()) ? 0 : parseRupees(b.discount);
    if (d !== discountPaise && !(req.user.role === 'owner' || req.user.canDiscount)) throw new InputError('You are not allowed to give discounts');
    discountPaise = d;
  }
  const t = computeTotals(grossPaise, discountPaise, o.gstRate || 0, s.gstInclusive !== false);
  if (t.totalPaise < o.paidPaise) throw new InputError(`The new total ${rupees(t.totalPaise)} is less than the ${rupees(o.paidPaise)} already paid. Give a refund of ${rupees(o.paidPaise - t.totalPaise)} first, then change the bill.`);
  const notes = b.notes !== undefined ? text(b.notes, 300, 'garment notes') : o.notes;
  const upd = await Order.findOneAndUpdate(
    { _id: o._id, status: o.status, paidPaise: o.paidPaise, editCount: o.editCount || { $in: [0, null] } },
    { $set: { items, ...t, notes, balancePaise: t.totalPaise - o.paidPaise, ...(t.gstPaise > 0 && !o.gstin ? { gstin: s.gstin } : {}) },
      $inc: { editCount: 1 }, $push: { history: { status: 'edited', at: new Date(), by: me(req), note: `Bill changed: ${reason}` } } },
    { new: true, lean: true }
  );
  if (!upd) throw new InputError('Someone else changed this bill just now. Open it again and retry.');
  res.json(view(upd, req));
}));

// Give money back: cash, UPI or card at the counter, or back to the customer's account for online payments
// (through Razorpay). Owner only. Each refund has its own number and is logged.
app.post('/api/orders/:id/refunds', needLogin, needOwner, wrap(async (req, res) => {
  const b = req.body || {};
  const reason = text(b.reason, 200, 'why the money is going back', true);
  const amountPaise = parseRupees(b.amount);
  if (!(amountPaise > 0)) throw new InputError('Enter the amount to refund');
  const o = await Order.findById(oid(req.params.id)).lean();
  if (!o) throw new InputError('Order not found');
  if (amountPaise > o.paidPaise) throw new InputError(`Only ${rupees(o.paidPaise)} was paid on this bill`);
  let mode = b.mode;
  let gatewayId, ofReceipt;
  if (mode === 'online') {
    const p = (o.payments || []).find((x) => x.mode === 'online' && x.receiptNo === b.receiptNo) || (o.payments || []).filter((x) => x.mode === 'online').at(-1);
    if (!p) throw new InputError('There is no online payment on this bill to refund');
    const already = (o.refunds || []).filter((r) => r.ofReceipt === p.receiptNo).reduce((n, r) => n + r.amountPaise, 0);
    if (amountPaise > p.amountPaise - already) throw new InputError(`Only ${rupees(p.amountPaise - already)} of receipt ${p.receiptNo} can still be refunded`);
    if (!integrations().payments) throw new InputError('Online payments are not connected, so this has to be refunded by cash or UPI');
    try {
      const r = await createRefund(p.gatewayId, amountPaise, { orderNo: o.orderNo, reason: reason.slice(0, 200) });
      gatewayId = r.id;
    } catch (e) { throw new InputError(`Razorpay did not accept the refund: ${e.message}`); }
    ofReceipt = p.receiptNo;
  } else if (!['cash', 'upi', 'card'].includes(mode)) throw new InputError('Choose how the money goes back: cash, UPI, card or online');
  const refundNo = await nextRefundNo();
  const upd = await Order.findOneAndUpdate(
    { _id: o._id, paidPaise: { $gte: amountPaise } },
    { $inc: { paidPaise: -amountPaise, balancePaise: amountPaise, refundedPaise: amountPaise },
      $push: { refunds: { refundNo, amountPaise, mode, ofReceipt, gatewayId, reason, at: new Date(), by: me(req) },
        history: { status: 'refund', at: new Date(), by: me(req), note: `Refund ${refundNo} ${rupees(amountPaise)} by ${mode}: ${reason}` } } },
    { new: true, lean: true }
  );
  if (!upd) throw new InputError('The amount paid changed just now. Open the bill again and retry.');
  // Money going back to a customer on a bill that is still open makes it due again unless the bill is also changed.
  res.json(view(upd, req));
}));

app.post('/api/orders/:id/cancel', needLogin, needOwner, wrap(async (req, res) => {
  const reason = text(req.body?.reason, 120, 'a reason', true);
  const o = await Order.findOneAndUpdate(
    { _id: oid(req.params.id), status: { $in: ['received', 'ready'] }, paidPaise: 0 },
    { $set: { status: 'cancelled', balancePaise: 0, cancelReason: reason }, $push: { history: { status: 'cancelled', at: new Date(), by: me(req), note: reason } } },
    { new: true, lean: true }
  );
  if (!o) throw new InputError('Only unpaid orders that are not delivered can be cancelled');
  await Job.updateMany({ order: o._id, status: { $in: ['open', 'assigned'] } }, { $set: { status: 'cancelled' } });
  res.json(view(o, req));
}));

app.get('/api/facility', needLogin, wrap(async (req, res) => {
  res.json(await Order.find({ status: 'received' }).sort({ dueDate: 1 })
    .select('orderNo customerName stage dueDate items.qty worker').lean());
}));

// Facility: who processes an order. The owner assigns anyone; staff can take an order themselves.
app.post('/api/orders/:id/worker', needLogin, wrap(async (req, res) => {
  let worker = null;
  if (req.user.role === 'owner' && req.body?.userId) {
    const u = await User.findOne({ _id: oid(req.body.userId, 'Staff member'), active: true }).lean();
    if (!u || !worksHere(u)) throw new InputError('Staff member not found');
    worker = { id: u._id, name: u.name };
  } else if (!(req.user.role === 'owner' && req.body?.userId === null)) worker = me(req);
  const o = await Order.findOneAndUpdate({ _id: oid(req.params.id), status: { $in: ['received', 'ready'] } },
    worker ? { $set: { worker } } : { $unset: { worker: 1 } }, { new: true, lean: true });
  if (!o) throw new InputError('Only open orders can be assigned');
  res.json(view(o, req));
}));
app.get('/api/team', needLogin, wrap(async (req, res) => {
  res.json((await User.find({ active: true }).sort({ role: 1, name: 1 }).select('name role branch').lean()).filter(worksHere).map(({ branch, ...u }) => u));
}));

// ---------- dues ----------
app.get('/api/dues', needLogin, wrap(async (req, res) => {
  const rows = (await Order.aggregate([
    { $match: { balancePaise: { $gt: 0 }, status: { $ne: 'cancelled' } } }, { $sort: { createdAt: 1 } },
    { $group: { _id: { phone: '$customerPhone', branch: { $ifNull: ['$branch', HOME] } }, name: { $last: '$customerName' }, duePaise: { $sum: '$balancePaise' }, orders: { $push: { no: '$orderNo', id: '$_id', token: '$token', status: '$status' } }, since: { $first: '$createdAt' } } },
    { $sort: { duePaise: -1 } },
  ])).map(({ _id, ...r }) => ({ ...r, _id: _id.phone, branch: _id.branch })); // what is owed to each branch is a separate line: each is paid at its own UPI ID
  const langs = new Map((await Customer.find({ phone: { $in: rows.map((r) => r._id) }, lang: 'ta' }).select('phone lang').lean()).map((c) => [c.phone, c.lang]));
  res.json(rows.map((r) => {
    const payUrl = `${origin(req)}/b/${r.orders[0].token}`;
    return {
      phone: r._id, branch: r.branch, name: r.name, duePaise: r.duePaise, since: r.since,
      orders: r.orders.map(({ token, ...o }) => o),
      waReminder: whatsappLink(r._id, reminderMessage(r.name, r.duePaise, r.orders.map((o) => o.no), payUrl, langs.get(r._id))),
    };
  }));
}));

// Automatic payment reminders to everyone who owes money (at most once a day per customer).
app.post('/api/dues/remind', needLogin, needOwner, wrap(async (req, res) => {
  if (!integrations().whatsapp) throw new InputError('Set up the WhatsApp API first (see Shop settings)');
  const rows = (await Order.aggregate([
    { $match: { balancePaise: { $gt: 0 }, status: { $ne: 'cancelled' } } }, { $sort: { createdAt: 1 } },
    { $group: { _id: { phone: '$customerPhone', branch: { $ifNull: ['$branch', HOME] } }, name: { $last: '$customerName' }, duePaise: { $sum: '$balancePaise' }, nos: { $push: '$orderNo' }, token: { $first: '$token' } } },
  ])).map(({ _id, ...r }) => ({ ...r, _id: _id.phone, branch: _id.branch }));
  const recent = new Set((await Customer.find({ phone: { $in: rows.map((r) => r._id) }, remindedAt: { $gt: new Date(Date.now() - 20 * 3600000) } }).select('phone').lean()).map((c) => c.phone));
  let sent = 0, failed = 0;
  for (const r of rows) {
    if (recent.has(r._id)) continue;
    const out = await inBranch(r.branch, () => notify('payment_reminder', r._id, [r.name, rupees(r.duePaise), r.nos.join(', '), `${origin(req)}/b/${r.token}`], r.nos.join(',')));
    if (out?.ok) { sent++; await Customer.updateOne({ phone: r._id }, { $set: { remindedAt: new Date() } }, { upsert: true }); } else failed++;
  }
  res.json({ sent, failed, skipped: recent.size });
}));
// Tell customers whose orders are past their ready date (once a day at most per order).
app.post('/api/orders/late/notify', needLogin, needOwner, wrap(async (req, res) => {
  if (!integrations().whatsapp) throw new InputError('Connect WhatsApp first (More → Connect WhatsApp & payments)');
  const { start } = istDayRange();
  const late = await Order.find({ status: 'received', dueDate: { $lt: start }, $or: [{ delayNotifiedAt: null }, { delayNotifiedAt: { $lt: new Date(Date.now() - 20 * 3600000) } }] }).limit(100).lean();
  let sent = 0, failed = 0;
  for (const o of late) {
    const r = await inBranch(branchOf(o), () => msg.delayed(o));
    if (r?.ok) { sent++; await Order.updateOne({ _id: o._id }, { $set: { delayNotifiedAt: new Date() } }); } else failed++;
  }
  res.json({ sent, failed });
}));

// ---------- owner setup: connect WhatsApp, Razorpay and SMS from inside the app ----------
const mask = (k, v) => (!v ? '' : SECRET_KEYS.has(k) ? `••••${String(v).slice(-4)}` : String(v));
async function setupView(req) {
  const keys = (await Settings.findById('shop').select('+keys').lean())?.keys || {};
  return {
    config: integrations(), otp: otpEnabled(),
    keys: Object.fromEntries(KEY_NAMES.map((k) => [k, { set: !!keySource(k), source: keySource(k), value: keySource(k) === 'render' ? '(set in Render)' : mask(k, keys[k]) }])),
    webhookUrl: `${origin(req)}/api/razorpay/webhook`, googleRedirect: googleRedirect(req), site: origin(req),
  };
}
const KEY_RULES = {
  WA_TOKEN: /^[A-Za-z0-9_-]{40,600}$/, WA_PHONE_ID: /^\d{6,25}$/, WA_BUSINESS_ID: /^\d{6,25}$/,
  RAZORPAY_KEY_ID: /^rzp_(test|live)_[A-Za-z0-9]{6,40}$/, RAZORPAY_KEY_SECRET: /^[A-Za-z0-9]{10,60}$/, RAZORPAY_WEBHOOK_SECRET: /^[\x21-\x7e]{12,100}$/,
  MSG91_AUTH_KEY: /^[A-Za-z0-9]{10,60}$/, MSG91_OTP_TEMPLATE_ID: /^[A-Za-z0-9]{6,40}$/,
  BREVO_API_KEY: /^xkeysib-[A-Za-z0-9-]{20,160}$/, EMAIL_FROM: /^[^\s@,;<>]+@[^\s@,;<>]+\.[a-z]{2,24}$/i,
  GOOGLE_CLIENT_ID: /^[A-Za-z0-9-]+\.apps\.googleusercontent\.com$/, GOOGLE_CLIENT_SECRET: /^[A-Za-z0-9_-]{16,80}$/,
};
const KEY_LABEL = { WA_TOKEN: 'WhatsApp access token', WA_PHONE_ID: 'Phone number ID', WA_BUSINESS_ID: 'WhatsApp Business Account ID', RAZORPAY_KEY_ID: 'Razorpay Key ID',
  RAZORPAY_KEY_SECRET: 'Razorpay Key Secret', RAZORPAY_WEBHOOK_SECRET: 'Webhook secret', MSG91_AUTH_KEY: 'MSG91 auth key', MSG91_OTP_TEMPLATE_ID: 'MSG91 OTP template ID',
  BREVO_API_KEY: 'Brevo API key', EMAIL_FROM: 'Sender email', GOOGLE_CLIENT_ID: 'Google Client ID', GOOGLE_CLIENT_SECRET: 'Google Client secret' };
app.get('/api/setup', needLogin, needOwner, wrap(async (req, res) => res.json(await setupView(req))));
app.patch('/api/setup', needLogin, needOwner, wrap(async (req, res) => {
  const b = req.body || {};
  const set = {}, unset = {};
  for (const k of KEY_NAMES) {
    if (b[k] === undefined) continue;
    const v = String(b[k]).trim();
    if (!v) { unset[`keys.${k}`] = 1; continue; }
    if (!KEY_RULES[k].test(v)) throw new InputError(`${KEY_LABEL[k]} doesn't look right. Copy it again, without spaces.`);
    set[`keys.${k}`] = v;
  }
  if (b.generateWebhookSecret) set['keys.RAZORPAY_WEBHOOK_SECRET'] = randomBytes(24).toString('base64url');
  await Settings.updateOne({ _id: 'shop' }, { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}) });
  await loadKeys();
  const view = await setupView(req);
  if (b.generateWebhookSecret) view.newWebhookSecret = set['keys.RAZORPAY_WEBHOOK_SECRET']; // shown once so the owner can paste it into Razorpay
  res.json(view);
}));
app.post('/api/setup/whatsapp/test', needLogin, needOwner, wrap(async (req, res) => {
  if (!integrations().whatsapp) throw new InputError('Save the access token and phone number ID first');
  const phone = normalizePhone(req.body?.phone);
  try { await sendTestWhatsApp(phone); } catch (e) { throw new InputError(`Meta said: ${e.message}`); }
  res.json({ ok: true });
}));
app.get('/api/setup/whatsapp/templates', needLogin, needOwner, wrap(async (req, res) => {
  if (!integrations().templatesManaged) throw new InputError('Save the token and WhatsApp Business Account ID first');
  try { res.json(await templateStatus()); } catch (e) { throw new InputError(`Meta said: ${e.message}`); }
}));
app.post('/api/setup/whatsapp/templates', needLogin, needOwner, wrap(async (req, res) => {
  if (!integrations().templatesManaged) throw new InputError('Save the token and WhatsApp Business Account ID first');
  try { res.json(await createTemplates()); } catch (e) { throw new InputError(`Meta said: ${e.message}`); }
}));
app.post('/api/setup/email/test', needLogin, needOwner, wrap(async (req, res) => {
  if (!emailOn()) throw new InputError('Save the Brevo API key and sender email first');
  const s = await shop();
  const r = await sendEmail({ to: normalizeEmail(req.body?.email), subject: `Test from ${s.shopName}`, html: `<p>Email is working for ${escapeHtml(s.shopName)}.</p>`, text: `Email is working for ${s.shopName}.`, shopName: s.shopName });
  if (!r.ok) throw new InputError(`Brevo said: ${r.error}`);
  res.json({ ok: true });
}));
app.post('/api/setup/razorpay/test', needLogin, needOwner, wrap(async (req, res) => {
  if (!integrations().payments) throw new InputError('Save the Key ID and Key Secret first');
  try { res.json(await testRazorpay()); } catch (e) { throw new InputError(`Razorpay said: ${e.message}`); }
}));

app.get('/api/notices', needLogin, needOwner, wrap(async (req, res) => {
  res.json({ integrations: integrations(), otp: otpEnabled(), recent: await Notice.find().sort({ at: -1 }).limit(30).lean() });
}));

// ---------- reports (owner) ----------
async function dayReport(start, end) {
  const [bills, cancelled, pay] = await Promise.all([
    Order.find({ createdAt: { $gte: start, $lt: end }, status: { $ne: 'cancelled' } }).sort({ createdAt: 1 })
      .select('orderNo customerName totalPaise discountPaise gstPaise grossPaise createdBy createdAt').lean(),
    Order.countDocuments({ createdAt: { $gte: start, $lt: end }, status: 'cancelled' }),
    Order.aggregate([{ $match: { 'payments.at': { $gte: start, $lt: end } } }, { $unwind: '$payments' },
      { $match: { 'payments.at': { $gte: start, $lt: end } } }, { $sort: { 'payments.at': 1 } },
      { $project: { _id: 0, orderNo: 1, customerName: 1, p: '$payments' } }]),
  ]);
  const sum = (a, f) => a.reduce((n, x) => n + (f(x) || 0), 0);
  const byMode = { cash: 0, upi: 0, card: 0, online: 0 };
  const staff = {};
  for (const { p } of pay) {
    byMode[p.mode] = (byMode[p.mode] || 0) + p.amountPaise;
    const k = p.by?.name || 'Before staff logins';
    staff[k] = staff[k] || { name: k, cash: 0, upi: 0, card: 0 };
    staff[k][p.mode === 'online' ? 'upi' : p.mode] += p.amountPaise; // online payments show in the UPI column
  }
  return {
    bills: bills.length, cancelled,
    grossPaise: sum(bills, (b) => b.grossPaise ?? b.totalPaise), discountPaise: sum(bills, (b) => b.discountPaise),
    gstPaise: sum(bills, (b) => b.gstPaise), billedPaise: sum(bills, (b) => b.totalPaise),
    collected: byMode, byStaff: Object.values(staff),
    payments: pay.map(({ orderNo, customerName, p }) => ({ orderNo, customerName, ...p })),
  };
}
app.get('/api/reports/day', needLogin, needOwner, wrap(async (req, res) => {
  const ymd = String(req.query.date || istYmd());
  const { start, end } = istDateRange(ymd);
  res.json({ date: ymd, ...(await dayReport(start, end)) });
}));

// Activity log (owner): who did what, newest first, with a check that nothing was changed afterwards.
app.get('/api/audit', needLogin, needOwner, wrap(async (req, res) => {
  const f = {};
  if (['security', 'money', 'order', 'setup', 'customer', 'other'].includes(req.query.kind)) f.kind = req.query.kind;
  if (req.query.who) f['by.name'] = String(req.query.who).slice(0, 60);
  if (req.query.ref) f.ref = new RegExp(`^${escRe(String(req.query.ref).trim().slice(0, 30))}`, 'i');
  if (Number(req.query.before) > 0) f.seq = { $lt: Number(req.query.before) };
  if (req.query.failed === '1') f.ok = false;
  if (currentBranch()) f.branch = { $in: [currentBranch(), null] };
  const [rows, people] = await Promise.all([
    AuditLog.find(f).sort({ seq: -1 }).limit(100).select('-hash -prevHash').lean(),
    AuditLog.distinct('by.name', { 'by.role': { $in: ['owner', 'staff'] } }),
  ]);
  res.json({ rows, people: people.filter(Boolean).sort() });
}));
app.get('/api/audit/verify', needLogin, needOwner, wrap(async (req, res) => res.json(await verifyAudit())));

// ---------- going live: what is set up, what is still missing, and a one-time fresh start ----------
// Bills made while trying the app out. More than this and it is no longer a trial, so the fresh start refuses.
const TRIAL_MAX = 80;
/** Customers are shared, so a trial clear may remove them only while no other branch has bills, bookings or has started for real. */
async function onlyBranchUsed(branch) {
  for (const { code } of BRANCHES) {
    if (code === branch) continue;
    const other = { branch: matchBranch(code) };
    if ((await shop(code)).wentLiveAt || await Order.exists(other) || await Job.exists(other)) return false;
  }
  return true;
}
app.get('/api/golive', needLogin, needOwner, wrap(async (req, res) => {
  const [s, bills, bookings, staff, prices, days] = await Promise.all([
    Settings.findById('shop').select('+backupKeyHash').lean(), Order.countDocuments(), Job.countDocuments(), User.find({ active: true, builtIn: { $ne: true } }).select('role branch').lean(),
    Price.find({ active: true }).select('group name pricePaise').lean(),
    Order.aggregate([{ $group: { _id: { $dateToString: { date: '$createdAt', format: '%Y-%m-%d', timezone: 'Asia/Kolkata' } }, bills: { $sum: 1 }, paise: { $sum: { $cond: [{ $eq: ['$status', 'cancelled'] }, 0, '$totalPaise'] } } } }, { $sort: { _id: -1 } }, { $limit: 14 }]),
  ]);
  const own = await shop();
  const i = integrations();
  const sample = new Map(SAMPLE_PRICES.map((p) => [`${p.group}|${p.name}`, p.pricePaise]));
  const stillSample = prices.filter((p) => sample.get(`${p.group}|${p.name}`) === p.pricePaise).length;
  const backupAge = s.lastBackupAt ? (Date.now() - new Date(s.lastBackupAt)) / 3600000 : null;
  res.json({
    wentLiveAt: own.wentLiveAt || null, branchName: own.branchName || '', customersToo: await onlyBranchUsed(needBranch()), firstBill: `${branchInfo(currentBranch()).bill}-0001`, bills, bookings, trialMax: TRIAL_MAX, days,
    done: {
      shop: Boolean(own.address && own.phone), prices: prices.length > 0 && stillSample < prices.length / 2, gst: Boolean(s.gstin && s.gstRate > 0),
      staff: staff.some((u) => u.role !== 'owner' && worksHere(u)), twoStep: Boolean(req.user.totpOn), backupKey: Boolean(s.backupKeyHash), backup: backupAge !== null && backupAge < 30,
      whatsapp: i.whatsapp, email: i.email, google: i.google, alerts: (i.whatsapp && (own.alertPhones || []).length > 0) || (i.email && Boolean(own.alertEmail)), upi: Boolean(own.upiId), razorpay: i.payments && i.webhook && i.paymentsMode === 'live', books: Boolean(own.books?.startDate),
    },
    info: { stillSample, priceCount: prices.length, gstRate: s.gstRate || 0, paymentsMode: i.paymentsMode },
  });
}));
// Clears the trial bills so real bill numbers start at WB-0001. Works once, only for the owner with their PIN,
// and only while there are few enough bills for them to be a trial. The activity log is kept.
app.post('/api/golive/start', needLogin, needOwner, rateLimit({ windowMs: 15 * 60 * 1000, limit: lim(5), standardHeaders: true, legacyHeaders: false }), wrap(async (req, res) => {
  if (String(req.body?.confirm || '').trim().toUpperCase() !== 'START FRESH') throw new InputError('Type START FRESH to confirm');
  if (!same(pinKey(String(req.body?.pin || '').trim()), req.user.pinKey)) return res.status(400).json({ error: 'Wrong PIN' });
  // One branch at a time: Tiruppur can still be trying things out after Erode has started for real.
  const branch = needBranch();
  if ((await shop()).wentLiveAt) throw new InputError('This was already done. Real bills can never be cleared from the app.');
  const bills = await Order.countDocuments();
  if (bills > TRIAL_MAX) throw new InputError(`There are ${bills} bills here. That is more than a trial, so they will not be deleted. Ask your developer.`);
  const mine = { branch: matchBranch(branch) };
  const ids = (await Order.find(mine).select('_id').lean()).map((o) => o._id);
  const alone = await onlyBranchUsed(branch);
  const cleared = {};
  for (const [name, M, which] of [['photos', GarmentPhoto, { order: { $in: ids } }], ['issues', Issue, mine], ['bookings', Job, mine], ['payment events', PaymentEvent, mine], ['message log', Notice, mine], ['cash counts', CashClose, mine],
    ['cash entries', CashEntry, mine], ['expenses', Expense, mine], ['Tally exports', TallyExport, mine], ...(alone ? [['customer logins', Account, {}], ['customers', Customer, {}]] : []), ['bills', Order, mine]]) {
    cleared[name] = (await M.deleteMany(which)).deletedCount;
  }
  await Counter.deleteMany({ _id: { $in: ['order', 'job', 'receipt', 'refund', 'issue', 'expense', 'cash'].map((n) => counterId(n, branch)) } });
  await Settings.updateOne({ _id: settingsId(branch) }, { $set: { wentLiveAt: new Date() } }, { upsert: true, setDefaultsOnInsert: false });
  resetShop();
  res.json({ ok: true, cleared, reason: Object.entries(cleared).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`).join(', ') });
}));

// Payments check: every rupee received on a day, matched to a bill and a receipt, plus anything that does not add up.
app.get('/api/reconcile', needLogin, needOwner, wrap(async (req, res) => {
  const ymd = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) ? String(req.query.date) : istYmd();
  const { start, end } = istDateRange(ymd);
  const refunds = await Order.aggregate([{ $unwind: '$refunds' }, { $match: { 'refunds.at': { $gte: start, $lt: end } } }, { $sort: { 'refunds.at': 1 } },
    { $project: { _id: 0, orderNo: 1, token: 1, customerName: 1, refundNo: '$refunds.refundNo', amountPaise: '$refunds.amountPaise', mode: '$refunds.mode',
      reason: '$refunds.reason', at: '$refunds.at', by: '$refunds.by.name', gatewayId: '$refunds.gatewayId' } }]);
  const [rows, events, close, overpaid, broken, dupes, noReceipt, givenUnpaid] = await Promise.all([
    Order.aggregate([{ $unwind: '$payments' }, { $match: { 'payments.at': { $gte: start, $lt: end } } }, { $sort: { 'payments.at': 1 } },
      { $project: { _id: 0, orderNo: 1, token: 1, customerName: 1, status: 1, balancePaise: 1, receiptNo: '$payments.receiptNo', amountPaise: '$payments.amountPaise',
        mode: '$payments.mode', at: '$payments.at', by: '$payments.by.name', gatewayId: '$payments.gatewayId' } }]),
    PaymentEvent.find({ at: { $gte: start, $lt: end } }).sort({ at: 1 }).lean(),
    currentBranch() ? CashClose.findOne({ day: ymd }).lean() : null,
    Order.find({ balancePaise: { $lt: 0 }, status: { $ne: 'cancelled' } }).select('orderNo customerName balancePaise token').limit(50).lean(),
    Order.aggregate([{ $match: { status: { $ne: 'cancelled' } } },
      { $project: { orderNo: 1, customerName: 1, token: 1, paidPaise: 1, totalPaise: 1, balancePaise: 1, sum: { $subtract: [{ $sum: '$payments.amountPaise' }, { $sum: '$refunds.amountPaise' }] } } },
      { $match: { $expr: { $or: [{ $ne: ['$paidPaise', '$sum'] }, { $ne: ['$balancePaise', { $subtract: ['$totalPaise', '$paidPaise'] }] }] } } }, { $limit: 50 }]),
    Order.aggregate([{ $unwind: '$payments' }, { $match: { 'payments.gatewayId': { $type: 'string', $ne: '' } } },
      { $group: { _id: '$payments.gatewayId', n: { $sum: 1 }, orders: { $addToSet: '$orderNo' } } }, { $match: { n: { $gt: 1 } } }, { $limit: 50 }]),
    Order.aggregate([{ $unwind: '$payments' }, { $match: { $or: [{ 'payments.receiptNo': { $exists: false } }, { 'payments.receiptNo': '' }, { 'payments.receiptNo': null }] } },
      { $project: { _id: 0, orderNo: 1, amountPaise: '$payments.amountPaise', at: '$payments.at' } }, { $limit: 50 }]),
    Order.find({ status: 'delivered', balancePaise: { $gt: 0 }, updatedAt: { $gte: start, $lt: end } }).select('orderNo customerName balancePaise token').limit(50).lean(),
  ]);
  const totals = { cash: 0, upi: 0, card: 0, online: 0 };
  for (const r of rows) totals[r.mode] = (totals[r.mode] || 0) + r.amountPaise;
  const receiptsOnline = new Set(rows.filter((r) => r.gatewayId).map((r) => r.gatewayId));
  const gatewayPaid = events.filter((ev) => ev.event === 'payment_link.paid' && ['recorded', 'duplicate', 'unmatched'].includes(ev.outcome));
  const unmatched = (await PaymentEvent.find({ outcome: 'unmatched' }).sort({ at: -1 }).limit(50).lean());
  const problems = [
    ...unmatched.map((ev) => ({ kind: 'unmatched', text: `${rupees(ev.amountPaise || 0)} paid online (${ev.paymentId || ev.linkId}) did not match any bill`, at: ev.at })),
    ...overpaid.map((o) => ({ kind: 'overpaid', text: `${o.orderNo} (${o.customerName}) is overpaid by ${rupees(-o.balancePaise)}: refund or adjust`, token: o.token })),
    ...broken.map((o) => ({ kind: 'mismatch', text: `${o.orderNo}: paid total does not equal its receipts minus refunds. Tell your developer.`, token: o.token })),
    ...dupes.map((d) => ({ kind: 'duplicate', text: `Online payment ${d._id} is recorded ${d.n} times (${d.orders.join(', ')})` })),
    ...noReceipt.map((r) => ({ kind: 'noreceipt', text: `${r.orderNo}: a ${rupees(r.amountPaise)} payment has no receipt number` })),
  ];
  res.json({
    date: ymd, payments: rows, totals, count: rows.length, refunds,
    refundedPaise: refunds.reduce((n, r) => n + r.amountPaise, 0),
    total: Object.values(totals).reduce((a, b) => a + b, 0),
    online: { gateway: gatewayPaid.length, matched: gatewayPaid.filter((ev) => ev.outcome !== 'unmatched').length,
      receipts: receiptsOnline.size, failed: events.filter((ev) => ev.outcome === 'failed'), expired: events.filter((ev) => ['expired', 'cancelled'].includes(ev.outcome)).length },
    cashClose: close ? { expectedPaise: close.expectedPaise, countedPaise: close.countedPaise, differencePaise: close.differencePaise, by: close.by?.name } : null,
    givenUnpaid, problems,
  });
}));

// Full backup the owner can download and keep (no PIN keys, secrets or integration keys).
// Full backup in MongoDB Extended JSON, so ids, dates and numbers come back exactly (scripts/restore.mjs).
// The owner can download it; the nightly GitHub job uses the backup key instead of a login.
const BACKUP_SETS = [
  ['users', User], ['prices', Price], ['customers', Customer], ['accounts', Account], ['jobs', Job], ['orders', Order], ['counters', Counter],
  ['suppliers', Supplier], ['expenses', Expense], ['cashentries', CashEntry], ['cashcloses', CashClose],
  ['stockitems', StockItem], ['stockmoves', StockMove], ['tallyexports', TallyExport], ['paymentevents', PaymentEvent], ['auditlogs', AuditLog], ['issues', Issue],
];
const backupAuth = wrap(async (req, res, next) => {
  const key = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (key) {
    const s = await Settings.findById('shop').select('+backupKeyHash').lean();
    if (s?.backupKeyHash && same(createHash('sha256').update(key).digest('hex'), s.backupKeyHash)) { req.byKey = true; return next(); }
    return res.status(401).json({ error: 'Wrong backup key' });
  }
  return needLogin(req, res, () => needOwner(req, res, next));
});
app.get('/api/export/backup.json', backupAuth, wrap(async (req, res) => {
  res.set('Content-Type', 'application/json; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="washbae-backup-${istYmd()}.json"`);
  const counts = {};
  res.write(`{"format":"washbae-backup-2","exportedAt":${EJSON.stringify(new Date())},"settings":${EJSON.stringify(await Settings.findById('shop').lean())},"branchsettings":${EJSON.stringify(await Settings.find({ _id: { $in: CODES.filter((c) => c !== HOME).map(settingsId) } }).lean())}`);
  for (const [name, M] of BACKUP_SETS) {
    res.write(`,"${name}":[`);
    let n = 0;
    const q = name === 'users' ? M.find().select('-pinKey') : M.find();
    for await (const d of q.sort({ _id: 1 }).lean().cursor()) {
      res.write((n ? ',' : '') + EJSON.stringify(d));
      n += 1;
    }
    res.write(']');
    counts[name] = n;
  }
  res.end(`,"counts":${JSON.stringify(counts)}}`);
  if (req.byKey) await Settings.updateOne({ _id: 'shop' }, { $set: { lastBackupAt: new Date() } }).catch(() => {});
}));
// Make a new backup key (shown once). Any older key stops working.
app.post('/api/backup-key', needLogin, needOwner, wrap(async (req, res) => {
  const key = randomBytes(24).toString('base64url');
  await Settings.updateOne({ _id: 'shop' }, { $set: { backupKeyHash: createHash('sha256').update(key).digest('hex') } });
  res.json({ key });
}));
app.get('/api/export/:type', needLogin, needOwner, wrap(async (req, res) => {
  const from = istDateRange(String(req.query.from || istYmd())).start;
  const to = istDateRange(String(req.query.to || istYmd())).end;
  if (to - from > 370 * 86400000) throw new InputError('Pick a range of one year or less');
  const day = (d) => istYmd(new Date(d));
  let rows;
  if (req.params.type === 'sales.csv') {
    const orders = await Order.find({ createdAt: { $gte: from, $lt: to } }).sort({ createdAt: 1 }).lean();
    rows = [['Date', 'Branch', 'Invoice No', 'Customer', 'Phone', 'Gross', 'Discount', 'Taxable', 'GST %', 'CGST', 'SGST', 'Total', 'Paid', 'Balance', 'Status', 'Billed by']]
      .concat(orders.map((o) => [day(o.createdAt), branchName(branchOf(o)), o.orderNo, o.customerName, o.customerPhone, paiseToAmount(o.grossPaise ?? o.totalPaise),
        paiseToAmount(o.discountPaise || 0), paiseToAmount(o.taxablePaise ?? o.totalPaise), o.gstRate || 0, paiseToAmount(o.cgstPaise || 0),
        paiseToAmount(o.sgstPaise || 0), paiseToAmount(o.totalPaise), paiseToAmount(o.paidPaise), paiseToAmount(o.balancePaise), o.status, o.createdBy?.name || '']));
  } else if (req.params.type === 'payments.csv') {
    const pay = await Order.aggregate([{ $match: { 'payments.at': { $gte: from, $lt: to } } }, { $unwind: '$payments' },
      { $match: { 'payments.at': { $gte: from, $lt: to } } }, { $sort: { 'payments.at': 1 } }]);
    rows = [['Date', 'Branch', 'Time', 'Receipt No', 'Invoice No', 'Customer', 'Mode', 'Amount', 'Received by']]
      .concat(pay.map((o) => [day(o.payments.at), branchName(branchOf(o)), new Date(o.payments.at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' }),
        o.payments.receiptNo || '', o.orderNo, o.customerName, o.payments.mode.toUpperCase(), paiseToAmount(o.payments.amountPaise), o.payments.by?.name || '']));
  } else throw new InputError('Unknown export');
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="washbae-${req.params.type.replace('.csv', '')}-${day(from)}-to-${day(to - 1)}.csv"` });
  res.send('\ufeff' + rows.map(csvRow).join('\r\n'));
}));

// ---------- analytics: any range (today, week, month, custom) ----------
const H = 3600000;
app.get('/api/analytics', needLogin, needOwner, wrap(async (req, res) => {
  const from = istDateRange(String(req.query.from || istYmd())).start;
  const to = istDateRange(String(req.query.to || istYmd())).end;
  if (to <= from) throw new InputError('The start date must be before the end date');
  if (to - from > 370 * 86400000) throw new InputError('Pick a range of one year or less');
  const range = { $gte: from, $lt: to };
  const [money, orders, jobs, rated] = await Promise.all([
    dayReport(from, to),
    Order.find({ createdAt: range, status: { $ne: 'cancelled' } })
      .select('orderNo customerPhone totalPaise items createdAt createdBy history status dueDate').lean(),
    Job.aggregate([{ $match: { status: 'done', updatedAt: range } }, { $group: { _id: { $ifNull: ['$assignedTo.name', 'Unassigned'] }, n: { $sum: 1 } } }]),
    Order.find({ 'feedback.at': range }).sort({ 'feedback.at': -1 }).select('orderNo customerName feedback').lean(),
  ]);
  const phones = [...new Set(orders.map((o) => o.customerPhone))];
  const firsts = await Order.aggregate([{ $match: { customerPhone: { $in: phones } } }, { $group: { _id: '$customerPhone', first: { $min: '$createdAt' }, n: { $sum: 1 } } }]);
  const newCustomers = firsts.filter((f) => f.first >= from).length;

  const byDay = {}, byService = {}, byItem = {}, staff = {}, stations = {}, machines = {};
  const S = (k) => (staff[k] = staff[k] || { name: k, bills: 0, billedPaise: 0, collectedPaise: 0, jobsDone: 0, stationMoves: 0 });
  let readySum = 0, readyN = 0, delivSum = 0, delivN = 0, onTime = 0;
  for (const o of orders) {
    const d = istYmd(o.createdAt);
    byDay[d] = byDay[d] || { day: d, bills: 0, paise: 0 };
    byDay[d].bills++; byDay[d].paise += o.totalPaise;
    const pcs = o.items.reduce((n, i) => n + i.qty, 0);
    for (const i of o.items) {
      const g = i.service || String(i.name || '').split(' – ')[1] || 'Other';
      byService[g] = byService[g] || { name: g, qty: 0, paise: 0 };
      byService[g].qty += i.qty; byService[g].paise += i.linePaise;
      byItem[i.name] = byItem[i.name] || { name: i.name, qty: 0, paise: 0 };
      byItem[i.name].qty += i.qty; byItem[i.name].paise += i.linePaise;
    }
    const st = S(o.createdBy?.name || 'Before staff logins');
    st.bills++; st.billedPaise += o.totalPaise;
    const h = [...(o.history || [])].sort((a, b) => new Date(a.at) - new Date(b.at));
    h.forEach((e, idx) => {
      if (STATIONS.includes(e.status)) {
        const next = h[idx + 1];
        stations[e.status] = stations[e.status] || { stage: e.status, moves: 0, hours: 0, timed: 0 };
        stations[e.status].moves++;
        if (next) { stations[e.status].hours += (new Date(next.at) - new Date(e.at)) / H; stations[e.status].timed++; }
        if (e.by?.name) S(e.by.name).stationMoves++;
        if (e.machine) {
          machines[e.machine] = machines[e.machine] || { name: e.machine, loads: 0, pieces: 0 };
          machines[e.machine].loads++; machines[e.machine].pieces += pcs;
        }
      }
    });
    const ready = h.find((e) => e.status === 'ready');
    const deliv = h.find((e) => e.status === 'delivered');
    if (ready) {
      readySum += (new Date(ready.at) - new Date(o.createdAt)) / H; readyN++;
      if (o.dueDate && new Date(ready.at) < istDateRange(istYmd(new Date(o.dueDate))).end) onTime++;
    }
    if (deliv) { delivSum += (new Date(deliv.at) - new Date(o.createdAt)) / H; delivN++; }
  }
  for (const p of money.payments) S(p.by?.name || 'Before staff logins').collectedPaise += p.amountPaise;
  for (const j of jobs) S(j._id).jobsDone += j.n;
  const collected = money.collected.cash + money.collected.upi + money.collected.card + money.collected.online;
  const top = (o, n) => Object.values(o).sort((a, b) => b.paise - a.paise).slice(0, n);
  res.json({
    from: istYmd(from), to: istYmd(new Date(to - 1)),
    totals: {
      bills: money.bills, cancelled: money.cancelled, billedPaise: money.billedPaise, discountPaise: money.discountPaise, gstPaise: money.gstPaise,
      collectedPaise: collected, collected: money.collected, avgBillPaise: money.bills ? Math.round(money.billedPaise / money.bills) : 0,
      customers: phones.length, newCustomers, repeatCustomers: phones.length - newCustomers,
    },
    byDay: Object.values(byDay).sort((a, b) => a.day.localeCompare(b.day)),
    byService: top(byService, 10), topItems: top(byItem, 8),
    staff: Object.values(staff).sort((a, b) => b.billedPaise - a.billedPaise),
    turnaround: {
      readyHours: readyN ? readySum / readyN : null, deliveredHours: delivN ? delivSum / delivN : null,
      onTimePct: readyN ? Math.round((onTime / readyN) * 100) : null, readyN,
    },
    stations: STATIONS.map((k) => stations[k] || { stage: k, moves: 0, hours: 0, timed: 0 })
      .map((x) => ({ stage: x.stage, moves: x.moves, avgHours: x.timed ? x.hours / x.timed : null })),
    machines: Object.values(machines).sort((a, b) => b.loads - a.loads),
    feedback: {
      count: rated.length, avg: rated.length ? rated.reduce((n, o) => n + o.feedback.rating, 0) / rated.length : null,
      recent: rated.slice(0, 10).map((o) => ({ _id: o._id, orderNo: o.orderNo, customerName: o.customerName, ...o.feedback })),
    },
  });
}));

// ---------- owner dashboard ----------
app.get('/api/dashboard', needLogin, needOwner, wrap(async (req, res) => {
  const { start, end } = istDayRange();
  const weekStart = new Date(start.getTime() - 6 * 86400000);
  const [latePickups, uncollected, openIssues] = await Promise.all([
    // Pickups still not collected 24 hours after booking.
    Job.find({ type: 'pickup', status: { $in: ['open', 'assigned'] }, createdAt: { $lt: new Date(Date.now() - 24 * 3600_000) } }).sort({ createdAt: 1 }).limit(10)
      .select('jobNo customerName customerPhone slot createdAt assignedTo').lean(),
    // Ready for 3 days or more and not collected.
    Order.find({ status: 'ready', history: { $elemMatch: { status: 'ready', at: { $lt: new Date(Date.now() - 3 * 86400000) } } } }).sort({ updatedAt: 1 }).limit(10)
      .select('orderNo customerName customerPhone shelf balancePaise history.status history.at').lean(),
    Issue.countDocuments({ status: 'open' }),
  ]);
  const [today, pending, readyCount, dueToday, overdue, week, openJobs, stages] = await Promise.all([
    dayReport(start, end),
    Order.aggregate([{ $match: { balancePaise: { $gt: 0 }, status: { $ne: 'cancelled' } } }, { $group: { _id: null, count: { $sum: 1 }, paise: { $sum: '$balancePaise' } } }]),
    Order.countDocuments({ status: 'ready' }),
    Order.countDocuments({ status: 'received', dueDate: { $gte: start, $lt: end } }),
    Order.find({ status: 'received', dueDate: { $lt: start } }).sort({ dueDate: 1 }).limit(20).select('orderNo customerName dueDate balancePaise').lean(),
    Order.aggregate([{ $match: { createdAt: { $gte: weekStart, $lt: end }, status: { $ne: 'cancelled' } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'Asia/Kolkata' } }, paise: { $sum: '$totalPaise' }, count: { $sum: 1 } } }, { $sort: { _id: 1 } }]),
    Job.aggregate([{ $match: { status: { $in: ['open', 'assigned'] } } }, { $group: { _id: '$type', n: { $sum: 1 } } }]),
    Order.aggregate([{ $match: { status: 'received' } }, { $group: { _id: { $ifNull: ['$stage', 'received'] }, n: { $sum: 1 } } }]),
  ]);
  // With every branch on screen: the same day side by side.
  const branches = currentBranch() ? null : await Promise.all(BRANCHES.map(({ code, name }) => inBranch(code, async () => {
    const [d, due, open] = await Promise.all([dayReport(start, end), Order.aggregate([{ $match: { balancePaise: { $gt: 0 }, status: { $ne: 'cancelled' } } }, { $group: { _id: null, paise: { $sum: '$balancePaise' } } }]), Order.countDocuments({ status: { $in: ['received', 'ready'] } })]);
    return { code, name, bills: d.bills, billedPaise: d.billedPaise, collectedPaise: Object.values(d.collected).reduce((a, b) => a + b, 0), cashPaise: d.collected.cash, duePaise: due[0]?.paise || 0, open };
  })));
  res.json({
    branches,
    today: { bills: today.bills, billedPaise: today.billedPaise },
    collected: { cashPaise: today.collected.cash, upiPaise: today.collected.upi + today.collected.online, cardPaise: today.collected.card },
    byStaff: today.byStaff,
    pending: { orders: pending[0]?.count || 0, paise: pending[0]?.paise || 0 },
    readyCount, dueToday, overdue, week,
    jobs: Object.fromEntries(openJobs.map((j) => [j._id, j.n])),
    stages: Object.fromEntries(stages.map((s) => [s._id, s.n])),
    latePickups, openIssues,
    uncollected: uncollected.map(({ history, ...o }) => ({ ...o, readySince: history.filter((h) => h.status === 'ready').at(-1)?.at })),
  });
}));

// ---------- pickup & delivery jobs ----------
const jobView = (j, lang) => ({ ...j, mapsUrl: mapsLink(j.address), waOnTheWay: whatsappLink(j.customerPhone, onTheWayMessage(j, lang)) });

app.get('/api/jobs', needLogin, wrap(async (req, res) => {
  const v = req.query.view || (req.user.role === 'owner' ? 'open' : 'mine');
  const filter = v === 'mine' ? { 'assignedTo.id': req.user._id, status: { $in: ['open', 'assigned'] } }
    : v === 'done' ? { status: { $in: ['done', 'cancelled'] } }
      : { status: { $in: ['open', 'assigned'] } };
  const jobs = await Job.find(filter).sort({ status: 1, createdAt: -1 }).limit(100).lean();
  const ta = new Set((await Customer.find({ phone: { $in: jobs.map((j) => j.customerPhone) }, lang: 'ta' }).select('phone').lean()).map((c) => c.phone));
  res.json(jobs.map((j) => jobView(j, ta.has(j.customerPhone) ? 'ta' : 'en')));
}));

app.post('/api/jobs', needLogin, wrap(async (req, res) => {
  const b = req.body || {};
  const type = b.type === 'delivery' ? 'delivery' : 'pickup';
  let order = null;
  if (type === 'delivery') {
    order = await Order.findOne({ _id: oid(b.orderId), status: { $in: ['received', 'ready'] } }).lean();
    if (!order) throw new InputError('Only orders not yet delivered can be sent out');
    if (await Job.exists({ order: order._id, type: 'delivery', status: { $in: ['open', 'assigned'] } })) throw new InputError('A delivery is already scheduled for this order');
  }
  const job = await Job.create({
    jobNo: await nextJobNo(), type,
    customerName: order?.customerName || text(b.customerName, 60, 'the customer name', true),
    customerPhone: order?.customerPhone || normalizePhone(b.customerPhone),
    address: text(b.address ?? order?.address, 200, 'the address', true),
    slot: text(b.slot, 60, 'time slot'), notes: text(b.notes, 200, 'notes'),
    source: 'shop', status: 'open', order: order?._id, orderNo: order?.orderNo,
    history: [{ status: 'open', by: me(req) }], createdBy: me(req),
  });
  if (order && !order.address) await Order.updateOne({ _id: order._id }, { $set: { address: job.address } });
  res.status(201).json(jobView(job.toObject(), await customerLang(job.customerPhone)));
}));

app.post('/api/jobs/:id/assign', needLogin, wrap(async (req, res) => {
  const j = await Job.findOne({ _id: oid(req.params.id, 'Job'), status: { $in: ['open', 'assigned'] } });
  if (!j) throw new InputError('This job is already closed');
  let to;
  if (req.user.role === 'owner' && req.body?.userId) {
    const u = await User.findOne({ _id: oid(req.body.userId, 'Staff member'), active: true }).lean();
    if (!u || !worksHere(u)) throw new InputError('Staff member not found');
    to = { id: u._id, name: u.name };
  } else if (req.user.role === 'owner' && req.body?.userId === null) {
    to = null;
  } else {
    if (j.assignedTo?.id && String(j.assignedTo.id) !== String(req.user._id)) throw new InputError(`Already taken by ${j.assignedTo.name}`);
    to = me(req); // staff take the job themselves
  }
  j.assignedTo = to || undefined;
  j.status = to ? 'assigned' : 'open';
  j.history.push({ status: j.status, by: me(req), note: to ? `Assigned to ${to.name}` : 'Unassigned' });
  await j.save();
  if (to && j.type === 'delivery' && j.order) later(async () => { const o = await Order.findById(j.order).lean(); if (o) await msg.outForDelivery(o, to.name); });
  res.json(jobView(j.toObject(), await customerLang(j.customerPhone)));
}));

app.post('/api/jobs/:id/close', needLogin, wrap(async (req, res) => {
  const status = req.body?.status === 'cancelled' ? 'cancelled' : 'done';
  const j = await Job.findOne({ _id: oid(req.params.id, 'Job'), status: { $in: ['open', 'assigned'] } });
  if (!j) throw new InputError('This job is already closed');
  if (status === 'done' && j.type === 'pickup') throw new InputError('Close a pickup by making its bill');
  if (status === 'done' && j.type === 'delivery' && j.order) {
    const o = await setStatus(j.order, 'delivered', me(req), `Delivered by ${req.user.name}`);
    if (!o && !(await Order.exists({ _id: j.order, status: 'delivered' }))) throw new InputError("The order can't be marked delivered");
    if (o) later(() => msg.feedback(req, o));
  }
  j.status = status;
  if (!j.assignedTo?.id) j.assignedTo = me(req);
  j.history.push({ status, by: me(req), note: text(req.body?.note, 120, 'note') || undefined });
  await j.save();
  res.json(jobView(j.toObject(), await customerLang(j.customerPhone)));
}));

// ---------- customer portal: public pickup booking ----------
// A customer who taps Book twice, retries on a bad network, or books again within 30 minutes gets the booking
// they already have instead of a second pickup. Two copies of the same request are caught by clientId.
const pickBranch = (v) => (isBranch(v) ? v : HOME); // pages saved on a phone before there were branches send none
const cleanClientId = (v) => (/^[\w-]{8,64}$/.test(String(v || '')) ? String(v) : undefined);
async function existingBooking(phone, clientId) {
  if (clientId) {
    const same = await Job.findOne({ clientId }).lean();
    if (same) return same;
  }
  return Job.findOne({ customerPhone: phone, type: 'pickup', source: 'customer', status: { $in: ['open', 'assigned'] },
    createdAt: { $gte: new Date(Date.now() - 30 * 60 * 1000) } }).sort({ createdAt: -1 }).lean();
}
async function createBooking(data) {
  try { return { job: await Job.create(data), fresh: true }; } catch (e) {
    if (e?.code === 11000 && data.clientId) { const job = await Job.findOne({ clientId: data.clientId }).lean(); if (job) return { job, fresh: false }; }
    throw e;
  }
}
app.post('/api/public/book', rateLimit({ windowMs: 60 * 60 * 1000, limit: lim(5), standardHeaders: true, legacyHeaders: false }), wrap(async (req, res) => {
  const b = req.body || {};
  if (b.website) return res.status(201).json({ jobNo: 'OK' }); // bots fill hidden fields
  const name = text(b.name, 60, 'your name', true), phone = normalizePhone(b.phone);
  const address = text(b.address, 200, 'your address', true), slot = text(b.slot, 60, 'time slot'), notes = text(b.notes, 200, 'notes');
  const clientId = cleanClientId(b.clientId);
  return inBranch(pickBranch(b.branch), async () => {
  let job = await existingBooking(phone, clientId);
  const duplicate = Boolean(job);
  if (!job) {
    const made = await createBooking({ jobNo: await nextJobNo(), type: 'pickup', source: 'customer', status: 'open', clientId,
      customerName: name, customerPhone: phone, address, slot, notes, history: [{ status: 'open', note: 'Booked online by the customer' }] });
    job = made.job;
    if (made.fresh) {
      await Customer.updateOne({ phone: job.customerPhone }, { $setOnInsert: { name: job.customerName, addresses: [job.address] } }, { upsert: true }).catch(() => {});
      if (LANGS.includes(b.lang)) await setCustomerLang(job.customerPhone, b.lang).catch(() => {});
      later(() => msg.pickup(job));
      later(() => msg.shop('pickup booking', job.jobNo, job.customerName, job.customerPhone, `${job.slot || 'earliest slot'} · ${job.address}${job.notes ? ` · ${job.notes}` : ''}`));
    }
  }
  const s = await shop();
  const shopPhone = String(s.phone || '').replace(/\D/g, '').slice(-10);
  res.status(duplicate ? 200 : 201).json({
    jobNo: job.jobNo, slot: job.slot, duplicate,
    waShop: shopPhone.length === 10 ? whatsappLink(shopPhone, `Hi Washbae, I just booked a pickup (${job.jobNo}) for ${job.slot || 'the earliest slot'}.`) : null,
  });
  });
}));
const branchList = () => Promise.all(BRANCHES.map(async ({ code, name }) => { const x = await shop(code); return { code, name, address: x.address, phone: x.phone, hours: x.hours || '' }; }));
app.get('/api/public/shop', wrap(async (req, res) => {
  const s = await shop();
  res.json({ branches: await branchList(), shopName: s.shopName, phone: s.phone, address: s.address, hours: s.hours || '', logoV: s.logoAt ? new Date(s.logoAt).getTime() : 0, otp: otpEnabled(), email: emailOn(), google: googleOn(), payments: integrations().payments });
}));

// ---------- printable QR tag ----------
app.get('/tag/:id', wrap(async (req, res) => {
  if (!req.user) return res.redirect('/#/login');
  const o = await Order.findById(oid(req.params.id)).lean();
  if (!o) throw new InputError('Order not found');
  const pieces = o.items.reduce((n, i) => n + i.qty, 0);
  const copies = Math.min(Math.max(Number(req.query.copies) || 1, 1), 60);
  const svg = await QRCode.toString(`${origin(req)}/#/order/${o._id}`, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' });
  const e = escapeHtml;
  const tag = (i) => `<div class="tag"><div class="qr">${svg}</div><div class="meta"><b>${e(o.orderNo)}</b><span>${e(o.customerName)}</span>
    <span>${copies > 1 ? `Piece ${i + 1} of ${copies}` : `${pieces} pcs`}</span><span>Ready ${formatDate(o.dueDate)}</span></div></div>`;
  res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Tags ${e(o.orderNo)}</title><link rel="stylesheet" href="/fonts.css"><link rel="stylesheet" href="/tag.css?v=5"></head><body>
<div class="bar no-print"><b>${e(o.orderNo)}</b> · ${copies} tag${copies > 1 ? 's' : ''}
<a href="/tag/${o._id}?copies=${pieces}">One per piece (${pieces})</a><a href="/tag/${o._id}">One tag</a><button id="print">Print</button><a href="/#/order/${o._id}">Back</a></div>
<div class="sheet">${Array.from({ length: copies }, (_, i) => tag(i)).join('')}</div><script src="/print.js"></script></body></html>`);
}));

// ---------- customer portal (/my): login with mobile + any bill or booking number ----------
const needCustomer = (req, res, next) => (req.customer ? next() : res.status(401).json({ error: 'Please log in' }));
const custLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: lim(10), standardHeaders: true, legacyHeaders: false });
app.get('/api/public/prices', wrap(async (req, res) => {
  res.json(await inBranch(pickBranch(req.query.branch), async () => Price.find({ active: true }).sort({ sort: 1, group: 1, name: 1 }).select('-_id group name pricePaise days').lean()));
}));
async function customerLogin(req, res, phone) {
  const last = (await Order.findOne({ customerPhone: phone }).sort({ createdAt: -1 }).select('customerName address').lean())
    || (await Job.findOne({ customerPhone: phone }).sort({ createdAt: -1 }).select('customerName address').lean());
  await Customer.updateOne({ phone }, { $set: { lastLoginAt: new Date() }, $setOnInsert: { name: last?.customerName || '', addresses: last?.address ? [last.address] : [] } }, { upsert: true });
  if (req.lang) await setCustomerLang(phone, req.lang);
  res.clearCookie('wa', COOKIE).cookie('wc', `${phone}.${custSig(phone)}`, COOKIE).json({ ok: true });
}
// Asking for and checking a code, for a mobile number ("9842…") or an email address ("email:…").
async function newCode(who) {
  if (await Otp.exists({ phone: who, createdAt: { $gt: new Date(Date.now() - 60000) } })) throw new InputError('A code was just sent. Wait a minute before asking again.');
  if ((await Otp.countDocuments({ phone: who, createdAt: { $gt: new Date(Date.now() - 3600000) } })) >= 5) throw new InputError('Too many codes. Try again in an hour.');
  const code = String(randomInt(100000, 1000000));
  return { code, otp: await Otp.create({ phone: who, hash: hmac(`otp|${who}|${code}`), expiresAt: new Date(Date.now() + 10 * 60000) }) };
}
async function checkCode(who, given, req) {
  const code = String(given || '').replace(/\D/g, '');
  // The try is counted before the code is compared, so tries sent at the same moment cannot get extra guesses.
  const otp = await Otp.findOneAndUpdate({ phone: who, expiresAt: { $gt: new Date() }, attempts: { $lt: 5 } }, { $inc: { attempts: 1 } }, { sort: { createdAt: -1 }, new: true, lean: true });
  if (!otp) throw new InputError('The code has expired. Ask for a new one.');
  if (!(code.length === 6 && same(otp.hash, hmac(`otp|${who}|${code}`)))) {
    audit({ action: 'Customer login code wrong', kind: 'security', by: { name: `customer ${who.replace('email:', '')}`, role: 'customer' }, ip: req.ip, ok: false });
    throw new InputError('Wrong code. Check the latest message and try again.');
  }
  await Otp.deleteMany({ phone: who });
}
async function sendPhoneCode(req, phone) {
  const { code, otp } = await newCode(phone);
  const sent = await sendOtp(phone, code, fetch, req.lang || await customerLang(phone));
  if (!sent.ok) {
    await Otp.deleteOne({ _id: otp._id });
    console.error('OTP send failed:', sent.error);
    throw new InputError("Couldn't send the code. Please try again in a minute.");
  }
  audit({ action: 'Customer login code sent', kind: 'security', by: { name: `customer ${phone}`, role: 'customer' }, ip: req.ip, summary: `by ${sent.via}` });
  return sent.via;
}
// Bill numbers run in order, so a number gets only 6 wrong guesses an hour, from anywhere.
const refTries = new Map();
async function ownsBill(phone, refText) {
  const t = refTries.get(phone);
  if (t && t.until > Date.now() && t.n >= lim(6)) throw new InputError('Too many tries. Please wait an hour, or ask at the shop.');
  const ref = String(refText || '').trim().toUpperCase().replace(/\s/g, '').slice(0, 12);
  const ok = /^W[BT]-\d+$/.test(ref) ? await Order.exists({ customerPhone: phone, orderNo: ref })
    : /^T?J-\d+$/.test(ref) ? await Job.exists({ customerPhone: phone, jobNo: ref }) : null;
  if (ok) { refTries.delete(phone); return true; }
  if (refTries.size > 5000) refTries.clear();
  refTries.set(phone, t && t.until > Date.now() ? { ...t, n: t.n + 1 } : { n: 1, until: Date.now() + 3600000 });
  return false;
}

// ---------- customer accounts by email or Google ----------
const googleRedirect = (req) => `${origin(req)}/api/my/google/callback`;
async function accountLogin(req, res, { email, name = '', google = false, link = false }) {
  const linkTo = link && req.customer ? req.customer : null; // "add an email login" from inside a phone login
  let a = await Account.findOneAndUpdate({ email }, { $set: { lastLoginAt: new Date(), ...(google ? { google: true } : {}) }, $setOnInsert: { name } }, { upsert: true, new: true, lean: true });
  if (linkTo && a.phone && a.phone !== linkTo) throw new InputError('This email already belongs to another account');
  if (!a.phone) {
    // Staff wrote this email on exactly one customer's bill: it is theirs.
    const known = linkTo ? [] : await Customer.find({ email }).select('phone').limit(2).lean();
    const phone = linkTo || (known.length === 1 ? known[0].phone : null);
    if (phone) a = await linkAccount(a._id, phone) || a;
  }
  if (a.phone) {
    await Customer.updateOne({ phone: a.phone }, { $set: { lastLoginAt: new Date() } });
    if (req.lang) await setCustomerLang(a.phone, req.lang);
  }
  audit({ action: 'Customer logged in', kind: 'security', by: { name: `customer ${email}`, role: 'customer' }, ip: req.ip, summary: google ? 'with Google' : 'with an email code' });
  res.clearCookie('wc', COOKIE).cookie('wa', `${a._id}.${hmac(`acct|${a._id}`)}`, COOKIE);
}
app.post('/api/my/email/otp', custLimit, wrap(async (req, res) => {
  if (!emailOn()) throw new InputError('Email login is not set up yet');
  const email = normalizeEmail(req.body?.email);
  const s = await shop();
  const { code, otp } = await newCode(`email:${email}`);
  const r = await sendEmail({ to: email, ...codeEmail(code, { lang: req.lang || 'en', shop: s }), shopName: s.shopName });
  if (!r.ok) {
    await Otp.deleteOne({ _id: otp._id });
    console.error('Email code failed:', r.error);
    throw new InputError("Couldn't send the code. Please try again in a minute.");
  }
  audit({ action: 'Customer login code sent', kind: 'security', by: { name: `customer ${email}`, role: 'customer' }, ip: req.ip, summary: 'by email' });
  res.json({ via: 'email' });
}));
app.post('/api/my/email/verify', custLimit, wrap(async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  await checkCode(`email:${email}`, req.body?.code, req);
  await accountLogin(req, res, { email, link: Boolean(req.body?.link) });
  res.json({ ok: true });
}));
app.get('/api/my/google', custLimit, (req, res) => {
  if (!googleOn()) return res.redirect('/my');
  const state = randomBytes(18).toString('base64url'), nonce = randomBytes(18).toString('base64url');
  const ref = /^(W[BT]|T?J)-\d{1,8}$/.test(String(req.query.ref || '')) ? req.query.ref : '';
  res.cookie('wg', `${state}|${nonce}|${req.query.link ? 1 : 0}|${ref}`, { ...COOKIE, maxAge: 10 * 60 * 1000 });
  res.redirect(googleUrl({ redirectUri: googleRedirect(req), state, nonce }));
});
app.get('/api/my/google/callback', custLimit, wrap(async (req, res) => {
  const [state, nonce, link, ref] = String(req.cookies.wg || '').split('|');
  res.clearCookie('wg', COOKIE);
  const back = (q) => res.redirect(`/my${q}`);
  if (!state || !same(state, String(req.query.state || '')) || !req.query.code) return back('?gerr=1');
  try {
    const p = await googleProfile({ code: String(req.query.code), redirectUri: googleRedirect(req), nonce });
    if (!p) return back('?gerr=1');
    await accountLogin(req, res, { ...p, google: true, link: link === '1' });
    back(ref ? `?ref=${ref}` : '');
  } catch (e) {
    console.error('Google sign-in:', e.message);
    back(e instanceof InputError ? '?gerr=2' : '?gerr=1');
  }
}));
// Links a mobile number to an email login: a code sent to the number when codes are on, otherwise any bill number.
// Without proof the number is only kept as a claim, and the answer never says whether that number has bills here.
app.post('/api/my/phone', custLimit, wrap(async (req, res) => {
  const a = req.account;
  if (!a) return res.status(401).json({ error: 'Please log in' });
  if (a.phone) throw new InputError('Your mobile number is already linked. Ask the shop to change it.');
  const phone = normalizePhone(req.body?.phone);
  const name = text(req.body?.name || a.name, 60, 'your name', true);
  if (otpEnabled() && !req.body?.code) {
    const via = await sendPhoneCode(req, phone);
    await Account.updateOne({ _id: a._id }, { $set: { name, claimPhone: phone } });
    return res.json({ need: 'code', via });
  }
  let proven = false;
  if (otpEnabled()) { await checkCode(phone, req.body.code, req); proven = true; } else if (String(req.body?.ref || '').trim()) {
    proven = await ownsBill(phone, req.body.ref);
    if (!proven) throw new InputError("That number and bill don't match. Use a bill number (WB-…) or booking number (J-…) sent to this mobile.");
  }
  await Account.updateOne({ _id: a._id }, { $set: { name, claimPhone: phone } });
  if (!proven) return res.json({ pending: true });
  await linkAccount(a._id, phone);
  if (req.lang) await setCustomerLang(phone, req.lang);
  res.json({ linked: true });
}));
// One-time code by WhatsApp or SMS. Works for new customers too: verifying the code creates their account.
app.post('/api/my/otp', custLimit, wrap(async (req, res) => {
  if (!otpEnabled()) throw new InputError('Login codes are not set up yet');
  const phone = normalizePhone(req.body?.phone);
  res.json({ via: await sendPhoneCode(req, phone) });
}));
app.post('/api/my/verify', custLimit, wrap(async (req, res) => {
  const phone = normalizePhone(req.body?.phone);
  await checkCode(phone, req.body?.code, req);
  audit({ action: 'Customer logged in', kind: 'security', by: { name: `customer ${phone}`, role: 'customer' }, ip: req.ip });
  await customerLogin(req, res, phone);
}));
app.post('/api/my/login', custLimit, wrap(async (req, res) => {
  if (otpEnabled()) throw new InputError('Log in with the code we send to your mobile');
  const phone = normalizePhone(req.body?.phone);
  const ok = await ownsBill(phone, req.body?.ref);
  if (!ok) return res.status(401).json({ error: tr(req.lang, "That number and bill don't match. Use a bill number (WB-…) or booking number (J-…) sent to this mobile.") });
  await customerLogin(req, res, phone);
}));
app.post('/api/my/logout', (req, res) => res.clearCookie('wc', COOKIE).clearCookie('wa', COOKIE).json({ ok: true }));
const needAccount = (req, res, next) => (req.customer || req.account ? next() : res.status(401).json({ error: 'Please log in' }));
app.get('/api/my', needAccount, wrap(async (req, res) => {
  const phone = req.customer;
  const s = await shop();
  if (!phone) { // an email login that is not linked to a mobile number yet
    const a = req.account;
    return res.json({
      needsPhone: true, branches: await branchList(), otp: otpEnabled(), profile: { phone: '', email: a.email, name: a.name || '', claimPhone: a.claimPhone || '', addresses: [], lang: req.lang || '' },
      shop: { shopName: s.shopName, phone: s.phone, address: s.address, hours: s.hours || '', logoV: s.logoAt ? new Date(s.logoAt).getTime() : 0 },
      duePaise: 0, orders: [], payments: [],
      bookings: await Job.find({ account: a._id, type: 'pickup', status: { $in: ['open', 'assigned'] } }).sort({ createdAt: -1 }).select('jobNo slot status address createdAt branch').lean().then((l) => l.map((j) => ({ ...j, branch: branchOf(j) }))),
    });
  }
  const [c, orders, jobs] = await Promise.all([
    Customer.findOne({ phone }).lean(),
    Order.find({ customerPhone: phone }).sort({ createdAt: -1 }).limit(100)
      .select('orderNo customerName createdAt status stage shelf totalPaise paidPaise balancePaise token payments items.qty items.name feedback dueDate address branch').lean(),
    Job.find({ customerPhone: phone, type: 'pickup', status: { $in: ['open', 'assigned'] } }).sort({ createdAt: -1 }).select('jobNo slot status address createdAt branch').lean().then((l) => l.map((j) => ({ ...j, branch: branchOf(j) }))),
  ]);
  const duePaise = orders.filter((o) => o.status !== 'cancelled').reduce((n, o) => n + o.balancePaise, 0);
  // Each branch is paid at its own UPI ID.
  const pay = [];
  for (const { code, name } of BRANCHES) {
    const due = orders.filter((o) => o.status !== 'cancelled' && branchOf(o) === code).reduce((n, o) => n + o.balancePaise, 0);
    const x = await shop(code);
    if (due > 0) pay.push({ branch: code, name, duePaise: due, url: x.upiId ? upiLink(x.upiId, x.shopName, due, 'Dues') : null });
  }
  const open = orders.filter((o) => ['received', 'ready'].includes(o.status)).map((o) => o._id);
  const deliveries = new Map((await Job.find({ order: { $in: open }, type: 'delivery', status: { $in: ['open', 'assigned'] } }).select('order status slot').lean()).map((j) => [String(j.order), { status: j.status, slot: j.slot }]));
  const logins = (await Account.find({ phone }).select('email google').lean()).map((a) => ({ email: a.email, google: a.google }));
  res.json({
    profile: { phone, name: c?.name || orders[0]?.customerName || '', addresses: c?.addresses || [], promos: c?.promos !== false, lang: c?.lang || '', email: c?.email || '', emailUpdates: c?.emailUpdates !== false, logins },
    canEmail: emailOn(), canGoogle: googleOn(),
    shop: { shopName: s.shopName, phone: s.phone, address: s.address, hours: s.hours || '', logoV: s.logoAt ? new Date(s.logoAt).getTime() : 0 },
    duePaise, pay, branches: await branchList(),
    orders: orders.map(({ token, payments, items, ...o }) => ({ ...o, branch: branchOf(o), items: items.map((i) => ({ name: i.name, qty: i.qty })), delivery: deliveries.get(String(o._id)) || null, pdfUrl: `/b/${token}/pdf`, pieces: items.reduce((n, i) => n + i.qty, 0), billUrl: `/b/${token}` })),
    payments: orders.flatMap((o) => (o.payments || []).map((p) => ({ orderNo: o.orderNo, receiptNo: p.receiptNo, amountPaise: p.amountPaise, mode: p.mode, at: p.at })))
      .sort((a, b) => new Date(b.at) - new Date(a.at)),
    bookings: jobs,
  });
}));
app.patch('/api/my/profile', needCustomer, wrap(async (req, res) => {
  const b = req.body || {};
  const set = {};
  if (b.name !== undefined) set.name = text(b.name, 60, 'your name', true);
  if (b.addresses !== undefined) {
    if (!Array.isArray(b.addresses) || b.addresses.length > 3) throw new InputError('Up to 3 addresses');
    set.addresses = b.addresses.map((a) => text(a, 200, 'address')).filter(Boolean);
  }
  if (b.promos !== undefined) set.promos = Boolean(b.promos);
  if (b.emailUpdates !== undefined) set.emailUpdates = Boolean(b.emailUpdates);
  await Customer.updateOne({ phone: req.customer }, { $set: set }, { upsert: true });
  if (b.lang !== undefined) await setCustomerLang(req.customer, b.lang);
  res.json({ ok: true });
}));
app.post('/api/my/book', needAccount, rateLimit({ windowMs: 60 * 60 * 1000, limit: lim(5), standardHeaders: true, legacyHeaders: false }), wrap(async (req, res) => {
  const b = req.body || {};
  const phone = req.customer || req.account.claimPhone;
  if (!phone) throw new InputError('Add your mobile number first');
  const c = req.customer ? await Customer.findOne({ phone }).lean() : { name: req.account.name };
  const clientId = cleanClientId(b.clientId);
  return inBranch(pickBranch(b.branch), async () => {
  const found = await existingBooking(phone, clientId);
  if (found) return res.json({ jobNo: found.jobNo, slot: found.slot, duplicate: true });
  const { job, fresh } = await createBooking({
    jobNo: await nextJobNo(), type: 'pickup', source: 'customer', status: 'open', clientId,
    customerName: text(b.name || c?.name, 60, 'your name', true), customerPhone: phone, account: req.account?._id,
    address: text(b.address, 200, 'the pickup address', true), slot: text(b.slot, 60, 'time slot'), notes: text(b.notes, 200, 'notes'),
    history: [{ status: 'open', note: 'Booked by the customer in My account' }],
  });
  if (!fresh) return res.json({ jobNo: job.jobNo, slot: job.slot, duplicate: true });
  later(() => msg.pickup(job));
  later(() => msg.shop('pickup booking', job.jobNo, job.customerName, job.customerPhone, `${job.slot || 'earliest slot'} · ${job.address}${job.notes ? ` · ${job.notes}` : ''}`));
  res.status(201).json({ jobNo: job.jobNo, slot: job.slot });
  });
}));
// "Bring it to my door": the customer asks for home delivery of an order still with the shop.
app.post('/api/my/orders/:orderNo/deliver', needCustomer, custLimit, wrap(async (req, res) => {
  const b = req.body || {};
  const o = await Order.findOne({ customerPhone: req.customer, orderNo: String(req.params.orderNo), status: { $in: ['received', 'ready'] } }).lean();
  if (!o) throw new InputError('This order cannot be delivered. Please call the shop.');
  return inBranch(branchOf(o), async () => {
  const address = text(b.address, 200, 'your address', true), slot = text(b.slot, 60, 'time slot');
  if (await Job.exists({ order: o._id, type: 'delivery', status: { $in: ['open', 'assigned'] } })) throw new InputError('Home delivery is already booked for this order');
  // One request per order, even when two taps arrive together: the id is the same for both.
  const nth = await Job.countDocuments({ order: o._id, type: 'delivery', status: { $in: ['done', 'cancelled'] } });
  const { job, fresh } = await createBooking({ jobNo: await nextJobNo(), type: 'delivery', source: 'customer', status: 'open', clientId: `deliver-${o._id}-${nth}`,
    customerName: o.customerName, customerPhone: o.customerPhone, address, slot, order: o._id, orderNo: o.orderNo, account: req.account?._id,
    history: [{ status: 'open', note: 'Asked for by the customer in My account' }] });
  if (!fresh) throw new InputError('Home delivery is already booked for this order');
  if (!o.address) await Order.updateOne({ _id: o._id }, { $set: { address } });
  later(() => msg.shop('home delivery request', o.orderNo, o.customerName, o.customerPhone, `${slot || 'earliest slot'} · ${address}`));
  res.status(201).json({ jobNo: job.jobNo, slot: job.slot });
  });
}));
app.post('/api/my/bookings/:jobNo/cancel', needAccount, custLimit, wrap(async (req, res) => {
  const mine = req.customer ? { customerPhone: req.customer } : { account: req.account._id };
  const j = await Job.findOneAndUpdate({ ...mine, jobNo: String(req.params.jobNo), type: 'pickup', status: { $in: ['open', 'assigned'] } },
    { $set: { status: 'cancelled' }, $push: { history: { status: 'cancelled', note: 'Cancelled by the customer' } } }, { new: true, lean: true });
  if (!j) throw new InputError('This pickup is already done or cancelled');
  later(() => inBranch(branchOf(j), () => msg.shop('pickup cancelled', j.jobNo, j.customerName, j.customerPhone, `${j.slot || 'earliest slot'} · ${j.address}`)));
  res.json({ jobNo: j.jobNo });
}));
async function saveFeedback(filter, rating, comment) {
  const r = Number(rating);
  if (!Number.isInteger(r) || r < 1 || r > 5) throw new InputError('Pick 1 to 5 stars');
  const o = await Order.findOneAndUpdate({ ...filter, status: 'delivered', 'feedback.rating': { $exists: false } },
    { $set: { feedback: { rating: r, comment: text(comment, 300, 'comment'), at: new Date() } } }, { new: true, lean: true });
  if (!o) throw new InputError('You can rate an order once, after it is delivered');
  return o;
}
app.post('/api/my/feedback', needCustomer, wrap(async (req, res) => {
  await saveFeedback({ customerPhone: req.customer, orderNo: String(req.body?.orderNo || '') }, req.body?.rating, req.body?.comment);
  res.json({ ok: true });
}));

// Razorpay also calls this directly, so the payment is recorded even if the customer closes the page.
app.post('/api/razorpay/webhook', wrap(async (req, res) => {
  if (!verifyWebhook(req.rawBody, req.get('x-razorpay-signature'))) return res.status(400).json({ error: 'Bad signature' });
  const event = String(req.body?.event || '');
  const link = req.body?.payload?.payment_link?.entity;
  const pay = req.body?.payload?.payment?.entity;
  const orderId = String(link?.notes?.orderId || pay?.notes?.orderId || '');
  const base = { event, paymentId: pay?.id, linkId: link?.id, orderId, method: pay?.method, via: 'webhook' };
  const paidFor = mongoose.isValidObjectId(orderId) ? await Order.findById(orderId).select('branch').lean() : null;
  return inBranch(paidFor ? branchOf(paidFor) : null, async () => {
  const orderNo = async () => (mongoose.isValidObjectId(orderId) ? (await Order.findById(orderId, { orderNo: 1 }).lean())?.orderNo : undefined);
  if (event === 'payment_link.paid') {
    const amount = Number(pay?.amount || link?.amount_paid);
    const r = await recordOnline(req, orderId, pay?.id, amount);
    await logPayment({ ...base, key: `paid:${pay?.id || link?.id}`, outcome: r.outcome, amountPaise: amount, orderNo: r.orderNo || await orderNo(), receiptNo: r.receiptNo });
    if (r.outcome === 'unmatched') later(() => msg.shop('unmatched payment', pay?.id || link?.id || '-', pay?.email || '-', pay?.contact || '-', `${rupees(amount)} paid online but no bill matched. Check Payments check.`));
  } else if (event === 'payment.failed') {
    await logPayment({ ...base, key: `failed:${pay?.id}`, outcome: 'failed', amountPaise: Number(pay?.amount) || 0, orderNo: await orderNo(),
      reason: String(pay?.error_description || pay?.error_reason || 'Payment failed').slice(0, 200) });
  } else if (event === 'payment_link.expired' || event === 'payment_link.cancelled') {
    await logPayment({ ...base, key: `${event}:${link?.id}`, outcome: event.endsWith('expired') ? 'expired' : 'cancelled', amountPaise: Number(link?.amount) || 0, orderNo: await orderNo() });
  } else if (event) {
    await logPayment({ ...base, key: `${event}:${pay?.id || link?.id || Date.now()}`, outcome: 'other', amountPaise: Number(pay?.amount || link?.amount) || 0 });
  }
  res.json({ ok: true });
  });
}));

// ---------- system health (owner) and problems reported by the app ----------
app.post('/api/client-error', rateLimit({ windowMs: 15 * 60 * 1000, limit: lim(30), standardHeaders: true, legacyHeaders: false }), (req, res) => {
  const b = req.body || {};
  if (req.user) ErrorLog.create({ source: 'app', message: String(b.message || '').slice(0, 300), where: String(b.where || '').slice(0, 120), user: req.user.name }).catch(() => {});
  res.json({ ok: true });
});
app.get('/api/system', needLogin, needOwner, wrap(async (req, res) => {
  const s = await Settings.findById('shop').select('+backupKeyHash lastBackupAt').lean();
  const week = new Date(Date.now() - 7 * 86400000);
  const t0 = Date.now();
  await mongoose.connection.db.admin().ping().catch(() => null);
  const dbPingMs = Date.now() - t0;
  const [errors, dbStats, waFailed, waSent, payFailed, unmatched, openIssues, audit7] = await Promise.all([
    ErrorLog.find({ at: { $gte: week } }).sort({ at: -1 }).limit(50).lean(),
    mongoose.connection.db.stats().catch(() => null),
    Notice.find({ ok: false, at: { $gte: week }, error: { $not: /not set up|Test copy/ } }).select('kind channel to phone ref error at').sort({ at: -1 }).limit(20).lean(),
    Notice.countDocuments({ ok: true, at: { $gte: week } }),
    PaymentEvent.countDocuments({ outcome: 'failed', at: { $gte: week } }),
    PaymentEvent.countDocuments({ outcome: 'unmatched' }),
    Issue.countDocuments({ status: 'open' }),
    AuditLog.countDocuments({ kind: 'security', ok: false, at: { $gte: week } }),
  ]);
  const all = [...timing.values()].flatMap((t) => t.recent);
  const routes = [...timing].map(([route, t]) => ({ route, calls: t.n, errors: t.errors, p50: pct(t.recent, 0.5), p95: pct(t.recent, 0.95) }))
    .sort((a, b) => b.p95 - a.p95).slice(0, 12);
  res.json({
    version: String(process.env.RENDER_GIT_COMMIT || 'dev').slice(0, 7), uptimeMin: Math.round(process.uptime() / 60),
    backupKey: Boolean(s?.backupKeyHash), lastBackupAt: s?.lastBackupAt || null,
    dbMB: dbStats ? Math.round(((dbStats.dataSize || 0) + (dbStats.indexSize || 0)) / 1048576 * 10) / 10 : null, dbLimitMB: 512,
    errors, dbPingMs, dbState: mongoose.connection.readyState === 1 ? 'connected' : 'not connected',
    speed: { since: new Date(started), calls: all.length, p50: pct(all, 0.5), p95: pct(all, 0.95), routes },
    whatsapp: { sent: waSent, failed: waFailed.length, recentFailures: waFailed.slice(0, 8) },
    payments: { failed: payFailed, unmatched }, openIssues, failedLogins: audit7,
  });
}));
// Move-in: bring existing customers over from a CSV (name, phone, address). Existing customers are left as they are.
app.post('/api/customers/import', needLogin, needOwner, wrap(async (req, res) => {
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
  if (!rows.length) throw new InputError('No rows to import');
  if (rows.length > 5000) throw new InputError('Import up to 5000 customers at a time');
  const ops = [];
  const bad = [];
  const seen = new Set();
  rows.forEach((r, i) => {
    let phone;
    try { phone = normalizePhone(r.phone); } catch { bad.push(i + 1); return; }
    if (seen.has(phone)) return;
    seen.add(phone);
    const name = String(r.name || '').trim().slice(0, 60);
    const address = String(r.address || '').trim().slice(0, 200);
    ops.push({ updateOne: { filter: { phone }, update: { $setOnInsert: { phone, name, addresses: address ? [address] : [] } }, upsert: true } });
  });
  const result = ops.length ? await Customer.bulkWrite(ops, { ordered: false }) : { upsertedCount: 0 };
  res.json({ added: result.upsertedCount || 0, existing: ops.length - (result.upsertedCount || 0), skipped: bad.length, badRows: bad.slice(0, 20) });
}));

// ---------- customer issues ----------
async function createIssue({ phone, name, order, topic, message }) {
  if (!ISSUE_TOPICS.includes(topic)) throw new InputError('Choose what the problem is about');
  const msgText = text(message, 600, 'what happened', true);
  const open = await Issue.countDocuments({ customerPhone: phone, status: 'open' });
  if (open >= 5) throw new InputError('You already have 5 open issues. The shop will call you soon.');
  const issue = await Issue.create({ issueNo: await nextIssueNo(), customerPhone: phone, customerName: name || order?.customerName || '',
    orderNo: order?.orderNo, order: order?._id, topic, message: msgText });
  if (order) await GarmentPhoto.updateMany({ order: order._id }, { $set: { claim: true, expiresAt: new Date(Date.now() + 90 * 86400000) } });
  later(() => msg.shop('customer issue', issue.issueNo, issue.customerName || '-', phone, `${topic}${order ? ` · ${order.orderNo}` : ''}: ${msgText.slice(0, 200)}`));
  return issue;
}
app.post('/api/my/issues', needCustomer, custLimit, wrap(async (req, res) => {
  const b = req.body || {};
  const order = b.orderNo ? await Order.findOne({ customerPhone: req.customer, orderNo: String(b.orderNo) }).lean() : null;
  if (b.orderNo && !order) throw new InputError('That order is not on your account');
  const c = await Customer.findOne({ phone: req.customer }).lean();
  // Not about one order: it goes to the branch they used last.
  const at = order || await Order.findOne({ customerPhone: req.customer }).sort({ createdAt: -1 }).select('branch').lean();
  const issue = await inBranch(branchOf(at), () => createIssue({ phone: req.customer, name: c?.name, order, topic: b.topic, message: b.message }));
  res.status(201).json({ issueNo: issue.issueNo });
}));
app.post('/b/:token/issue', custLimit, wrap(async (req, res) => {
  const o = await findByToken(String(req.params.token));
  if (!o) return res.status(404).send('Bill not found');
  try {
    const issue = await createIssue({ phone: o.customerPhone, order: o, topic: req.body?.topic, message: req.body?.message });
    audit({ action: 'Customer reported a problem', kind: 'customer', by: { name: `customer ${o.customerPhone}`, role: 'customer' }, ip: req.ip, ref: issue.issueNo, summary: `${issue.topic} · ${o.orderNo}` });
    res.redirect(303, `/b/${o.token}?issue=${encodeURIComponent(issue.issueNo)}#issue`);
  } catch (e) {
    if (e instanceof InputError) return res.redirect(303, `/b/${o.token}?issueerr=${encodeURIComponent(e.message.slice(0, 120))}#issue`);
    throw e;
  }
}));
app.get('/api/issues', needLogin, wrap(async (req, res) => {
  const status = req.query.status === 'resolved' ? 'resolved' : 'open';
  const list = await Issue.find({ status }).sort({ createdAt: status === 'open' ? 1 : -1 }).limit(200).lean();
  const photos = await GarmentPhoto.find({ order: { $in: list.map((i) => i.order).filter(Boolean) } }).sort({ at: 1 }).select('order note at by').lean();
  res.json(list.map((i) => ({ ...i, photos: photos.filter((p) => String(p.order) === String(i.order)) })));
}));
app.post('/api/issues/:id', needLogin, wrap(async (req, res) => {
  const resolution = text(req.body?.resolution, 200, 'what was done', true);
  const i = await Issue.findOneAndUpdate({ _id: oid(req.params.id, 'Issue'), status: 'open' },
    { $set: { status: 'resolved', resolution, resolvedBy: me(req), resolvedAt: new Date() } }, { new: true, lean: true });
  if (!i) throw new InputError('Already resolved');
  res.json(i);
}));

mountBooks(app, { wrap, needLogin, needOwner, text, me, shop, resetShop });

// ---------- public bill + live tracking page (the WhatsApp link) ----------
const STAGE_LABEL = { received: 'Received', washing: 'Washing', drycleaning: 'Dry cleaning', drying: 'Drying', ironing: 'Ironing', packing: 'Packing', shelf: 'Ready' };
async function findByToken(token) {
  return /^[\w-]{20,30}$/.test(token) ? Order.findOne({ token }).lean() : null;
}
app.get('/b/:token/pdf', wrap(async (req, res) => {
  const o = await findByToken(String(req.params.token));
  if (!o) return res.status(404).send('Bill not found');
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${o.orderNo}.pdf"`, 'Cache-Control': 'no-store' });
  writeInvoicePdf({ ...o, grossPaise: o.grossPaise ?? o.totalPaise }, await invoiceShop(), res);
}));
// ---------- online payments (Razorpay payment links) ----------
// Records a gateway payment once, however many times Razorpay or the customer's browser reports it.
async function recordOnline(req, orderId, paymentId, amountPaise) {
  if (!mongoose.isValidObjectId(orderId) || !paymentId || !(amountPaise > 0)) return { outcome: 'unmatched' };
  const had = await Order.findOne({ 'payments.gatewayId': paymentId }, { orderNo: 1, payments: { $elemMatch: { gatewayId: paymentId } } }).lean();
  if (had) return { outcome: 'duplicate', orderNo: had.orderNo, receiptNo: had.payments?.[0]?.receiptNo };
  const receiptNo = await nextReceiptNo();
  const o = await Order.findOneAndUpdate(
    { _id: orderId, 'payments.gatewayId': { $ne: paymentId } },
    { $inc: { paidPaise: amountPaise, balancePaise: -amountPaise },
      $push: { payments: { receiptNo, amountPaise, mode: 'online', at: new Date(), by: { name: 'Paid online' }, gatewayId: paymentId } } },
    { new: true, lean: true }
  );
  if (!o) {
    const again = await Order.findOne({ _id: orderId, 'payments.gatewayId': paymentId }, { orderNo: 1 }).lean();
    return again ? { outcome: 'duplicate', orderNo: again.orderNo } : { outcome: 'unmatched' };
  }
  audit({ action: 'Online payment received', kind: 'money', by: { name: 'Razorpay', role: 'gateway' }, ref: o.orderNo, summary: `${rupees(amountPaise)} · receipt ${receiptNo} · ${paymentId}`,
    after: { paidPaise: o.paidPaise, balancePaise: o.balancePaise } });
  later(() => msg.receipt(req, o, o.payments[o.payments.length - 1]));
  later(() => msg.shop('online payment', receiptNo, o.customerName, o.customerPhone, `${rupees(amountPaise)} for ${o.orderNo} · balance ${rupees(o.balancePaise)}`));
  if (o.balancePaise < 0) later(() => msg.shop('overpayment', receiptNo, o.customerName, o.customerPhone, `${o.orderNo} paid ${rupees(-o.balancePaise)} more than the bill. Refund or adjust it.`));
  return { outcome: 'recorded', order: o, orderNo: o.orderNo, receiptNo };
}
// Stores one gateway event. A repeat of the same event (Razorpay retries webhooks) is ignored.
async function logPayment(ev) {
  await PaymentEvent.create(ev).catch((e) => { if (e?.code !== 11000) console.error('payment log:', e.message); });
}
app.get('/b/:token/pay', custLimit, wrap(async (req, res) => {
  const o = await findByToken(String(req.params.token));
  if (!o) return res.status(404).send('Bill not found');
  if (!integrations().payments || o.balancePaise <= 0 || o.status === 'cancelled') return res.redirect(303, `/b/${o.token}`);
  try {
    const link = await createPaymentLink({ order: o, amountPaise: o.balancePaise, callbackUrl: `${origin(req)}/b/${o.token}/paid`, shopName: (await shop()).shopName });
    res.redirect(303, link.short_url);
  } catch (e) {
    console.error('Razorpay link failed:', e.message);
    res.redirect(303, `/b/${o.token}?payerr=1`);
  }
}));
app.get('/b/:token/paid', wrap(async (req, res) => {
  const o = await findByToken(String(req.params.token));
  if (!o) return res.status(404).send('Bill not found');
  const q = req.query;
  if (verifyLinkCallback(q) && q.razorpay_payment_link_status === 'paid') {
    try {
      const link = await fetchPaymentLink(String(q.razorpay_payment_link_id));
      if (link.status === 'paid' && link.notes?.orderId === String(o._id)) {
        const r = await recordOnline(req, o._id, String(q.razorpay_payment_id), link.amount_paid);
        if (r.outcome === 'recorded') await logPayment({ key: `paid:${q.razorpay_payment_id}`, event: 'payment_link.paid', outcome: 'recorded', via: 'return',
          paymentId: String(q.razorpay_payment_id), linkId: String(q.razorpay_payment_link_id), orderId: String(o._id), orderNo: o.orderNo, receiptNo: r.receiptNo, amountPaise: link.amount_paid });
      }
    } catch (e) { console.error('Razorpay check failed:', e.message); }
    return res.redirect(303, `/b/${o.token}?paid=1`);
  }
  if (q.razorpay_payment_link_status) return res.redirect(303, `/b/${o.token}?payfail=1`);
  res.redirect(303, `/b/${o.token}`);
}));
app.post('/b/:token/feedback', custLimit, wrap(async (req, res) => {
  const o = await findByToken(String(req.params.token));
  if (!o) return res.status(404).send('Bill not found');
  try { await saveFeedback({ _id: o._id }, req.body?.rating, req.body?.comment); } catch (e) { if (!(e instanceof InputError)) throw e; }
  res.redirect(303, `/b/${o.token}#rate`);
}));
app.get('/b/:token', wrap(async (req, res) => {
  const s = await shopOnPaper();
  const o = await findByToken(String(req.params.token));
  res.set('Cache-Control', 'no-store');
  res.set('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
  const lang = req.lang || o?.lang || 'en';
  const e = escapeHtml;
  const T = (x, v) => e(tr(lang, x, v));
  if (!o) return res.status(404).type('html').send(page(s, tr(lang, 'Bill not found'), `<p class="muted">${T('This bill link is not valid.')}</p>`, false, T('Bill & tracking'), lang));
  // Switching the language here also switches this customer's WhatsApp messages.
  if (req.langPicked && req.langPicked !== o.lang) await setCustomerLang(o.customerPhone, req.langPicked);
  const photos = await photosOf(o._id);
  const delivery = await Job.findOne({ order: o._id, type: 'delivery', status: { $ne: 'cancelled' } }).sort({ createdAt: -1 }).lean();
  const stage = o.stage || (o.status === 'received' ? 'received' : 'shelf');
  // One line per station the order actually goes through: stations it skipped (an iron-only order skips washing) are left out.
  const passed = new Set(o.history.map((h) => h.status));
  const finished = ['ready', 'delivered'].includes(o.status);
  const curIdx = STAGES.indexOf(stage);
  const steps = [['Received', true, '']]; // labels are translated when drawn
  for (const k of STATIONS) {
    const i = STAGES.indexOf(k);
    const visited = passed.has(k) || stage === k;
    if (k === 'drycleaning' && !visited) continue; // dry cleaning shows only for orders that use it
    if (!visited && (finished || i < curIdx)) continue;
    if (!visited && k === 'washing' && passed.has('drycleaning')) continue;
    steps.push([STAGE_LABEL[k], visited && (finished || i <= curIdx), stage === k && !finished ? tr(lang, 'now') : '']);
  }
  steps.push(['Ready', finished, o.status === 'ready' && o.shelf ? tr(lang, 'Shelf {shelf}', { shelf: o.shelf }) : '']);
  if (delivery) steps.push(['Out for delivery', o.status === 'delivered' || delivery.status === 'assigned', delivery.assignedTo?.name && o.status !== 'delivered' ? tr(lang, 'with {name}', { name: delivery.assignedTo.name }) : '']);
  const handed = o.items.reduce((n, i) => n + Math.min(i.qty, i.deliveredQty || 0), 0);
  const pcs = o.items.reduce((n, i) => n + i.qty, 0);
  if (handed > 0 && o.status !== 'delivered') steps.push(['Partly collected', true, tr(lang, '{n} of {total} pieces', { n: handed, total: pcs })]);
  steps.push([delivery ? 'Delivered' : 'Collected', o.status === 'delivered', '']);
  const track = o.status === 'cancelled' ? `<p class="cancel">${T('This order was cancelled.')}</p>`
    : `<ol class="track">${steps.map(([label, done, extra]) => `<li class="${done ? 'done' : ''}">${T(label)}${extra ? ` <small>· ${e(extra)}</small>` : ''}</li>`).join('')}</ol>`;
  const rows = o.items.map((i) => `<tr><td>${e(itemName(lang, i.name))}<br><small>${i.qty} × ${rupees(i.unitPaise)}</small></td><td class="r">${rupees(i.linePaise)}</td></tr>`).join('');
  const label = { received: 'In process', ready: 'Ready for pickup', delivered: 'Delivered', cancelled: 'Cancelled' }[o.status];
  const due = o.balancePaise > 0 && o.status !== 'cancelled';
  const online = due && integrations().payments ? `<a class="btn" href="/b/${e(o.token)}/pay">${T('Pay {amount} online', { amount: rupees(o.balancePaise) })}</a><p class="mono small center">${T('UPI, cards, net banking, wallets')}</p>` : '';
  const upi = due && s.upiId ? `<a class="btn ${online ? 'ghost' : ''}" href="${e(upiLink(s.upiId, s.shopName, o.balancePaise, o.orderNo))}">${T('Pay {amount} by UPI app', { amount: rupees(o.balancePaise) })}</a>` : '';
  const pay = (req.query.paid ? (o.balancePaise > 0 ? `<p class="okmsg" id="pay">${T('Thank you! We are confirming your payment with the bank. This page will show the receipt in a minute.')}</p>` : `<p class="okmsg" id="pay">${T('Payment received. Thank you!')}</p>`) : '')
    + (req.query.payfail ? `<p class="cancel" id="pay">${T('The payment did not go through. Please try again, or pay by UPI or at the shop. If money left your account, show the bank message at the shop and we will sort it out.')}</p>` : '')
    + (req.query.payerr ? `<p class="cancel" id="pay">${T('Online payment is not available right now. Please pay by UPI or at the shop.')}</p>` : '') + online + upi;
  const gst = o.gstPaise > 0 ? `<div class="line"><span>${T('Taxable')}</span><span>${rupees(o.taxablePaise)}</span></div>
    <div class="line"><span>CGST ${o.gstRate / 2}% + SGST ${o.gstRate / 2}%</span><span>${rupees(o.gstPaise)}</span></div>` : '';
  const custGst = o.customerGstin ? `<div class="line"><span>${T('Customer GSTIN')}</span><span>${e(o.customerGstin)}</span></div>` : '';
  const disc = o.discountPaise > 0 ? `<div class="line"><span>${T('Discount')}</span><span>− ${rupees(o.discountPaise)}</span></div>` : '';
  const live = o.status !== 'delivered' && o.status !== 'cancelled';
  const stars = (n) => '★'.repeat(n) + '☆'.repeat(5 - n);
  const rate = o.status !== 'delivered' ? ''
    : o.feedback?.rating ? `<div class="rated" id="rate"><b>${stars(o.feedback.rating)}</b><span>${T('Thanks for rating us!')}</span>${o.feedback.comment ? `<q>${e(o.feedback.comment)}</q>` : ''}</div>`
      : `<form class="rate" id="rate" method="post" action="/b/${e(o.token)}/feedback"><b>${T('How did we do?')}</b>
        <div class="stars">${[5, 4, 3, 2, 1].map((n) => `<input type="radio" name="rating" id="r${n}" value="${n}" required><label for="r${n}" title="${n} star${n > 1 ? 's' : ''}">★</label>`).join('')}</div>
        <textarea name="comment" maxlength="300" placeholder="${T('Anything we can do better? (optional)')}"></textarea><button class="btn">${T('Send rating')}</button></form>`;
  const notes = o.notes ? `<p class="mono small notes">${T('Garment notes: {notes}', { notes: o.notes })}</p>` : '';
  const issueBox = o.status === 'cancelled' ? '' : `<details class="issue" id="issue" ${req.query.issueerr ? 'open' : ''}><summary>${T('Something wrong? Report a problem')}</summary>
    ${req.query.issue ? `<p class="okmsg">${T('Thanks. We got it ({no}). The shop will call or WhatsApp you.', { no: String(req.query.issue).slice(0, 12) })}</p>` : ''}
    ${req.query.issueerr ? `<p class="cancel">${T(String(req.query.issueerr).slice(0, 120))}</p>` : ''}
    <form method="post" action="/b/${e(o.token)}/issue"><select name="topic" required aria-label="${T('What is it about?')}"><option value="">${T('What is it about?')}</option>${ISSUE_TOPICS.map((t) => `<option value="${e(t)}">${T(t)}</option>`).join('')}</select>
    <textarea name="message" maxlength="600" required placeholder="${T('Tell us what happened')}"></textarea><button class="btn ghost">${T('Send to the shop')}</button></form></details>`;
  const MODE = { cash: 'Cash', upi: 'UPI', card: 'Card', online: 'Online' };
  const receipts = (o.payments || []).length ? `<div class="receipts"><b>${T('Receipts')}</b>${o.payments.map((p) => `<a href="/b/${e(o.token)}/r/${e(p.receiptNo || '')}"><span>${e(p.receiptNo || '—')} · ${formatDate(p.at, lang)} · ${T(MODE[p.mode] || p.mode)}</span><span>${rupees(p.amountPaise)}</span></a>`).join('')}${(o.refunds || []).map((r) => `<div class="rf"><span>${e(r.refundNo)} · ${formatDate(r.at, lang)} · ${T('refunded by {mode}', { mode: tr(lang, MODE[r.mode] || r.mode) })}</span><span>−${rupees(r.amountPaise)}</span></div>`).join('')}</div>` : '';
  const gallery = photos.length ? `<div class="photos"><b>${T('Photos taken at the counter')}</b><p>${T('These show how your clothes were when we received them.')}</p>
    <div>${photos.map((p, i) => `<a href="/b/${e(o.token)}/photo/${p._id}"><img src="/b/${e(o.token)}/photo/${p._id}" loading="lazy" alt="${e(p.note) || T('Photo {n}', { n: i + 1 })}">${p.note ? `<span>${e(p.note)}</span>` : ''}</a>`).join('')}</div></div>` : '';
  res.type('html').send(page(s, tr(lang, 'Bill {no}', { no: o.orderNo }), `
    <div class="head"><div><div class="mono small">${T(o.gstPaise > 0 ? 'Tax invoice' : 'Bill')}</div><div class="no">${e(o.orderNo)}</div></div><span class="pill ${o.status}">${T(label)}</span></div>
    <p class="mono small">${e(o.customerName)} · ${formatDate(o.createdAt, lang)}<br>${T('Ready by {date}', { date: formatDate(o.dueDate, lang) })}</p>
    ${track}${rate}
    <table>${rows}</table>${notes}${gallery}
    ${disc}${gst}${custGst}
    <div class="tot"><span>${T('Total')}</span><b>${rupees(o.totalPaise)}</b></div>
    <div class="line"><span>${T('Paid')}</span><span>${rupees(o.paidPaise)}</span></div>
    <div class="line bal"><span>${T('Balance')}</span><span>${rupees(o.balancePaise)}</span></div>
    ${receipts}${pay}<a class="btn ghost" href="/b/${e(o.token)}/pdf">${T('Download PDF bill')}</a>${issueBox}
    <a class="btn ghost" href="/my?ref=${e(o.orderNo)}">${T('All my orders & book a pickup')}</a>
    <p class="mono small foot">${e(s.shopName)}${s.address ? ' · ' + e(s.address) : ''}${s.phone ? ' · ' + e(s.phone) : ''}${o.gstin ? '<br>GSTIN ' + e(o.gstin) : ''}<br>${e(s.billFooter || '')}${live ? `<br>${T('This page updates by itself.')}` : ''}</p>`, live, T('Bill & tracking'), lang));
}));

// Garment photos for the customer: only with their own bill link.
app.get('/b/:token/photo/:id', wrap(async (req, res) => {
  const o = await findByToken(String(req.params.token));
  const p = o && mongoose.isValidObjectId(req.params.id) ? await GarmentPhoto.findOne({ _id: req.params.id, order: o._id }).select('+data').lean() : null;
  if (!p) return res.status(404).send('Photo not found');
  sendPhoto(res, p);
}));

// A receipt for one payment: printable, and the same number the customer got on WhatsApp.
app.get('/b/:token/r/:receiptNo', wrap(async (req, res) => {
  const o = await findByToken(String(req.params.token));
  const p = o?.payments?.find((x) => x.receiptNo && x.receiptNo === String(req.params.receiptNo));
  const s = await shopOnPaper();
  res.set('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
  const lang = req.lang || o?.lang || 'en';
  const e = escapeHtml;
  const T = (x, v) => e(tr(lang, x, v));
  if (!o || !p) return res.status(404).type('html').send(page(s, tr(lang, 'Receipt not found'), `<p class="muted">${T('This receipt link is not valid.')}</p>`, false, T('Bill & tracking'), lang));
  const MODE = { cash: 'Cash', upi: 'UPI', card: 'Card', online: 'Online' };
  res.type('html').send(page(s, tr(lang, 'Receipt {no}', { no: p.receiptNo }), `
    <div class="head"><div><div class="mono small">${T('Payment receipt')}</div><div class="no">${e(p.receiptNo)}</div></div><span class="pill delivered">${T('Paid')}</span></div>
    <p class="mono small">${e(o.customerName)} · ${e(o.customerPhone)}<br>${e(dateText(lang, new Date(p.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })))}</p>
    <div class="tot"><span>${T('Amount received')}</span><b>${rupees(p.amountPaise)}</b></div>
    <div class="line"><span>${T('For bill')}</span><span>${e(o.orderNo)} (${rupees(o.totalPaise)})</span></div>
    <div class="line"><span>${T('Paid by')}</span><span>${T(MODE[p.mode] || p.mode)}${p.gatewayId ? ` · ref ${e(p.gatewayId)}` : ''}</span></div>
    <div class="line"><span>${T('Received by')}</span><span>${e(p.by?.name || '—')}</span></div>
    <div class="line bal"><span>${T('Balance on this bill')}</span><span>${rupees(o.balancePaise)}</span></div>
    <a class="btn ghost" href="/b/${e(o.token)}">${T('View bill & tracking')}</a>
    <p class="mono small foot">${e(s.shopName)}${s.address ? ' · ' + e(s.address) : ''}${s.phone ? ' · ' + e(s.phone) : ''}${o.gstin ? '<br>GSTIN ' + e(o.gstin) : ''}</p>`, false, T('Bill & tracking'), lang));
}));

// ---------- Android app (Play Store) support ----------
// The Play Store app is a Trusted Web Activity: it opens this site full screen once Android has
// checked this file. Fingerprints: the upload key (written by the build) plus Google Play's
// app-signing key (ANDROID_SHA256 on Render, comma separated; copied from Play Console).
const APP_ID = process.env.ANDROID_PACKAGE || 'com.washbae.app';
let builtPrints = [];
try { builtPrints = JSON.parse(readFileSync(new URL('./assetlinks.json', import.meta.url), 'utf8')).fingerprints || []; } catch { /* none yet */ }
app.get('/.well-known/assetlinks.json', (req, res) => {
  const prints = [...new Set([...builtPrints, ...String(process.env.ANDROID_SHA256 || '').split(',')]
    .map((f) => f.trim().toUpperCase()).filter((f) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(f)))];
  res.set('Cache-Control', 'public, max-age=300').json([{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: APP_ID, sha256_cert_fingerprints: prints },
  }]);
});
// Where the app opens: straight back in if already logged in, otherwise a choice.
app.get('/app', wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (req.user) return res.redirect(req.user.role === 'owner' ? '/#/dashboard' : '/#/new');
  if (req.customer || req.account) return res.redirect('/my');
  const s = await shop();
  const lang = req.lang || 'en';
  const T = (x, v) => escapeHtml(tr(lang, x, v));
  res.type('html').send(page(s, tr(lang, 'Welcome'), `<div class="welcome"><div class="small">${T('Welcome to')}</div><h1>${escapeHtml(s.shopName)}</h1>
    <div class="small">${isWashbae(s) ? 'Live Laundry with Care · ' : ''}${T('Laundry & dry clean')}${s.address ? ' · ' + escapeHtml(s.address) : ''}</div>
    <ul>${['Doorstep pickup & delivery', 'Safe & gentle cleaning that keeps clothes fresh', 'Track every order live', 'Pay by UPI and get receipts on WhatsApp'].map((x) => `<li>${T(x)}</li>`).join('')}</ul></div>
    <a class="btn" href="/book">${T('Book a free pickup')}</a>
    <a class="btn ghost" href="/my">${T('Track my orders & pay')}</a>
    <p class="mono small foot" style="margin-top:28px"><a href="/#/login">${T('Staff login')}</a><br>
    <a href="/privacy">${T('Privacy policy')}</a> · <a href="/delete-account">${T('Delete my account')}</a></p>`, false, T('Laundry app'), lang));
}));
app.get('/privacy', wrap(async (req, res) => {
  const s = await shop();
  const e = escapeHtml;
  const contact = (await branchList()).filter((b) => b.phone || b.address).map((b) => `${e(b.name)}: ${[b.phone && `phone ${e(b.phone)}`, b.address && e(b.address)].filter(Boolean).join(' · ')}`).join('<br>') || 'the shop counter';
  res.type('html').send(page(s, 'Privacy policy', `<h1 style="margin:8px 0 4px">Privacy policy</h1><p class="mono small">Last updated 23 December 2026</p>
  <div class="card legal">
  <p>This policy covers the ${e(s.shopName)} app and website (washbae.onrender.com), run by ${e(s.shopName)}, a laundry business.</p>
  <h3>What we collect</h3>
  <ul><li><b>Customers:</b> your name, mobile number, email address (if you give one or sign in with email or Google), pickup and delivery addresses, your orders (items, prices, notes about your clothes), photos of your clothes if we take them at the counter to record stains or damage, payments, and any rating or comment you give.</li>
  <li><b>Staff:</b> name, role and the bills and tasks they handle.</li>
  <li><b>Technical:</b> a login cookie that keeps you signed in. We do not use advertising or tracking cookies and we do not collect location, contacts, the photos on your phone or device identifiers.</li></ul>
  <h3>Why we use it</h3>
  <p>To bill and track your laundry, collect and deliver it, send you order updates and receipts, take payments, answer questions, and keep the accounts the law requires. Offers are only sent if you leave "Send me offers" switched on.</p>
  <h3>Who we share it with</h3>
  <ul><li>WhatsApp (Meta), our email provider (Brevo) and our SMS provider, to send you bills, order messages and login codes.</li>
  <li>Google, only if you choose "Continue with Google". Google tells us your name and email address, nothing else.</li>
  <li>Razorpay, when you choose to pay online. Card and UPI details are entered on Razorpay's page; we never see or store them.</li>
  <li>Our hosting providers (Render and MongoDB Atlas), which store the data for us.</li></ul>
  <p>We never sell your data or share it for advertising.</p>
  <h3>Security and storage</h3>
  <p>Data travels over encrypted HTTPS connections and is stored in a secured cloud database. Login codes expire in 10 minutes and are stored only in scrambled form.</p>
  <h3>How long we keep it</h3>
  <p>Your account details are kept until you delete your account. Bills and payment records are kept for as long as Indian tax and accounting law requires (usually 8 years), then deleted. Message logs are deleted after 90 days. Photos of clothes are deleted 14 days after delivery (90 days if you report a problem with that order), and never later than 60 days after they are taken otherwise.</p>
  <h3>Your choices</h3>
  <p>You can see and change your details in the app under My details, switch off offers, and <a href="/delete-account">delete your account</a> at any time. You can also ask us to correct or delete your data.</p>
  <h3>Children</h3><p>The app is meant for adults and is not directed at children.</p>
  <h3>Contact</h3><p>${e(s.shopName)} · ${contact}</p>
  <h3>Changes</h3><p>If this policy changes we will update this page and the date above.</p>
  </div>`, false, 'Privacy'));
}));
app.get('/delete-account', wrap(async (req, res) => {
  const s = await shop();
  res.type('html').send(page(s, 'Delete your account', `<h1 style="margin:8px 0 4px">Delete your ${escapeHtml(s.shopName)} account</h1>
  <div class="card legal">
  <p>You can delete your customer account yourself in a minute:</p>
  <ol><li>Open the ${escapeHtml(s.shopName)} app, or <a href="/my">log in here</a>.</li>
  <li>Scroll to <b>My details</b> and tap <b>Delete my account</b>.</li><li>Confirm. You are logged out straight away.</li></ol>
  <h3>What is deleted</h3><p>Your account, saved name and addresses, offer settings and any login codes.</p>
  <h3>What is kept</h3><p>Bills and payment records for orders you already placed are kept for as long as tax and accounting law requires (usually 8 years), then deleted. They are not used for marketing.</p>
  <p>Can't log in? Ask at the shop${s.phone ? ' or call ' + escapeHtml(s.phone) : ''} and we will delete it for you within 7 days.</p>
  </div>`, false, 'Account'));
}));
app.post('/api/my/delete', needAccount, wrap(async (req, res) => {
  const phone = req.customer;
  if (!phone) {
    await Job.updateMany({ account: req.account._id, type: 'pickup', status: { $in: ['open', 'assigned'] } }, { $set: { status: 'cancelled' } });
    await Account.deleteOne({ _id: req.account._id });
    return res.clearCookie('wa', COOKIE).json({ ok: true });
  }
  await Promise.all([Customer.deleteOne({ phone }), Otp.deleteMany({ phone }), Account.deleteMany({ phone })]);
  // Open pickup requests are cancelled so nobody comes to the door.
  await Job.updateMany({ customerPhone: phone, type: 'pickup', status: { $in: ['open', 'assigned'] } }, { $set: { status: 'cancelled' } });
  res.clearCookie('wc', COOKIE).clearCookie('wa', COOKIE).json({ ok: true });
}));

// The shop's uploaded logo, else the Washbae wordmark, else the name as text.
const DEFAULT_LOGO = fileURLToPath(new URL('../public/brand/washbae-logo.png', import.meta.url));
const isWashbae = (s) => /^washbae\b/i.test(String(s.shopName || 'Washbae'));
const brandMark = (s) => (s.logoAt ? `<img class="wordmark" src="/logo?v=${new Date(s.logoAt).getTime()}" alt="${escapeHtml(s.shopName)}">`
  : isWashbae(s) ? `<img class="wordmark" src="/brand/washbae-wordmark.png" alt="${escapeHtml(s.shopName)}">` : `<span>${escapeHtml(s.shopName)}</span>`);
function page(s, title, body, refresh = false, label = 'Bill &amp; tracking', lang = null) {
  const L = lang || 'en';
  // The language switch is a plain link, so it works without scripts. Pages without a Tamil version pass no language.
  const sw = lang ? `<a class="lang" href="?lang=${lang === 'ta' ? 'en' : 'ta'}" lang="${lang === 'ta' ? 'en' : 'ta'}">${lang === 'ta' ? 'English' : 'தமிழ்'}</a>` : '';
  return `<!doctype html><html lang="${L}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${refresh ? '<script src="/live.js?v=2" defer></script>' : ''}<title>${escapeHtml(title)} · ${escapeHtml(s.shopName)}</title><link rel="icon" type="image/png" sizes="32x32" href="/brand/favicon-32.png?v=3"><link rel="apple-touch-icon" href="/brand/apple-touch-icon.png?v=3"><link rel="stylesheet" href="/fonts.css"><link rel="stylesheet" href="/bill.css?v=12"></head>
<body><main class="bill"><div class="brand">${brandMark(s)}<i>${label}</i>${sw}</div>${body}${s.hours ? `<p class="mono small foot">${escapeHtml(tr(L, 'Open {hours}', { hours: s.hours }))}</p>` : ''}</main></body></html>`;
}

// Anything under /api that no route above answered. Keep this after every /api route.
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

// Code and pages are re-checked on every load (cheap 304s), so phones always get the newest version; fonts and icons are cached.
app.use(express.static(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public'), {
  extensions: ['html'],
  setHeaders: (res, file) => res.setHeader('Cache-Control', /\.(woff2|png|ico)$/.test(file) && PROD ? 'public, max-age=604800' : 'no-cache'),
}));

// Critical problems also go to the owner's alert numbers on WhatsApp, at most once an hour for each kind.
const lastAlert = new Map();
function critical(kind, detail) {
  if (Date.now() - (lastAlert.get(kind) || 0) < 3600_000) return;
  lastAlert.set(kind, Date.now());
  later(() => msg.shop('system problem', kind, 'Washbae app', '-', String(detail).slice(0, 200)));
}
app.use((err, req, res, next) => {
  const lang = /^\/api\/(public|my)\//.test(req.path) ? req.lang : 'en';
  if (err instanceof InputError) return res.status(400).json({ error: tr(lang, err.message) });
  if (err?.name === 'ValidationError') return res.status(400).json({ error: 'Some details are missing or wrong' });
  if (err?.code === 11000) return res.status(409).json({ error: 'That already exists' });
  console.error(err);
  ErrorLog.create({ source: 'server', message: String(err?.message || err).slice(0, 300), where: `${req.method} ${req.path}`.slice(0, 120), user: req.user?.name }).catch(() => {});
  if (/^\/(api\/(public\/book|my\/book|orders|razorpay)|b\/)/.test(req.path)) critical(`error ${req.method} ${req.path.split('/').slice(0, 3).join('/')}`, `${req.method} ${req.path}: ${err?.message || err}`);
  res.status(500).json({ error: tr(lang, 'Something went wrong. Try again.') });
});

mongoose.set('strictQuery', true);
mongoose.connection.on('disconnected', () => { console.error('Database disconnected'); ErrorLog.create({ source: 'server', message: 'Database disconnected', where: 'database' }).catch(() => {}); });
mongoose.connection.on('reconnected', () => console.error('Database reconnected'));
mongoose.connect(MONGODB_URI, { serverSelectionTimeoutMS: 15000, dbName: process.env.DB_NAME || undefined })
  .then(async () => {
    // The cash count used to be one per day; now it is one per day and branch.
    await CashClose.collection.dropIndex('day_1').catch(() => {});
    await Promise.all([Order.init(), Price.init(), User.init(), Job.init()]);
    await Promise.all(['Expense', 'CashEntry', 'CashClose', 'ErrorLog', 'GarmentPhoto', 'Account'].map((m) => mongoose.model(m).init()));
    await shop();
    await ensureBuiltIns();
    await loadKeys();
    await seedPrices();
    app.listen(PORT, () => console.log(`Washbae running on port ${PORT}`));
  })
  .catch((err) => {
    console.error('Startup failed:', err.message);
    process.exit(1);
  });
