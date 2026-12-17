import mongoose from 'mongoose';
import { randomBytes } from 'node:crypto';
import { PRICES } from './prices.js';

const { Schema, model } = mongoose;

// Money is stored in whole paise (integers) so totals never have rounding errors.

const userSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    role: { type: String, enum: ['owner', 'staff'], default: 'staff' },
    pinKey: { type: String, required: true, unique: true }, // HMAC of the PIN, never the PIN itself
    canDiscount: { type: Boolean, default: false },
    active: { type: Boolean, default: true },
    builtIn: { type: Boolean, default: false }, // accounts created from OWNER_PIN / STAFF_PIN
  },
  { timestamps: true }
);

const settingsSchema = new Schema(
  {
    _id: { type: String, default: 'shop' },
    shopName: { type: String, default: 'Washbae' },
    address: { type: String, default: '' },
    phone: { type: String, default: '' },
    upiId: { type: String, default: '' },
    gstin: { type: String, default: '' },
    gstRate: { type: Number, enum: [0, 5, 12, 18], default: 0 },
    gstInclusive: { type: Boolean, default: true },
    billFooter: { type: String, default: 'Thank you! Please collect your clothes within 15 days.' },
    machines: { type: [String], default: [] }, // e.g. "Washer 1", for machine usage reports
    autoWhatsApp: { type: Boolean, default: true }, // send automatic messages when the WhatsApp API is set up
    alertPhones: { type: [String], default: [] }, // shop numbers that get a WhatsApp alert for every booking, order and online payment
    secret: { type: String, select: false }, // signs login cookies; made once, kept in the database
    keys: { type: Schema.Types.Mixed, select: false, default: {} }, // WhatsApp / Razorpay / MSG91 keys the owner saved in the app; never sent to browsers
  },
  { timestamps: true }
);

const priceSchema = new Schema(
  {
    group: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    pricePaise: { type: Number, required: true, min: 0 },
    days: { type: Number, default: 2, min: 0, max: 30 },
    active: { type: Boolean, default: true },
    sort: { type: Number, default: 0 },
  },
  { timestamps: true }
);

const who = { id: { type: Schema.Types.ObjectId, ref: 'User' }, name: String };

const itemSchema = new Schema(
  { code: String, name: String, service: String, unitPaise: Number, qty: Number, linePaise: Number },
  { _id: false }
);
const paymentSchema = new Schema(
  {
    receiptNo: String,
    amountPaise: Number,
    mode: { type: String, enum: ['cash', 'upi', 'card', 'online'] },
    gatewayId: String, // Razorpay payment id, so a payment is never recorded twice
    at: { type: Date, default: Date.now },
    by: who,
  },
  { _id: false }
);
const historySchema = new Schema({ status: String, at: { type: Date, default: Date.now }, by: who, note: String, machine: String }, { _id: false });
const feedbackSchema = new Schema({ rating: { type: Number, min: 1, max: 5 }, comment: String, at: { type: Date, default: Date.now } }, { _id: false });

export const STATUSES = ['received', 'ready', 'delivered', 'cancelled'];
// Facility stages an order moves through before it is ready. Reaching 'shelf' marks the order ready.
export const STAGES = ['received', 'washing', 'drycleaning', 'ironing', 'packing', 'shelf'];

const orderSchema = new Schema(
  {
    orderNo: { type: String, required: true, unique: true },
    seq: { type: Number, required: true },
    customerName: { type: String, required: true, trim: true },
    customerPhone: { type: String, required: true, trim: true },
    items: { type: [itemSchema], validate: (v) => v.length > 0 },
    grossPaise: Number,
    discountPaise: { type: Number, default: 0 },
    taxablePaise: Number,
    gstRate: { type: Number, default: 0 },
    gstPaise: { type: Number, default: 0 },
    cgstPaise: { type: Number, default: 0 },
    sgstPaise: { type: Number, default: 0 },
    gstin: String, // the shop's GSTIN at the time of billing
    totalPaise: { type: Number, required: true },
    paidPaise: { type: Number, default: 0 },
    balancePaise: { type: Number, required: true },
    payments: [paymentSchema],
    status: { type: String, enum: STATUSES, default: 'received' },
    history: [historySchema],
    cancelReason: String,
    stage: { type: String, enum: STAGES, default: 'received' },
    shelf: { type: String, default: '' },
    address: { type: String, default: '' },
    notes: { type: String, default: '' }, // garment notes at intake: stains, damage, missing buttons
    verified: { type: Boolean, default: false }, // pieces counted and checked with the customer
    worker: who, // who processes this order in the facility
    feedback: feedbackSchema,
    delayNotifiedAt: Date, // last 'running late' message
    dueDate: Date,
    token: { type: String, required: true, unique: true },
    createdBy: who,
  },
  { timestamps: true }
);
orderSchema.index({ createdAt: -1 });
orderSchema.index({ status: 1, dueDate: 1 });
orderSchema.index({ customerPhone: 1, createdAt: -1 });
orderSchema.index({ 'payments.at': 1 });
orderSchema.index({ balancePaise: 1, status: 1 }); // dues
orderSchema.index({ 'feedback.at': 1 }, { sparse: true }); // ratings in analytics

// Pickup and delivery jobs: booked by the shop or by the customer, done by staff.
const jobSchema = new Schema(
  {
    jobNo: { type: String, required: true, unique: true },
    type: { type: String, enum: ['pickup', 'delivery'], required: true },
    customerName: { type: String, required: true, trim: true },
    customerPhone: { type: String, required: true, trim: true },
    address: { type: String, required: true, trim: true },
    slot: { type: String, default: '' }, // e.g. "Sat 19 Dec, 4–6 pm"
    notes: { type: String, default: '' },
    source: { type: String, enum: ['shop', 'customer'], default: 'shop' },
    status: { type: String, enum: ['open', 'assigned', 'done', 'cancelled'], default: 'open' },
    assignedTo: who,
    order: { type: Schema.Types.ObjectId, ref: 'Order' },
    orderNo: String,
    history: [historySchema],
    createdBy: who,
  },
  { timestamps: true }
);
jobSchema.index({ status: 1, createdAt: -1 });
jobSchema.index({ 'assignedTo.id': 1, status: 1 });
jobSchema.index({ customerPhone: 1, status: 1 }); // customer portal bookings

// Customer accounts for the portal. Orders still carry the name and phone, so old orders work without one.
const customerSchema = new Schema(
  {
    phone: { type: String, required: true, unique: true },
    name: { type: String, default: '', trim: true },
    addresses: { type: [String], default: [] },
    promos: { type: Boolean, default: true }, // happy to get offers on WhatsApp
    lastLoginAt: Date,
    remindedAt: Date, // last automatic payment reminder
  },
  { timestamps: true }
);

// One-time login codes for the customer portal. Only a keyed hash is stored; MongoDB deletes them when they expire.
const otpSchema = new Schema({ phone: { type: String, required: true }, hash: String, attempts: { type: Number, default: 0 }, expiresAt: Date }, { timestamps: true });
otpSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
otpSchema.index({ phone: 1, createdAt: -1 });

// Log of automatic WhatsApp messages, so the owner can see what went out. Kept 90 days.
const noticeSchema = new Schema({ kind: String, phone: String, ref: String, ok: Boolean, error: String, at: { type: Date, default: Date.now } });
noticeSchema.index({ at: 1 }, { expireAfterSeconds: 90 * 86400 });

const counterSchema = new Schema({ _id: String, seq: { type: Number, default: 0 } });

export const User = model('User', userSchema);
export const Settings = model('Settings', settingsSchema);
export const Price = model('Price', priceSchema);
export const Order = model('Order', orderSchema);
export const Counter = model('Counter', counterSchema);
export const Job = model('Job', jobSchema);
export const Customer = model('Customer', customerSchema);
export const Otp = model('Otp', otpSchema);
export const Notice = model('Notice', noticeSchema);

// Atomic counters: two bills or receipts at the same moment never share a number.
async function next(name) {
  const c = await Counter.findOneAndUpdate({ _id: name }, { $inc: { seq: 1 } }, { upsert: true, new: true });
  return c.seq;
}
export async function nextOrderNo() {
  const seq = await next('order');
  return { seq, orderNo: `WB-${String(seq).padStart(4, '0')}` };
}
export async function nextJobNo() {
  return `J-${String(await next('job')).padStart(4, '0')}`;
}
export async function nextReceiptNo() {
  return `R-${String(await next('receipt')).padStart(4, '0')}`;
}

export async function getSettings() {
  let s = await Settings.findById('shop').select('+secret').lean();
  if (!s) {
    await Settings.updateOne({ _id: 'shop' }, { $setOnInsert: { secret: randomBytes(32).toString('hex') } }, { upsert: true });
    s = await Settings.findById('shop').select('+secret').lean();
  }
  if (!s.secret) {
    await Settings.updateOne({ _id: 'shop', secret: { $exists: false } }, { $set: { secret: randomBytes(32).toString('hex') } });
    s = await Settings.findById('shop').select('+secret').lean();
  }
  return s;
}

// First run only: fill an empty price list with the starting prices.
export async function seedPrices() {
  if ((await Price.estimatedDocumentCount()) > 0) return;
  await Price.insertMany(PRICES.map((p, i) => ({ group: p.group, name: p.name, pricePaise: p.pricePaise, days: p.days, sort: i })));
}
