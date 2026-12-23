import mongoose from 'mongoose';
import { randomBytes } from 'node:crypto';
import { PRICES } from './prices.js';
import { branchScope, branchInfo, needBranch, inBranch, matchBranch, BRANCHES, CODES, HOME } from './branches.js';

const { Schema, model } = mongoose;

// Money is stored in whole paise (integers) so totals never have rounding errors.

const userSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    role: { type: String, enum: ['owner', 'staff'], default: 'staff' },
    branch: { type: String, enum: [...CODES, 'both'] }, // where they work; empty = the home branch. The owner works everywhere
    pinKey: { type: String, required: true, unique: true }, // HMAC of the PIN, never the PIN itself
    canDiscount: { type: Boolean, default: false },
    canEdit: { type: Boolean, default: false }, // may change a saved bill (always with a reason, always logged)
    active: { type: Boolean, default: true },
    builtIn: { type: Boolean, default: false }, // accounts created from OWNER_PIN / STAFF_PIN
    // Two-step login with an authenticator app (optional, for the owner).
    totpOn: { type: Boolean, default: false },
    totpSecret: { type: String, select: false },
    totpPending: { type: String, select: false }, // during setup, until the first code is confirmed
    totpLastStep: { type: Number, select: false }, // so a code cannot be used twice
    backupCodes: { type: [String], select: false }, // SHA-256 of unused backup codes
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
    alertEmail: { type: String, default: '' }, // the same alerts by email
    secret: { type: String, select: false }, // signs login cookies; made once, kept in the database
    keys: { type: Schema.Types.Mixed, select: false, default: {} },
    backupKeyHash: { type: String, select: false }, // SHA-256 of the key the nightly backup job uses
    racks: { labels: { type: [String], default: [] }, perRack: { type: Number, default: 3 } }, // shelf/rack positions for ready orders
    hours: { type: String, default: '' }, // opening hours shown to customers
    logo: { type: Buffer, select: false }, // shop logo for bills and customer pages
    logoType: String,
    logoAt: Date,
    wentLiveAt: Date, // when the owner cleared the test bills and started for real; can only happen once
    lastBackupAt: Date,
    // Accounts: where the books start, opening balances, SAC code and the Tally ledger names the CA uses.
    books: {
      startDate: { type: String, default: '' }, // YYYY-MM-DD; movements before this are ignored
      openingCashPaise: { type: Number, default: 0 },
      openingBankPaise: { type: Number, default: 0 },
      bankName: { type: String, default: '' },
      sac: { type: String, default: '9997' },
      state: { type: String, default: 'Tamil Nadu' },
      tallyCompany: { type: String, default: '' },
      customerMode: { type: String, enum: ['single', 'each'], default: 'single' },
      ledgers: { type: Schema.Types.Mixed, default: {} },
    }, // WhatsApp / Razorpay / MSG91 keys the owner saved in the app; never sent to browsers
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
  { code: String, name: String, service: String, unitPaise: Number, qty: Number, linePaise: Number, deliveredQty: { type: Number, default: 0 } },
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
// Money given back to the customer. paidPaise on the order is what the shop keeps: payments minus refunds.
const refundSchema = new Schema(
  { refundNo: String, amountPaise: Number, mode: { type: String, enum: ['cash', 'upi', 'card', 'online'] }, ofReceipt: String,
    gatewayId: String, reason: String, at: { type: Date, default: Date.now }, by: who },
  { _id: false }
);
const historySchema = new Schema({ status: String, at: { type: Date, default: Date.now }, by: who, note: String, machine: String }, { _id: false });
const feedbackSchema = new Schema({ rating: { type: Number, min: 1, max: 5 }, comment: String, at: { type: Date, default: Date.now } }, { _id: false });

export const STATUSES = ['received', 'ready', 'delivered', 'cancelled'];
// Facility stages an order moves through before it is ready. Reaching 'shelf' marks the order ready.
export const STAGES = ['received', 'washing', 'drycleaning', 'drying', 'ironing', 'packing', 'shelf'];
export const STATIONS = ['washing', 'drycleaning', 'drying', 'ironing', 'packing'];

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
    customerGstin: String, // business customers: their GSTIN, for B2B invoices in GSTR-1
    lang: { type: String, enum: ['en', 'ta'] }, // the customer's language, for the bill page and WhatsApp texts
    clientId: String, // set by the app for every bill, so a bill saved offline and sent twice is created once
    totalPaise: { type: Number, required: true },
    paidPaise: { type: Number, default: 0 },
    balancePaise: { type: Number, required: true },
    payments: [paymentSchema],
    refunds: [refundSchema],
    refundedPaise: { type: Number, default: 0 },
    editCount: { type: Number, default: 0 },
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
orderSchema.index({ clientId: 1 }, { unique: true, sparse: true });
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
    clientId: { type: String }, // set by the booking form so a retried or double-tapped booking is saved once
    customerName: { type: String, required: true, trim: true },
    customerPhone: { type: String, required: true, trim: true },
    address: { type: String, required: true, trim: true },
    slot: { type: String, default: '' }, // e.g. "Sat 19 Dec, 4–6 pm"
    notes: { type: String, default: '' },
    source: { type: String, enum: ['shop', 'customer'], default: 'shop' },
    account: { type: Schema.Types.ObjectId, ref: 'Account' }, // the email login it was booked from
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
jobSchema.index({ clientId: 1 }, { unique: true, partialFilterExpression: { clientId: { $type: 'string' } } });

// Customer accounts for the portal. Orders still carry the name and phone, so old orders work without one.
const customerSchema = new Schema(
  {
    phone: { type: String, required: true, unique: true },
    name: { type: String, default: '', trim: true },
    addresses: { type: [String], default: [] },
    promos: { type: Boolean, default: true }, // happy to get offers on WhatsApp
    lang: { type: String, enum: ['en', 'ta'] }, // language for pages and WhatsApp messages; empty = English
    email: { type: String, default: '' }, // bills and updates also go here
    emailUpdates: { type: Boolean, default: true },
    lastLoginAt: Date,
    remindedAt: Date, // last automatic payment reminder
  },
  { timestamps: true }
);

customerSchema.index({ email: 1 });

// A login by email or Google. It shows a customer's bills only once it is linked to their mobile number, and that needs
// proof: a code sent to the number, a bill number, or staff confirming it at the counter. Until then the number the
// person typed is only a claim (claimPhone).
const accountSchema = new Schema(
  { email: { type: String, required: true, unique: true }, name: { type: String, default: '' }, google: { type: Boolean, default: false },
    phone: { type: String, index: true }, claimPhone: { type: String, index: true }, lastLoginAt: Date },
  { timestamps: true }
);

// One-time login codes for the customer portal. Only a keyed hash is stored; MongoDB deletes them when they expire.
const otpSchema = new Schema({ phone: { type: String, required: true }, hash: String, attempts: { type: Number, default: 0 }, expiresAt: Date }, { timestamps: true });
otpSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
otpSchema.index({ phone: 1, createdAt: -1 });

// Log of automatic WhatsApp messages, so the owner can see what went out. Kept 90 days.
const noticeSchema = new Schema({ kind: String, channel: { type: String, default: 'whatsapp' }, to: String, phone: String, ref: String, ok: Boolean, error: String, at: { type: Date, default: Date.now } });
noticeSchema.index({ at: 1 }, { expireAfterSeconds: 90 * 86400 });
noticeSchema.index({ ref: 1, at: 1 }); // messages shown on an order

// ---------- accounts ----------
const moneyOut = new Schema(
  { amountPaise: Number, mode: { type: String, enum: ['cash', 'upi', 'bank', 'card'] }, ref: String, at: { type: Date, default: Date.now }, by: who },
  { _id: false }
);
const voidSchema = new Schema({ at: Date, by: who, reason: String }, { _id: false });

const supplierSchema = new Schema(
  { name: { type: String, required: true, trim: true }, phone: String, gstin: String, interState: { type: Boolean, default: false }, active: { type: Boolean, default: true } },
  { timestamps: true }
);

// One expense or purchase bill. Never edited: a mistake is voided (with a reason) and entered again, so the books keep a trail.
const expenseSchema = new Schema(
  {
    no: { type: String, required: true, unique: true }, // E-0001
    date: { type: Date, required: true }, // bill date
    category: { type: String, required: true },
    description: String,
    supplier: { id: { type: Schema.Types.ObjectId, ref: 'Supplier' }, name: String, gstin: String },
    billNo: String,
    interState: { type: Boolean, default: false },
    gstRate: { type: Number, default: 0 },
    itc: { type: Boolean, default: false }, // GST on this bill can be claimed back
    taxablePaise: Number, cgstPaise: Number, sgstPaise: Number, igstPaise: Number,
    totalPaise: { type: Number, required: true },
    paidPaise: { type: Number, default: 0 },
    advanceRecoveredPaise: { type: Number, default: 0 }, // salary: part settled from the staff member's advance
    balancePaise: { type: Number, default: 0 },
    payments: [moneyOut],
    staff: { id: { type: Schema.Types.ObjectId, ref: 'User' }, name: String },
    stock: { id: { type: Schema.Types.ObjectId, ref: 'StockItem' }, name: String, qty: Number, unit: String },
    voided: voidSchema,
    by: who,
  },
  { timestamps: true }
);
expenseSchema.index({ date: -1 });
expenseSchema.index({ 'payments.at': 1 });
expenseSchema.index({ 'supplier.id': 1, balancePaise: 1 });
expenseSchema.index({ 'staff.id': 1, category: 1 });

// Money moving without a bill: cash to bank, owner's money in/out, other income, cash count differences.
const cashEntrySchema = new Schema(
  {
    no: { type: String, required: true, unique: true }, // C-0001
    type: { type: String, enum: ['deposit', 'withdraw', 'capital', 'drawings', 'income', 'adjust'], required: true },
    account: { type: String, enum: ['cash', 'bank'], default: 'cash' },
    amountPaise: { type: Number, required: true }, // adjust: + excess, - shortage
    note: String,
    at: { type: Date, default: Date.now },
    voided: voidSchema,
    by: who,
  },
  { timestamps: true }
);
cashEntrySchema.index({ at: 1 });

// End-of-day cash count.
const cashCloseSchema = new Schema(
  { day: { type: String, required: true }, expectedPaise: Number, countedPaise: Number, differencePaise: Number, note: String, by: who },
  { timestamps: true }
);

cashCloseSchema.index({ branch: 1, day: 1 }, { unique: true }); // each branch counts its own drawer

const stockItemSchema = new Schema(
  { name: { type: String, required: true, trim: true }, unit: { type: String, default: 'kg' }, qty: { type: Number, default: 0 }, reorderAt: { type: Number, default: 0 }, active: { type: Boolean, default: true } },
  { timestamps: true }
);
const stockMoveSchema = new Schema(
  { item: { id: { type: Schema.Types.ObjectId, ref: 'StockItem' }, name: String, unit: String }, qty: Number, kind: { type: String, enum: ['in', 'use', 'adjust'] }, ref: String, note: String, at: { type: Date, default: Date.now }, by: who },
  { timestamps: true }
);
stockMoveSchema.index({ 'item.id': 1, at: -1 });

// Problems seen by the server or by the app on someone's phone, so the owner can see them. Kept 30 days.
const errorLogSchema = new Schema({ source: { type: String, enum: ['server', 'app'] }, message: String, where: String, user: String, at: { type: Date, default: Date.now } });
errorLogSchema.index({ at: 1 }, { expireAfterSeconds: 30 * 86400 });

// Every Tally export, so the owner can see what the CA already has.
const tallyExportSchema = new Schema({ from: String, to: String, vouchers: Number, by: who, at: { type: Date, default: Date.now } });

const counterSchema = new Schema({ _id: String, seq: { type: Number, default: 0 } });

for (const x of [priceSchema, orderSchema, jobSchema, expenseSchema, cashEntrySchema, cashCloseSchema, stockItemSchema, stockMoveSchema]) branchScope(x);
for (const x of [noticeSchema, tallyExportSchema]) branchScope(x, { loose: true });

export const User = model('User', userSchema);
export const Settings = model('Settings', settingsSchema);
export const Price = model('Price', priceSchema);
export const Order = model('Order', orderSchema);
export const Counter = model('Counter', counterSchema);
export const Job = model('Job', jobSchema);
export const Customer = model('Customer', customerSchema);
export const Otp = model('Otp', otpSchema);
export const Notice = model('Notice', noticeSchema);
export const Supplier = model('Supplier', supplierSchema);
export const Expense = model('Expense', expenseSchema);
export const CashEntry = model('CashEntry', cashEntrySchema);
export const CashClose = model('CashClose', cashCloseSchema);
export const StockItem = model('StockItem', stockItemSchema);
export const StockMove = model('StockMove', stockMoveSchema);
export const TallyExport = model('TallyExport', tallyExportSchema);
export const ErrorLog = model('ErrorLog', errorLogSchema);

// Every message from the payment gateway, kept so each online payment can be matched to an order and a receipt.
const paymentEventSchema = new Schema({
  key: { type: String, required: true, unique: true }, // event + payment or link id: Razorpay retries are stored once
  event: String, outcome: { type: String, enum: ['recorded', 'duplicate', 'unmatched', 'failed', 'expired', 'cancelled', 'other'] },
  paymentId: String, linkId: String, orderId: String, orderNo: String, receiptNo: String, amountPaise: Number,
  method: String, reason: String, via: { type: String, enum: ['webhook', 'return'] }, at: { type: Date, default: Date.now },
});
paymentEventSchema.index({ at: -1 });
branchScope(paymentEventSchema, { loose: true });
export const PaymentEvent = model('PaymentEvent', paymentEventSchema);

// Audit log: one entry per action, never changed or deleted. Each entry carries the hash of the one
// before it, so editing or removing any entry breaks the chain and the owner's check shows where.
const auditSchema = new Schema({
  seq: { type: Number, required: true, unique: true },
  at: { type: Date, required: true },
  action: { type: String, required: true },
  kind: { type: String, enum: ['security', 'money', 'order', 'setup', 'customer', 'other'], default: 'other' },
  by: { id: String, name: String, role: String },
  ip: String,
  ref: String, // bill, receipt, booking or other number the action was about
  summary: String,
  before: Schema.Types.Mixed,
  after: Schema.Types.Mixed,
  ok: { type: Boolean, default: true },
  branch: String, // where the person was working; empty for things that belong to no branch
  prevHash: String,
  hash: { type: String, required: true },
}, { versionKey: false, minimize: false });
auditSchema.index({ at: -1 });
auditSchema.index({ kind: 1, at: -1 });
auditSchema.index({ 'by.name': 1, at: -1 });
auditSchema.index({ ref: 1 });
const frozen = function () { throw new Error('Audit entries cannot be changed or deleted'); };
for (const op of ['updateOne', 'updateMany', 'findOneAndUpdate', 'findOneAndReplace', 'replaceOne', 'deleteOne', 'deleteMany', 'findOneAndDelete']) {
  auditSchema.pre(op, frozen);
}
auditSchema.pre('save', function (next) { if (!this.isNew) return next(new Error('Audit entries cannot be changed')); next(); });
export const AuditLog = model('AuditLog', auditSchema);

// A problem a customer reported (damage, missing item, delay, billing). Staff resolve it from the Issues page.
export const ISSUE_TOPICS = ['Damage or stain', 'Missing item', 'Delay', 'Billing or payment', 'Other'];
const issueSchema = new Schema({
  issueNo: { type: String, required: true, unique: true }, customerPhone: String, customerName: String,
  orderNo: String, order: { type: Schema.Types.ObjectId, ref: 'Order' }, topic: { type: String, enum: ISSUE_TOPICS }, message: String,
  status: { type: String, enum: ['open', 'resolved'], default: 'open' }, resolution: String, resolvedBy: who, resolvedAt: Date,
}, { timestamps: true });
issueSchema.index({ status: 1, createdAt: -1 });
branchScope(issueSchema);
export const Issue = model('Issue', issueSchema);

// Atomic counters: two bills or receipts at the same moment never share a number. Each branch has its own run of
// numbers (Erode WB-0001, J-0001; Tiruppur WT-0001, TJ-0001), so neither has gaps because of the other.
export const counterId = (name, branch) => (branch === HOME ? name : `${name}:${branch}`);
async function next(name, branch) {
  const c = await Counter.findOneAndUpdate({ _id: counterId(name, branch) }, { $inc: { seq: 1 } }, { upsert: true, new: true });
  return c.seq;
}
export async function nextOrderNo() {
  const branch = needBranch();
  const seq = await next('order', branch);
  return { seq, orderNo: `${branchInfo(branch).bill}-${String(seq).padStart(4, '0')}` };
}
const numbered = (name, letters) => async () => {
  const branch = needBranch();
  return `${branchInfo(branch).mark}${letters}-${String(await next(name, branch)).padStart(4, '0')}`;
};
export const nextJobNo = numbered('job', 'J');
export const nextExpenseNo = numbered('expense', 'E');
export const nextCashNo = numbered('cash', 'C');
export const nextRefundNo = numbered('refund', 'RF');
export const nextReceiptNo = numbered('receipt', 'R');
export const nextIssueNo = numbered('issue', 'IS');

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

// First run only: fill an empty price list with the starting prices. A branch with no prices starts with the home branch's.
export async function seedPrices() {
  if ((await Price.countDocuments({ branch: matchBranch(HOME) })) === 0) {
    await inBranch(HOME, async () => { await Price.create(PRICES.map((p, i) => ({ group: p.group, name: p.name, pricePaise: p.pricePaise, days: p.days, sort: i }))); });
  }
  for (const { code } of BRANCHES) if (code !== HOME && (await Price.countDocuments({ branch: code })) === 0) await copyPrices(HOME, code);
}
/** Puts one branch's price list into another: same items and prices. Items only the other branch has are left alone. */
export async function copyPrices(from, to) {
  const list = await Price.find({ branch: matchBranch(from) }).lean();
  let changed = 0;
  for (const p of list) {
    const r = await Price.updateOne({ branch: matchBranch(to), group: p.group, name: p.name }, { $set: { pricePaise: p.pricePaise, days: p.days, active: p.active, sort: p.sort } });
    if (!r.matchedCount) { await Price.create({ branch: to, group: p.group, name: p.name, pricePaise: p.pricePaise, days: p.days, active: p.active, sort: p.sort }); changed += 1; } else changed += r.modifiedCount;
  }
  return changed;
}

// Photos of garments taken at the counter (stains, damage, missing buttons), so a claim is settled by looking.
// Small JPEGs, kept in the database and deleted by themselves: 60 days after they are taken, or 14 days after
// delivery, or 90 days after the customer reports a problem with that order (whichever applies last).
export const PHOTO_MAX_PER_ORDER = 8;
export const PHOTO_MAX_BYTES = 350 * 1024;
export const PHOTO_STORE_MAX = 220 * 1024 * 1024; // the free database holds 512 MB in all
const photoSchema = new Schema({
  key: { type: String, required: true, unique: true }, // set by the phone, so a photo sent twice is stored once
  order: { type: Schema.Types.ObjectId, ref: 'Order', required: true, index: true }, orderNo: String,
  note: { type: String, default: '' }, data: { type: Buffer, required: true, select: false }, size: Number,
  by: who, at: { type: Date, default: Date.now }, claim: { type: Boolean, default: false }, expiresAt: { type: Date, required: true },
});
photoSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const GarmentPhoto = model('GarmentPhoto', photoSchema);
export const Account = model('Account', accountSchema);
