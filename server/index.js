import express from 'express';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import mongoose from 'mongoose';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Order, Price, nextOrderNo, seedPrices } from './models.js';
import {
  InputError, normalizePhone, priceItems, dueDate, istDayRange, rupees, formatDate,
  billMessage, readyMessage, whatsappLink, parseRupees, upiLink, escapeHtml,
} from './bill.js';

const PROD = process.env.NODE_ENV === 'production';
const PORT = process.env.PORT || 3000;
const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/washbae';
const STAFF_PIN = (process.env.STAFF_PIN || (PROD ? '' : '1111')).trim();
const OWNER_PIN = (process.env.OWNER_PIN || (PROD ? '' : '9999')).trim();
const SHOP = {
  name: process.env.SHOP_NAME || 'Washbae',
  phone: process.env.SHOP_PHONE || '',
  address: process.env.SHOP_ADDRESS || '',
  upiId: process.env.SHOP_UPI_ID || '',
};

if (!STAFF_PIN || !OWNER_PIN) {
  console.error('STAFF_PIN and OWNER_PIN must be set.');
  process.exit(1);
}
if (STAFF_PIN === OWNER_PIN) console.warn('STAFF_PIN and OWNER_PIN are the same: everyone will be owner.');

// ---------- auth: a signed cookie that says "staff" or "owner" ----------
// The signing key comes from the PINs, so changing a PIN logs everyone out.
const SECRET = createHash('sha256').update(`washbae|${STAFF_PIN}|${OWNER_PIN}`).digest();
const sha = (s) => createHash('sha256').update(String(s)).digest();
const sameSecret = (a, b) => timingSafeEqual(sha(a), sha(b));
const sign = (role) => `${role}.${createHmac('sha256', SECRET).update(role).digest('base64url')}`;
function roleFrom(cookie) {
  const [role] = String(cookie || '').split('.');
  return (role === 'staff' || role === 'owner') && sameSecret(cookie, sign(role)) ? role : null;
}
const COOKIE = { httpOnly: true, sameSite: 'lax', secure: PROD, maxAge: 30 * 24 * 3600 * 1000 };

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const needLogin = (req, res, next) => (req.role ? next() : res.status(401).json({ error: 'Please log in' }));
const needOwner = (req, res, next) => (req.role === 'owner' ? next() : res.status(403).json({ error: 'Owner only' }));

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(compression());
app.use(express.json({ limit: '20kb' }));
app.use(cookieParser());
app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy':
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
  });
  req.role = roleFrom(req.cookies.wb);
  next();
});

const origin = (req) => `${req.protocol}://${req.get('host')}`;
const id = (req) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new InputError('Order not found');
  return req.params.id;
};
function view(order, req) {
  const billUrl = `${origin(req)}/b/${order.token}`;
  const { token, __v, ...rest } = order;
  return {
    ...rest,
    billUrl,
    waBill: whatsappLink(order.customerPhone, billMessage(order, billUrl)),
    waReady: whatsappLink(order.customerPhone, readyMessage(order, billUrl)),
  };
}

app.get('/healthz', (req, res) => res.json({ ok: mongoose.connection.readyState === 1 }));

// ---------- session ----------
app.post('/api/login', rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false }), (req, res) => {
  const pin = String(req.body?.pin || '').trim();
  const role = sameSecret(pin, OWNER_PIN) ? 'owner' : sameSecret(pin, STAFF_PIN) ? 'staff' : null;
  if (!role) return res.status(401).json({ error: 'Wrong PIN' });
  res.cookie('wb', sign(role), COOKIE).json({ role, shop: SHOP.name });
});
app.post('/api/logout', (req, res) => res.clearCookie('wb', COOKIE).json({ ok: true }));
app.get('/api/session', (req, res) => res.json({ role: req.role, shop: SHOP.name }));

// ---------- price list ----------
app.get('/api/prices', needLogin, wrap(async (req, res) => {
  const filter = req.role === 'owner' && req.query.all ? {} : { active: true };
  res.json(await Price.find(filter).sort({ sort: 1, group: 1, name: 1 }).lean());
}));

function priceFields(b, partial) {
  const out = {};
  for (const k of ['group', 'name']) {
    if (b[k] === undefined && partial) continue;
    const v = String(b[k] ?? '').trim();
    if (!v || v.length > 40) throw new InputError(`Enter a ${k === 'group' ? 'service' : 'item'} name`);
    out[k] = v;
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
app.patch('/api/prices/:id', needLogin, needOwner, wrap(async (req, res) => {
  const p = await Price.findByIdAndUpdate(id(req), priceFields(req.body || {}, true), { new: true, runValidators: true });
  if (!p) throw new InputError('Item not found');
  res.json(p);
}));

// ---------- orders ----------
app.post('/api/orders', needLogin, wrap(async (req, res) => {
  const b = req.body || {};
  const customerName = String(b.customerName || '').trim();
  if (!customerName || customerName.length > 60) throw new InputError('Enter the customer name');
  const customerPhone = normalizePhone(b.customerPhone);
  const list = (await Price.find({ active: true }).lean()).map((p) => ({ ...p, code: String(p._id) }));
  const { items, totalPaise, days } = priceItems(b.items, list);

  const payments = [];
  if (b.payment && String(b.payment.amount ?? '').trim() !== '') {
    const amountPaise = parseRupees(b.payment.amount);
    if (amountPaise > totalPaise) throw new InputError('Advance is more than the bill total');
    if (!['cash', 'upi'].includes(b.payment.mode)) throw new InputError('Choose cash or UPI');
    payments.push({ amountPaise, mode: b.payment.mode, at: new Date() });
  }
  const paidPaise = payments.reduce((n, p) => n + p.amountPaise, 0);
  const { seq, orderNo } = await nextOrderNo();
  const order = await Order.create({
    orderNo, seq, customerName, customerPhone, items, totalPaise,
    paidPaise, balancePaise: totalPaise - paidPaise, payments,
    status: 'received', history: [{ status: 'received' }],
    dueDate: dueDate(new Date(), days), token: randomBytes(16).toString('base64url'),
  });
  res.status(201).json(view(order.toObject(), req));
}));

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
app.get('/api/orders', needLogin, wrap(async (req, res) => {
  const filter = {};
  const v = req.query.view || 'active';
  if (v === 'active') filter.status = { $in: ['received', 'ready'] };
  else if (['received', 'ready', 'delivered'].includes(v)) filter.status = v;
  else if (v === 'unpaid') filter.balancePaise = { $gt: 0 };
  const q = String(req.query.q || '').trim().slice(0, 40);
  if (q) {
    const rx = new RegExp(escRe(q), 'i');
    filter.$or = [{ orderNo: rx }, { customerName: rx }, { customerPhone: rx }];
  }
  const orders = await Order.find(filter).sort({ createdAt: -1 }).limit(100)
    .select('orderNo customerName customerPhone totalPaise balancePaise status dueDate createdAt items.qty').lean();
  res.json(orders);
}));

app.get('/api/orders/:id', needLogin, wrap(async (req, res) => {
  const o = await Order.findById(id(req)).lean();
  if (!o) throw new InputError('Order not found');
  res.json(view(o, req));
}));

app.post('/api/orders/:id/payments', needLogin, wrap(async (req, res) => {
  const amountPaise = parseRupees(req.body?.amount);
  const mode = req.body?.mode;
  if (!['cash', 'upi'].includes(mode)) throw new InputError('Choose cash or UPI');
  // The balance check and the update happen in one step, so double taps can't overpay.
  const o = await Order.findOneAndUpdate(
    { _id: id(req), balancePaise: { $gte: amountPaise } },
    { $inc: { paidPaise: amountPaise, balancePaise: -amountPaise }, $push: { payments: { amountPaise, mode, at: new Date() } } },
    { new: true, lean: true }
  );
  if (!o) {
    const exists = await Order.exists({ _id: req.params.id });
    throw new InputError(exists ? 'Amount is more than the balance' : 'Order not found');
  }
  res.json(view(o, req));
}));

const NEXT = { ready: ['received'], delivered: ['received', 'ready'] };
app.post('/api/orders/:id/status', needLogin, wrap(async (req, res) => {
  const status = req.body?.status;
  if (!NEXT[status]) throw new InputError('Unknown status');
  const o = await Order.findOneAndUpdate(
    { _id: id(req), status: { $in: NEXT[status] } },
    { $set: { status }, $push: { history: { status, at: new Date() } } },
    { new: true, lean: true }
  );
  if (!o) throw new InputError(`Order can't be marked ${status} now`);
  res.json(view(o, req));
}));

// ---------- owner dashboard ----------
app.get('/api/dashboard', needLogin, needOwner, wrap(async (req, res) => {
  const { start, end } = istDayRange();
  const weekStart = new Date(start.getTime() - 6 * 86400000);
  const [billed, collected, pending, readyCount, dueToday, overdue, week] = await Promise.all([
    Order.aggregate([{ $match: { createdAt: { $gte: start, $lt: end } } },
      { $group: { _id: null, count: { $sum: 1 }, paise: { $sum: '$totalPaise' } } }]),
    Order.aggregate([{ $match: { 'payments.at': { $gte: start, $lt: end } } }, { $unwind: '$payments' },
      { $match: { 'payments.at': { $gte: start, $lt: end } } },
      { $group: { _id: '$payments.mode', paise: { $sum: '$payments.amountPaise' } } }]),
    Order.aggregate([{ $match: { balancePaise: { $gt: 0 } } },
      { $group: { _id: null, count: { $sum: 1 }, paise: { $sum: '$balancePaise' } } }]),
    Order.countDocuments({ status: 'ready' }),
    Order.countDocuments({ status: 'received', dueDate: { $gte: start, $lt: end } }),
    Order.find({ status: 'received', dueDate: { $lt: start } }).sort({ dueDate: 1 }).limit(20)
      .select('orderNo customerName dueDate balancePaise').lean(),
    Order.aggregate([{ $match: { createdAt: { $gte: weekStart, $lt: end } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'Asia/Kolkata' } }, paise: { $sum: '$totalPaise' }, count: { $sum: 1 } } },
      { $sort: { _id: 1 } }]),
  ]);
  const byMode = Object.fromEntries(collected.map((c) => [c._id, c.paise]));
  res.json({
    today: { bills: billed[0]?.count || 0, billedPaise: billed[0]?.paise || 0 },
    collected: { cashPaise: byMode.cash || 0, upiPaise: byMode.upi || 0 },
    pending: { orders: pending[0]?.count || 0, paise: pending[0]?.paise || 0 },
    readyCount, dueToday, overdue, week,
  });
}));

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

// ---------- public bill page (the link sent on WhatsApp) ----------
app.get('/b/:token', wrap(async (req, res) => {
  const token = String(req.params.token);
  const o = /^[\w-]{20,30}$/.test(token) ? await Order.findOne({ token }).lean() : null;
  res.set('Cache-Control', 'no-store');
  if (!o) return res.status(404).type('html').send(page('Bill not found', '<p class="muted">This bill link is not valid.</p>'));
  const e = escapeHtml;
  const rows = o.items.map((i) => `<tr><td>${e(i.name)}<br><small>${i.qty} × ${rupees(i.unitPaise)}</small></td><td class="r">${rupees(i.linePaise)}</td></tr>`).join('');
  const label = { received: 'In process', ready: 'Ready for pickup', delivered: 'Delivered' }[o.status];
  const pay = SHOP.upiId && o.balancePaise > 0
    ? `<a class="btn" href="${e(upiLink(SHOP.upiId, SHOP.name, o.balancePaise, o.orderNo))}">Pay ${rupees(o.balancePaise)} by UPI</a>` : '';
  res.type('html').send(page(`Bill ${o.orderNo}`, `
    <div class="head"><div><div class="mono small">BILL</div><div class="no">${e(o.orderNo)}</div></div><span class="pill ${o.status}">${label}</span></div>
    <p class="mono small">${e(o.customerName)} · ${formatDate(o.createdAt)}<br>Ready by ${formatDate(o.dueDate)}</p>
    <table>${rows}</table>
    <div class="tot"><span>Total</span><b>${rupees(o.totalPaise)}</b></div>
    <div class="line"><span>Paid</span><span>${rupees(o.paidPaise)}</span></div>
    <div class="line bal"><span>Balance</span><span>${rupees(o.balancePaise)}</span></div>
    ${pay}
    <p class="mono small foot">${e(SHOP.name)}${SHOP.address ? ' · ' + e(SHOP.address) : ''}${SHOP.phone ? ' · ' + e(SHOP.phone) : ''}<br>Thank you! Please collect your clothes within 15 days.</p>`));
}));

function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)} · ${escapeHtml(SHOP.name)}</title><link rel="stylesheet" href="/fonts.css"><link rel="stylesheet" href="/bill.css"></head>
<body><main class="bill"><div class="brand"><span>${escapeHtml(SHOP.name.toLowerCase())}</span><i>bill</i></div>${body}</main></body></html>`;
}

app.use(express.static(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public'), { maxAge: PROD ? '1h' : 0 }));

app.use((err, req, res, next) => {
  if (err instanceof InputError) return res.status(400).json({ error: err.message });
  if (err?.name === 'ValidationError') return res.status(400).json({ error: 'Some details are missing or wrong' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong. Try again.' });
});

mongoose.set('strictQuery', true);
mongoose.connect(MONGODB_URI, { serverSelectionTimeoutMS: 15000 })
  .then(async () => {
    await Promise.all([Order.init(), Price.init()]);
    await seedPrices();
    app.listen(PORT, () => console.log(`Washbae running on port ${PORT}`));
  })
  .catch((err) => {
    console.error('Could not connect to MongoDB:', err.message);
    process.exit(1);
  });
