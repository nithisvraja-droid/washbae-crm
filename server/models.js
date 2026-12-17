import mongoose from 'mongoose';
import { PRICES } from './prices.js';

const { Schema, model } = mongoose;

// Money is stored in whole paise (integers) so totals never have rounding errors.

const priceSchema = new Schema(
  {
    group: { type: String, required: true, trim: true }, // "Wash & Iron"
    name: { type: String, required: true, trim: true }, // "Shirt"
    pricePaise: { type: Number, required: true, min: 0 },
    days: { type: Number, default: 2, min: 0, max: 30 },
    active: { type: Boolean, default: true },
    sort: { type: Number, default: 0 },
  },
  { timestamps: true }
);

const itemSchema = new Schema(
  { code: String, name: String, unitPaise: Number, qty: Number, linePaise: Number },
  { _id: false }
);

const paymentSchema = new Schema(
  { amountPaise: Number, mode: { type: String, enum: ['cash', 'upi'] }, at: { type: Date, default: Date.now } },
  { _id: false }
);

const historySchema = new Schema({ status: String, at: { type: Date, default: Date.now } }, { _id: false });

export const STATUSES = ['received', 'ready', 'delivered'];

const orderSchema = new Schema(
  {
    orderNo: { type: String, required: true, unique: true },
    seq: { type: Number, required: true },
    customerName: { type: String, required: true, trim: true },
    customerPhone: { type: String, required: true, trim: true },
    items: { type: [itemSchema], validate: (v) => v.length > 0 },
    totalPaise: { type: Number, required: true },
    paidPaise: { type: Number, default: 0 },
    balancePaise: { type: Number, required: true },
    payments: [paymentSchema],
    status: { type: String, enum: STATUSES, default: 'received' },
    history: [historySchema],
    dueDate: Date,
    token: { type: String, required: true, unique: true },
  },
  { timestamps: true }
);
orderSchema.index({ createdAt: -1 });
orderSchema.index({ status: 1, dueDate: 1 });
orderSchema.index({ customerPhone: 1 });
orderSchema.index({ 'payments.at': 1 });

const counterSchema = new Schema({ _id: String, seq: { type: Number, default: 0 } });

export const Price = model('Price', priceSchema);
export const Order = model('Order', orderSchema);
export const Counter = model('Counter', counterSchema);

// Atomic increment: two bills saved at the same moment never share a number.
export async function nextOrderNo() {
  const c = await Counter.findOneAndUpdate({ _id: 'order' }, { $inc: { seq: 1 } }, { upsert: true, new: true });
  return { seq: c.seq, orderNo: `WB-${String(c.seq).padStart(4, '0')}` };
}

// First run only: fill an empty price list with the starting prices.
export async function seedPrices() {
  if ((await Price.estimatedDocumentCount()) > 0) return;
  await Price.insertMany(PRICES.map((p, i) => ({ group: p.group, name: p.name, pricePaise: p.pricePaise, days: p.days, sort: i })));
}
