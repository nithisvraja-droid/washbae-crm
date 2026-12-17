import express from 'express';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import mongoose from 'mongoose';
import QRCode from 'qrcode';
import { createHmac, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  User, Settings, Order, Price, Job, STAGES, nextOrderNo, nextReceiptNo, nextJobNo, getSettings, seedPrices,
} from './models.js';
import {
  InputError, normalizePhone, priceItems, computeTotals, dueDate, istDayRange, istDateRange, istYmd, rupees, formatDate,
  billMessage, readyMessage, receiptMessage, reminderMessage, whatsappLink, parseRupees, upiLink, escapeHtml,
  csvRow, paiseToAmount,
} from './bill.js';
import { writeInvoicePdf } from './pdf.js';

const PROD = process.env.NODE_ENV === 'production';
const PORT = process.env.PORT || 3000;
const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/washbae';
const OWNER_PIN = (process.env.OWNER_PIN || (PROD ? '' : '9999')).trim();
const STAFF_PIN = (process.env.STAFF_PIN || (PROD ? '' : '1111')).trim();
if (!OWNER_PIN) {
  console.error('OWNER_PIN must be set.');
  process.exit(1);
}

// ---------- settings (cached) ----------
let SECRET;
let shopCache = null;
async function shop() {
  if (!shopCache) {
    const s = await getSettings();
    SECRET = Buffer.from(s.secret, 'hex');
    const { secret, ...pub } = s;
    shopCache = pub;
  }
  return shopCache;
}

// ---------- auth: each person has their own PIN; the cookie is signed with a key kept in the database ----------
const hmac = (s) => createHmac('sha256', SECRET).update(s).digest('base64url');
const pinKey = (pin) => hmac(`pin|${pin}`);
const sign = (u) => `${u._id}.${hmac(`${u._id}|${u.pinKey}`)}`;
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
app.use(compression());
app.use(express.json({ limit: '20kb' }));
app.use(cookieParser());
app.use(wrap(async (req, res, next) => {
  res.set({
    'Content-Security-Policy':
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
  });
  await shop();
  const [id] = String(req.cookies.wb || '').split('.');
  if (id && mongoose.isValidObjectId(id)) {
    const u = await User.findById(id).lean();
    if (u?.active && same(req.cookies.wb, sign(u))) req.user = u;
  }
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
    grossPaise: o.grossPaise ?? o.totalPaise,
    stage: o.stage || (o.status === 'received' ? 'received' : 'shelf'),
    billUrl,
    pdfUrl: `${billUrl}/pdf`,
    tagUrl: `/tag/${o._id}`,
    waBill: whatsappLink(o.customerPhone, billMessage(o, billUrl)),
    waReady: whatsappLink(o.customerPhone, readyMessage(o, billUrl)),
    waReceipt: last ? whatsappLink(o.customerPhone, receiptMessage(o, { ...last, receiptNo: last.receiptNo || '—' }, billUrl)) : null,
  };
}

app.get('/healthz', (req, res) => res.json({ ok: mongoose.connection.readyState === 1 }));

// ---------- session ----------
const publicShop = (s) => ({
  shopName: s.shopName, address: s.address, phone: s.phone, upiId: s.upiId, gstin: s.gstin,
  gstRate: s.gstRate, gstInclusive: s.gstInclusive, billFooter: s.billFooter,
});
app.post('/api/login', rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false }), wrap(async (req, res) => {
  const pin = String(req.body?.pin || '').trim();
  const u = pin && pin.length <= 20 ? await User.findOne({ pinKey: pinKey(pin), active: true }).lean() : null;
  if (!u) return res.status(401).json({ error: 'Wrong PIN' });
  res.cookie('wb', sign(u), COOKIE).json({ role: u.role });
}));
app.post('/api/logout', (req, res) => res.clearCookie('wb', COOKIE).json({ ok: true }));
app.get('/api/session', wrap(async (req, res) => {
  const u = req.user;
  res.json({
    user: u ? { id: u._id, name: u.name, role: u.role, canDiscount: u.role === 'owner' || u.canDiscount } : null,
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
  await Settings.updateOne({ _id: 'shop' }, { $set: set });
  shopCache = null;
  res.json(publicShop(await shop()));
}));

// ---------- staff (owner manages) ----------
const validPin = (p) => {
  const s = String(p ?? '').trim();
  if (!/^\d{4,8}$/.test(s)) throw new InputError('PIN must be 4 to 8 digits');
  return s;
};
const staffView = (u) => ({ _id: u._id, name: u.name, role: u.role, canDiscount: u.canDiscount, active: u.active, builtIn: u.builtIn });
app.get('/api/staff', needLogin, needOwner, wrap(async (req, res) => {
  res.json((await User.find().sort({ role: 1, name: 1 }).lean()).map(staffView));
}));
app.post('/api/staff', needLogin, needOwner, wrap(async (req, res) => {
  const name = text(req.body?.name, 40, 'a name', true);
  const pin = validPin(req.body?.pin);
  if (await User.exists({ pinKey: pinKey(pin) })) throw new InputError('That PIN is already used. Pick another.');
  const u = await User.create({ name, pinKey: pinKey(pin), role: 'staff', canDiscount: Boolean(req.body?.canDiscount) });
  res.status(201).json(staffView(u));
}));
app.patch('/api/staff/:id', needLogin, needOwner, wrap(async (req, res) => {
  const u = await User.findById(oid(req.params.id, 'Staff member'));
  if (!u) throw new InputError('Staff member not found');
  const b = req.body || {};
  if (b.name !== undefined) u.name = text(b.name, 40, 'a name', true);
  if (b.canDiscount !== undefined) u.canDiscount = Boolean(b.canDiscount);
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
  res.json(src ? { name: src.customerName, address: src.address || '' } : null);
}));
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
app.get('/api/customers', needLogin, wrap(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 40);
  const match = { status: { $ne: 'cancelled' } };
  if (q) match.$or = [{ customerName: new RegExp(escRe(q), 'i') }, { customerPhone: new RegExp(escRe(q)) }];
  res.json(await Order.aggregate([
    { $match: match }, { $sort: { createdAt: -1 } },
    { $group: { _id: '$customerPhone', name: { $first: '$customerName' }, orders: { $sum: 1 }, billedPaise: { $sum: '$totalPaise' }, duePaise: { $sum: '$balancePaise' }, lastAt: { $first: '$createdAt' } } },
    { $sort: { lastAt: -1 } }, { $limit: 100 },
  ]));
}));

// ---------- orders ----------
app.post('/api/orders', needLogin, wrap(async (req, res) => {
  const b = req.body || {};
  const s = await shop();
  const customerName = text(b.customerName, 60, 'the customer name', true);
  const customerPhone = normalizePhone(b.customerPhone);
  const list = (await Price.find({ active: true }).lean()).map((p) => ({ ...p, code: String(p._id) }));
  const { items, totalPaise: grossPaise, days } = priceItems(b.items, list);
  items.forEach((it) => { it.service = list.find((p) => p.code === it.code)?.group; });

  let discountPaise = 0;
  if (String(b.discount ?? '').trim() !== '' && String(b.discount).trim() !== '0') {
    if (!(req.user.role === 'owner' || req.user.canDiscount)) throw new InputError('You are not allowed to give discounts');
    discountPaise = parseRupees(b.discount);
  }
  const t = computeTotals(grossPaise, discountPaise, s.gstRate || 0, s.gstInclusive !== false);

  const payments = [];
  if (b.payment && String(b.payment.amount ?? '').trim() !== '') {
    const amountPaise = parseRupees(b.payment.amount);
    if (amountPaise > t.totalPaise) throw new InputError('Advance is more than the bill total');
    if (!['cash', 'upi', 'card'].includes(b.payment.mode)) throw new InputError('Choose cash, UPI or card');
    payments.push({ receiptNo: await nextReceiptNo(), amountPaise, mode: b.payment.mode, at: new Date(), by: me(req) });
  }
  let job = null;
  if (b.jobId) {
    job = await Job.findOne({ _id: oid(b.jobId, 'Pickup'), type: 'pickup', status: { $in: ['open', 'assigned'] } });
    if (!job) throw new InputError('That pickup is already closed');
  }
  const paidPaise = payments.reduce((n, p) => n + p.amountPaise, 0);
  const { seq, orderNo } = await nextOrderNo();
  const order = await Order.create({
    orderNo, seq, customerName, customerPhone, items, ...t, gstin: t.gstPaise > 0 ? s.gstin : '',
    paidPaise, balancePaise: t.totalPaise - paidPaise, payments,
    status: 'received', stage: 'received', history: [{ status: 'received', by: me(req) }],
    address: text(b.address || job?.address, 200, 'address'),
    dueDate: dueDate(new Date(), days), token: randomBytes(16).toString('base64url'), createdBy: me(req),
  });
  if (job) {
    await Job.updateOne({ _id: job._id }, {
      $set: { status: 'done', order: order._id, orderNo, ...(job.assignedTo?.id ? {} : { assignedTo: me(req) }) },
      $push: { history: { status: 'done', by: me(req), note: `Billed as ${orderNo}` } },
    });
  }
  res.status(201).json(view(order.toObject(), req));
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
    .select('orderNo customerName customerPhone totalPaise balancePaise status stage shelf dueDate createdAt items.qty').lean());
}));

app.get('/api/orders/:id', needLogin, wrap(async (req, res) => {
  const o = await Order.findById(oid(req.params.id)).lean();
  if (!o) throw new InputError('Order not found');
  const jobs = await Job.find({ order: o._id }).sort({ createdAt: 1 }).lean();
  res.json({ ...view(o, req), jobs });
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
  res.json(view(o, req));
}));

const NEXT = { ready: ['received'], delivered: ['received', 'ready'] };
async function setStatus(id, status, by, note) {
  const set = { status };
  if (status === 'ready') set.stage = 'shelf';
  return Order.findOneAndUpdate(
    { _id: id, status: { $in: NEXT[status] } },
    { $set: set, $push: { history: { status, at: new Date(), by, note } } },
    { new: true, lean: true }
  );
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
  res.json(view(o, req));
}));

// Facility: move an order through the stations. Reaching the shelf marks it ready.
app.post('/api/orders/:id/stage', needLogin, wrap(async (req, res) => {
  const stage = req.body?.stage;
  if (!STAGES.includes(stage) || stage === 'received') throw new InputError('Unknown stage');
  const shelf = text(req.body?.shelf, 10, 'shelf');
  if (stage === 'shelf' && !shelf) throw new InputError('Enter the shelf (for example A3)');
  const set = { stage, ...(stage === 'shelf' ? { shelf: shelf.toUpperCase(), status: 'ready' } : {}) };
  const o = await Order.findOneAndUpdate(
    { _id: oid(req.params.id), status: 'received' },
    { $set: set, $push: { history: { status: stage === 'shelf' ? 'ready' : stage, at: new Date(), by: me(req), note: stage === 'shelf' ? `Shelf ${set.shelf}` : undefined } } },
    { new: true, lean: true }
  );
  if (!o) throw new InputError('Only orders still in process can move between stations');
  res.json(view(o, req));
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
    .select('orderNo customerName stage dueDate items.qty').lean());
}));

// ---------- dues ----------
app.get('/api/dues', needLogin, wrap(async (req, res) => {
  const rows = await Order.aggregate([
    { $match: { balancePaise: { $gt: 0 }, status: { $ne: 'cancelled' } } }, { $sort: { createdAt: 1 } },
    { $group: { _id: '$customerPhone', name: { $last: '$customerName' }, duePaise: { $sum: '$balancePaise' }, orders: { $push: { no: '$orderNo', id: '$_id', token: '$token', status: '$status' } }, since: { $first: '$createdAt' } } },
    { $sort: { duePaise: -1 } },
  ]);
  res.json(rows.map((r) => {
    const payUrl = `${origin(req)}/b/${r.orders[0].token}`;
    return {
      phone: r._id, name: r.name, duePaise: r.duePaise, since: r.since,
      orders: r.orders.map(({ token, ...o }) => o),
      waReminder: whatsappLink(r._id, reminderMessage(r.name, r.duePaise, r.orders.map((o) => o.no), payUrl)),
    };
  }));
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
  const byMode = { cash: 0, upi: 0, card: 0 };
  const staff = {};
  for (const { p } of pay) {
    byMode[p.mode] = (byMode[p.mode] || 0) + p.amountPaise;
    const k = p.by?.name || 'Before staff logins';
    staff[k] = staff[k] || { name: k, cash: 0, upi: 0, card: 0 };
    staff[k][p.mode] += p.amountPaise;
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

app.get('/api/export/:type', needLogin, needOwner, wrap(async (req, res) => {
  const from = istDateRange(String(req.query.from || istYmd())).start;
  const to = istDateRange(String(req.query.to || istYmd())).end;
  if (to - from > 370 * 86400000) throw new InputError('Pick a range of one year or less');
  const day = (d) => istYmd(new Date(d));
  let rows;
  if (req.params.type === 'sales.csv') {
    const orders = await Order.find({ createdAt: { $gte: from, $lt: to } }).sort({ createdAt: 1 }).lean();
    rows = [['Date', 'Invoice No', 'Customer', 'Phone', 'Gross', 'Discount', 'Taxable', 'GST %', 'CGST', 'SGST', 'Total', 'Paid', 'Balance', 'Status', 'Billed by']]
      .concat(orders.map((o) => [day(o.createdAt), o.orderNo, o.customerName, o.customerPhone, paiseToAmount(o.grossPaise ?? o.totalPaise),
        paiseToAmount(o.discountPaise || 0), paiseToAmount(o.taxablePaise ?? o.totalPaise), o.gstRate || 0, paiseToAmount(o.cgstPaise || 0),
        paiseToAmount(o.sgstPaise || 0), paiseToAmount(o.totalPaise), paiseToAmount(o.paidPaise), paiseToAmount(o.balancePaise), o.status, o.createdBy?.name || '']));
  } else if (req.params.type === 'payments.csv') {
    const pay = await Order.aggregate([{ $match: { 'payments.at': { $gte: from, $lt: to } } }, { $unwind: '$payments' },
      { $match: { 'payments.at': { $gte: from, $lt: to } } }, { $sort: { 'payments.at': 1 } }]);
    rows = [['Date', 'Time', 'Receipt No', 'Invoice No', 'Customer', 'Mode', 'Amount', 'Received by']]
      .concat(pay.map((o) => [day(o.payments.at), new Date(o.payments.at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' }),
        o.payments.receiptNo || '', o.orderNo, o.customerName, o.payments.mode.toUpperCase(), paiseToAmount(o.payments.amountPaise), o.payments.by?.name || '']));
  } else throw new InputError('Unknown export');
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="washbae-${req.params.type.replace('.csv', '')}-${day(from)}-to-${day(to - 1)}.csv"` });
  res.send('\ufeff' + rows.map(csvRow).join('\r\n'));
}));

// ---------- owner dashboard ----------
app.get('/api/dashboard', needLogin, needOwner, wrap(async (req, res) => {
  const { start, end } = istDayRange();
  const weekStart = new Date(start.getTime() - 6 * 86400000);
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
  res.json({
    today: { bills: today.bills, billedPaise: today.billedPaise },
    collected: { cashPaise: today.collected.cash, upiPaise: today.collected.upi, cardPaise: today.collected.card },
    byStaff: today.byStaff,
    pending: { orders: pending[0]?.count || 0, paise: pending[0]?.paise || 0 },
    readyCount, dueToday, overdue, week,
    jobs: Object.fromEntries(openJobs.map((j) => [j._id, j.n])),
    stages: Object.fromEntries(stages.map((s) => [s._id, s.n])),
  });
}));

// ---------- pickup & delivery jobs ----------
const jobView = (j) => ({ ...j, mapsUrl: mapsLink(j.address), waOnTheWay: whatsappLink(j.customerPhone,
  j.type === 'pickup' ? `Hi ${j.customerName}, this is Washbae. I'm on the way to pick up your clothes.` : `Hi ${j.customerName}, this is Washbae. Your clothes${j.orderNo ? ` (order ${j.orderNo})` : ''} are out for delivery and will reach you soon.`) });

app.get('/api/jobs', needLogin, wrap(async (req, res) => {
  const v = req.query.view || (req.user.role === 'owner' ? 'open' : 'mine');
  const filter = v === 'mine' ? { 'assignedTo.id': req.user._id, status: { $in: ['open', 'assigned'] } }
    : v === 'done' ? { status: { $in: ['done', 'cancelled'] } }
      : { status: { $in: ['open', 'assigned'] } };
  res.json((await Job.find(filter).sort({ status: 1, createdAt: -1 }).limit(100).lean()).map(jobView));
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
  res.status(201).json(jobView(job.toObject()));
}));

app.post('/api/jobs/:id/assign', needLogin, wrap(async (req, res) => {
  const j = await Job.findOne({ _id: oid(req.params.id, 'Job'), status: { $in: ['open', 'assigned'] } });
  if (!j) throw new InputError('This job is already closed');
  let to;
  if (req.user.role === 'owner' && req.body?.userId) {
    const u = await User.findOne({ _id: oid(req.body.userId, 'Staff member'), active: true }).lean();
    if (!u) throw new InputError('Staff member not found');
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
  res.json(jobView(j.toObject()));
}));

app.post('/api/jobs/:id/close', needLogin, wrap(async (req, res) => {
  const status = req.body?.status === 'cancelled' ? 'cancelled' : 'done';
  const j = await Job.findOne({ _id: oid(req.params.id, 'Job'), status: { $in: ['open', 'assigned'] } });
  if (!j) throw new InputError('This job is already closed');
  if (status === 'done' && j.type === 'pickup') throw new InputError('Close a pickup by making its bill');
  if (status === 'done' && j.type === 'delivery' && j.order) {
    const o = await setStatus(j.order, 'delivered', me(req), `Delivered by ${req.user.name}`);
    if (!o && !(await Order.exists({ _id: j.order, status: 'delivered' }))) throw new InputError("The order can't be marked delivered");
  }
  j.status = status;
  if (!j.assignedTo?.id) j.assignedTo = me(req);
  j.history.push({ status, by: me(req), note: text(req.body?.note, 120, 'note') || undefined });
  await j.save();
  res.json(jobView(j.toObject()));
}));

// ---------- customer portal: public pickup booking ----------
app.post('/api/public/book', rateLimit({ windowMs: 60 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false }), wrap(async (req, res) => {
  const b = req.body || {};
  if (b.website) return res.status(201).json({ jobNo: 'OK' }); // bots fill hidden fields
  const job = await Job.create({
    jobNo: await nextJobNo(), type: 'pickup', source: 'customer', status: 'open',
    customerName: text(b.name, 60, 'your name', true), customerPhone: normalizePhone(b.phone),
    address: text(b.address, 200, 'your address', true), slot: text(b.slot, 60, 'time slot'), notes: text(b.notes, 200, 'notes'),
    history: [{ status: 'open', note: 'Booked online by the customer' }],
  });
  const s = await shop();
  const shopPhone = String(s.phone || '').replace(/\D/g, '').slice(-10);
  res.status(201).json({
    jobNo: job.jobNo,
    waShop: shopPhone.length === 10 ? whatsappLink(shopPhone, `Hi Washbae, I just booked a pickup (${job.jobNo}) for ${job.slot || 'the earliest slot'}.`) : null,
  });
}));
app.get('/api/public/shop', wrap(async (req, res) => {
  const s = await shop();
  res.json({ shopName: s.shopName, phone: s.phone, address: s.address });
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
<title>Tags ${e(o.orderNo)}</title><link rel="stylesheet" href="/fonts.css"><link rel="stylesheet" href="/tag.css"></head><body>
<div class="bar no-print"><b>${e(o.orderNo)}</b> · ${copies} tag${copies > 1 ? 's' : ''}
<a href="/tag/${o._id}?copies=${pieces}">One per piece (${pieces})</a><a href="/tag/${o._id}">One tag</a><button id="print">Print</button><a href="/#/order/${o._id}">Back</a></div>
<div class="sheet">${Array.from({ length: copies }, (_, i) => tag(i)).join('')}</div><script src="/print.js"></script></body></html>`);
}));

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

// ---------- public bill + live tracking page (the WhatsApp link) ----------
const STAGE_LABEL = { received: 'Received', washing: 'Washing', drycleaning: 'Dry cleaning', ironing: 'Ironing', packing: 'Packing', shelf: 'Ready' };
async function findByToken(token) {
  return /^[\w-]{20,30}$/.test(token) ? Order.findOne({ token }).lean() : null;
}
app.get('/b/:token/pdf', wrap(async (req, res) => {
  const o = await findByToken(String(req.params.token));
  if (!o) return res.status(404).send('Bill not found');
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${o.orderNo}.pdf"`, 'Cache-Control': 'no-store' });
  writeInvoicePdf({ ...o, grossPaise: o.grossPaise ?? o.totalPaise }, await shop(), res);
}));
app.get('/b/:token', wrap(async (req, res) => {
  const s = await shop();
  const o = await findByToken(String(req.params.token));
  res.set('Cache-Control', 'no-store');
  if (!o) return res.status(404).type('html').send(page(s, 'Bill not found', '<p class="muted">This bill link is not valid.</p>'));
  const e = escapeHtml;
  const delivery = await Job.findOne({ order: o._id, type: 'delivery', status: { $ne: 'cancelled' } }).sort({ createdAt: -1 }).lean();
  const stage = o.stage || (o.status === 'received' ? 'received' : 'shelf');
  const steps = [
    ['Order received', true, ''],
    ['In process', o.status !== 'received' || stage !== 'received', o.status === 'received' && stage !== 'received' ? STAGE_LABEL[stage] : ''],
    ['Ready', ['ready', 'delivered'].includes(o.status), o.status === 'ready' && o.shelf ? `Shelf ${o.shelf}` : ''],
  ];
  if (delivery) steps.push(['Out for delivery', o.status === 'delivered' || delivery.status === 'assigned', delivery.assignedTo?.name && o.status !== 'delivered' ? `with ${delivery.assignedTo.name}` : '']);
  steps.push([delivery ? 'Delivered' : 'Collected', o.status === 'delivered', '']);
  const track = o.status === 'cancelled' ? '<p class="cancel">This order was cancelled.</p>'
    : `<ol class="track">${steps.map(([label, done, extra]) => `<li class="${done ? 'done' : ''}">${label}${extra ? ` <small>· ${e(extra)}</small>` : ''}</li>`).join('')}</ol>`;
  const rows = o.items.map((i) => `<tr><td>${e(i.name)}<br><small>${i.qty} × ${rupees(i.unitPaise)}</small></td><td class="r">${rupees(i.linePaise)}</td></tr>`).join('');
  const label = { received: 'In process', ready: 'Ready for pickup', delivered: 'Delivered', cancelled: 'Cancelled' }[o.status];
  const pay = s.upiId && o.balancePaise > 0 && o.status !== 'cancelled'
    ? `<a class="btn" href="${e(upiLink(s.upiId, s.shopName, o.balancePaise, o.orderNo))}">Pay ${rupees(o.balancePaise)} by UPI</a>` : '';
  const gst = o.gstPaise > 0 ? `<div class="line"><span>Taxable</span><span>${rupees(o.taxablePaise)}</span></div>
    <div class="line"><span>CGST ${o.gstRate / 2}% + SGST ${o.gstRate / 2}%</span><span>${rupees(o.gstPaise)}</span></div>` : '';
  const disc = o.discountPaise > 0 ? `<div class="line"><span>Discount</span><span>− ${rupees(o.discountPaise)}</span></div>` : '';
  const live = o.status !== 'delivered' && o.status !== 'cancelled';
  res.type('html').send(page(s, `Bill ${o.orderNo}`, `
    <div class="head"><div><div class="mono small">${o.gstPaise > 0 ? 'TAX INVOICE' : 'BILL'}</div><div class="no">${e(o.orderNo)}</div></div><span class="pill ${o.status}">${label}</span></div>
    <p class="mono small">${e(o.customerName)} · ${formatDate(o.createdAt)}<br>Ready by ${formatDate(o.dueDate)}</p>
    ${track}
    <table>${rows}</table>
    ${disc}${gst}
    <div class="tot"><span>Total</span><b>${rupees(o.totalPaise)}</b></div>
    <div class="line"><span>Paid</span><span>${rupees(o.paidPaise)}</span></div>
    <div class="line bal"><span>Balance</span><span>${rupees(o.balancePaise)}</span></div>
    ${pay}<a class="btn ghost" href="/b/${e(o.token)}/pdf">Download PDF bill</a>
    <p class="mono small foot">${e(s.shopName)}${s.address ? ' · ' + e(s.address) : ''}${s.phone ? ' · ' + e(s.phone) : ''}${o.gstin ? '<br>GSTIN ' + e(o.gstin) : ''}<br>${e(s.billFooter || '')}${live ? '<br>This page updates by itself.' : ''}</p>`, live));
}));

function page(s, title, body, refresh = false) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${refresh ? '<meta http-equiv="refresh" content="30">' : ''}<title>${escapeHtml(title)} · ${escapeHtml(s.shopName)}</title><link rel="stylesheet" href="/fonts.css"><link rel="stylesheet" href="/bill.css"></head>
<body><main class="bill"><div class="brand"><span>${escapeHtml(s.shopName.toLowerCase())}</span><i>bill</i></div>${body}</main></body></html>`;
}

app.use(express.static(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public'), { maxAge: PROD ? '1h' : 0, extensions: ['html'] }));

app.use((err, req, res, next) => {
  if (err instanceof InputError) return res.status(400).json({ error: err.message });
  if (err?.name === 'ValidationError') return res.status(400).json({ error: 'Some details are missing or wrong' });
  if (err?.code === 11000) return res.status(409).json({ error: 'That already exists' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong. Try again.' });
});

mongoose.set('strictQuery', true);
mongoose.connect(MONGODB_URI, { serverSelectionTimeoutMS: 15000, dbName: process.env.DB_NAME || undefined })
  .then(async () => {
    await Promise.all([Order.init(), Price.init(), User.init(), Job.init()]);
    await shop();
    await ensureBuiltIns();
    await seedPrices();
    app.listen(PORT, () => console.log(`Washbae running on port ${PORT}`));
  })
  .catch((err) => {
    console.error('Startup failed:', err.message);
    process.exit(1);
  });
