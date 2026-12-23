// Accounts routes: expenses & purchases, suppliers, cash & bank book, stock, salaries & advances,
// profit & loss, GST summaries and the Tally export. The maths lives in accounts.js.
import mongoose from 'mongoose';
import {
  Order, User, Supplier, Expense, CashEntry, CashClose, StockItem, StockMove, TallyExport, Settings, nextExpenseNo, nextCashNo,
} from './models.js';
import { currentBranch, needBranch, allowedBranches, settingsId, BRANCH_BOOKS } from './branches.js';
import { InputError, parseRupees, rupeesOrZero, istDateRange, istYmd, csvRow, paiseToAmount } from './bill.js';
import {
  CATEGORIES, CATEGORY, CORE_LEDGERS, ENTRY_TYPES, ledgerNames, gstin, splitGst, cashBook, profitAndLoss, gstSummary,
  tallyVouchers, tallyLedgers, tallyVouchersXml, tallyMastersXml,
} from './accounts.js';

const MODES = ['cash', 'upi', 'bank', 'card'];
const STAFF_CATEGORIES = ['detergent', 'packaging', 'fuel', 'repairs', 'water', 'other']; // petty cash staff may record
const money = (v, label) => {
  const p = parseRupees(v);
  if (!(p > 0)) throw new InputError(`Enter ${label}`);
  return p;
};
const optMoney = (v) => (String(v ?? '').trim() === '' ? 0 : rupeesOrZero(v));
const noonIST = (ymd) => new Date(istDateRange(ymd).start.getTime() + 12 * 3600000);

export function mountBooks(app, { wrap, needLogin, needOwner, text, me, shop, resetShop }) {
  const oid = (v, what) => {
    if (!mongoose.isValidObjectId(v)) throw new InputError(`${what} not found`);
    return v;
  };
  const range = (req, maxDays = 370) => {
    const from = istDateRange(String(req.query.from || istYmd())).start;
    const to = istDateRange(String(req.query.to || req.query.from || istYmd())).end;
    if (to <= from) throw new InputError('The end date is before the start date');
    if (to - from > maxDays * 86400000) throw new InputError('Pick a range of one year or less');
    return { from, to };
  };
  const books = async () => (await shop()).books || {};
  const booksStart = (b) => (b.startDate ? istDateRange(b.startDate).start : new Date(0));
  const advanceBalance = async (staffId) => {
    const r = await Expense.aggregate([
      { $match: { 'staff.id': new mongoose.Types.ObjectId(String(staffId)), 'voided.at': { $exists: false } } },
      { $group: { _id: null, given: { $sum: { $cond: [{ $eq: ['$category', 'advance'] }, '$totalPaise', 0] } }, back: { $sum: '$advanceRecoveredPaise' } } },
    ]);
    return (r[0]?.given || 0) - (r[0]?.back || 0);
  };

  // ---------- reference data for the forms ----------
  app.get('/api/books/meta', needLogin, wrap(async (req, res) => {
    const owner = req.user.role === 'owner';
    const [suppliers, team, stock] = await Promise.all([
      Supplier.find({ active: true }).sort({ name: 1 }).lean(),
      owner ? User.find({ active: true }).sort({ name: 1 }).select('name role branch').lean().then((l) => l.filter((u) => !currentBranch() || allowedBranches(u).includes(currentBranch()))) : [],
      StockItem.find({ active: true }).sort({ name: 1 }).lean(),
    ]);
    res.json({
      categories: CATEGORIES.filter((c) => owner || STAFF_CATEGORIES.includes(c.key)).map(({ key, label, kind }) => ({ key, label, kind })),
      suppliers: suppliers.map((s) => ({ _id: s._id, name: s.name, gstin: s.gstin || '', interState: s.interState })),
      team, stock, modes: MODES,
    });
  }));

  // ---------- expenses & purchases ----------
  app.get('/api/expenses', needLogin, wrap(async (req, res) => {
    const owner = req.user.role === 'owner';
    const { from, to } = owner ? range(req) : { from: new Date(Date.now() - 7 * 86400000), to: new Date(Date.now() + 86400000) };
    const q = { date: { $gte: from, $lt: to } };
    if (!owner) q['by.id'] = req.user._id;
    if (req.query.category) q.category = String(req.query.category);
    if (req.query.supplier) q['supplier.id'] = oid(req.query.supplier, 'Supplier');
    if (req.query.unpaid) q.balancePaise = { $gt: 0 };
    const list = await Expense.find(q).sort({ date: -1, createdAt: -1 }).limit(500).lean();
    const live = list.filter((e) => !e.voided?.at);
    res.json({ list, totalPaise: live.reduce((n, e) => n + e.totalPaise, 0), unpaidPaise: live.reduce((n, e) => n + e.balancePaise, 0) });
  }));

  app.post('/api/expenses', needLogin, wrap(async (req, res) => {
    const b = req.body || {};
    const owner = req.user.role === 'owner';
    const cat = CATEGORY[b.category];
    if (!cat) throw new InputError('Choose what the expense is for');
    if (!owner && !STAFF_CATEGORIES.includes(cat.key)) throw new InputError('Only the owner can record this');
    const day = String(b.date || istYmd());
    const date = noonIST(day);
    if (date > new Date(Date.now() + 86400000)) throw new InputError('The bill date is in the future');

    let supplier;
    if (b.supplierId) {
      const s = await Supplier.findById(oid(b.supplierId, 'Supplier')).lean();
      if (!s) throw new InputError('Supplier not found');
      supplier = { id: s._id, name: s.name, gstin: s.gstin || '' };
    }
    const rate = Number(b.gstRate || 0);
    const g = splitGst(money(b.amount, 'the bill amount'), rate, { inclusive: b.inclusive !== false, interState: Boolean(supplier && b.interState) });
    const itc = Boolean(b.itc) && rate > 0 && Boolean(supplier?.gstin) && cat.kind !== 'advance';

    let staff;
    if (cat.key === 'salary' || cat.key === 'advance') {
      if (!owner) throw new InputError('Only the owner can record this');
      const u = await User.findById(oid(b.staffId, 'Staff member')).select('name').lean();
      if (!u) throw new InputError('Choose the staff member');
      staff = { id: u._id, name: u.name };
    }
    let recovered = 0;
    if (cat.key === 'salary' && b.advanceRecovered) {
      recovered = optMoney(b.advanceRecovered);
      const bal = await advanceBalance(staff.id);
      if (recovered > bal) throw new InputError(`${staff.name} has only ₹${paiseToAmount(bal)} of advance to recover`);
      if (recovered > g.totalPaise) throw new InputError('Recovery is more than the salary');
    }
    const due = g.totalPaise - recovered;
    const paid = b.paidNow === undefined || b.paidNow === null || String(b.paidNow).trim() === '' ? (supplier ? 0 : due) : optMoney(b.paidNow);
    if (paid > due) throw new InputError('Paid is more than the bill');
    if (!supplier && paid !== due) throw new InputError('Without a supplier, record it only when paid in full. Add the supplier for bills you pay later.');
    if (paid > 0 && !MODES.includes(b.mode)) throw new InputError('Choose how it was paid');

    let stock;
    if (b.stockId && Number(b.stockQty) > 0) {
      const item = await StockItem.findById(oid(b.stockId, 'Stock item')).lean();
      if (!item) throw new InputError('Stock item not found');
      stock = { id: item._id, name: item.name, unit: item.unit, qty: Math.round(Number(b.stockQty) * 1000) / 1000 };
    }
    const no = await nextExpenseNo();
    const e = await Expense.create({
      no, date, category: cat.key, description: text(b.description, 120, 'description'), supplier, billNo: text(b.billNo, 40, 'bill number'),
      interState: Boolean(supplier && b.interState), itc, ...g, advanceRecoveredPaise: recovered,
      payments: paid ? [{ amountPaise: paid, mode: b.mode, ref: text(b.ref, 40, 'reference'), at: day === istYmd() ? new Date() : date, by: me(req) }] : [],
      paidPaise: paid, balancePaise: due - paid, staff, stock, by: me(req),
    });
    if (stock) {
      await StockItem.updateOne({ _id: stock.id }, { $inc: { qty: stock.qty } });
      await StockMove.create({ item: { id: stock.id, name: stock.name, unit: stock.unit }, qty: stock.qty, kind: 'in', ref: no, at: date, by: me(req) });
    }
    res.json(e.toObject());
  }));

  app.post('/api/expenses/:id/pay', needLogin, needOwner, wrap(async (req, res) => {
    const amountPaise = money(req.body?.amount, 'the amount paid');
    if (!MODES.includes(req.body?.mode)) throw new InputError('Choose how it was paid');
    const e = await Expense.findOneAndUpdate(
      { _id: oid(req.params.id, 'Expense'), 'voided.at': { $exists: false }, balancePaise: { $gte: amountPaise } },
      { $push: { payments: { amountPaise, mode: req.body.mode, ref: text(req.body.ref, 40, 'reference'), by: me(req) } }, $inc: { paidPaise: amountPaise, balancePaise: -amountPaise } },
      { new: true }
    ).lean();
    if (!e) throw new InputError('That is more than what is due');
    res.json(e);
  }));

  app.post('/api/expenses/:id/void', needLogin, needOwner, wrap(async (req, res) => {
    const reason = text(req.body?.reason, 120, 'the reason', true);
    const e = await Expense.findOneAndUpdate({ _id: oid(req.params.id, 'Expense'), 'voided.at': { $exists: false } }, { $set: { voided: { at: new Date(), by: me(req), reason } } }, { new: true }).lean();
    if (!e) throw new InputError('Already voided');
    if (e.stock?.id && e.stock.qty) {
      await StockItem.updateOne({ _id: e.stock.id }, { $inc: { qty: -e.stock.qty } });
      await StockMove.create({ item: { id: e.stock.id, name: e.stock.name, unit: e.stock.unit }, qty: -e.stock.qty, kind: 'adjust', ref: e.no, note: `Voided: ${reason}`, by: me(req) });
    }
    res.json(e);
  }));

  // ---------- suppliers ----------
  app.get('/api/suppliers', needLogin, needOwner, wrap(async (req, res) => {
    const [list, owed] = await Promise.all([
      Supplier.find().sort({ active: -1, name: 1 }).lean(),
      Expense.aggregate([{ $match: { 'voided.at': { $exists: false }, 'supplier.id': { $exists: true } } }, { $group: { _id: '$supplier.id', owedPaise: { $sum: '$balancePaise' }, billedPaise: { $sum: '$totalPaise' }, bills: { $sum: 1 } } }]),
    ]);
    const m = new Map(owed.map((o) => [String(o._id), o]));
    res.json(list.map((s) => ({ ...s, owedPaise: m.get(String(s._id))?.owedPaise || 0, billedPaise: m.get(String(s._id))?.billedPaise || 0, bills: m.get(String(s._id))?.bills || 0 })));
  }));
  const supplierBody = (b) => ({
    name: text(b.name, 80, 'the supplier name', true), phone: text(b.phone, 20, 'phone'), gstin: gstin(b.gstin, 'Supplier GSTIN'), interState: Boolean(b.interState),
  });
  app.post('/api/suppliers', needLogin, needOwner, wrap(async (req, res) => {
    const body = supplierBody(req.body || {});
    if (await Supplier.exists({ name: new RegExp(`^${body.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') })) throw new InputError('A supplier with that name already exists');
    res.json(await Supplier.create(body));
  }));
  app.patch('/api/suppliers/:id', needLogin, needOwner, wrap(async (req, res) => {
    const b = req.body || {};
    const set = b.active !== undefined && Object.keys(b).length === 1 ? { active: Boolean(b.active) } : supplierBody(b);
    const s = await Supplier.findByIdAndUpdate(oid(req.params.id, 'Supplier'), { $set: set }, { new: true }).lean();
    if (!s) throw new InputError('Supplier not found');
    res.json(s);
  }));

  // ---------- staff salaries & advances ----------
  app.get('/api/staff-money', needLogin, needOwner, wrap(async (req, res) => {
    const rows = await Expense.aggregate([
      { $match: { 'staff.id': { $exists: true }, 'voided.at': { $exists: false } } },
      { $group: {
        _id: '$staff.id', name: { $last: '$staff.name' },
        advancePaise: { $sum: { $cond: [{ $eq: ['$category', 'advance'] }, '$totalPaise', 0] } },
        recoveredPaise: { $sum: '$advanceRecoveredPaise' },
        salaryPaise: { $sum: { $cond: [{ $eq: ['$category', 'salary'] }, '$totalPaise', 0] } },
        lastSalary: { $max: { $cond: [{ $eq: ['$category', 'salary'] }, '$date', null] } },
      } },
    ]);
    res.json(rows.map((r) => ({ ...r, balancePaise: r.advancePaise - r.recoveredPaise })));
  }));

  // ---------- cash & bank ----------
  async function bookData(from, to) {
    const b = await books();
    const start = booksStart(b);
    const [orders, expenses, entries] = await Promise.all([
      Order.find({ $or: [{ 'payments.at': { $gte: start, $lt: to } }, { 'refunds.at': { $gte: start, $lt: to } }] }).select('orderNo customerName status payments refunds').lean(),
      Expense.find({ 'payments.at': { $gte: start, $lt: to } }).select('no category supplier staff payments voided').lean(),
      CashEntry.find({ at: { $gte: start, $lt: to } }).lean(),
    ]);
    const inWindow = (p) => new Date(p.at) >= start;
    orders.forEach((o) => { o.payments = (o.payments || []).filter(inWindow); o.refunds = (o.refunds || []).filter(inWindow); });
    expenses.forEach((e) => { e.payments = e.payments.filter(inWindow); });
    return cashBook({ openingCashPaise: b.openingCashPaise || 0, openingBankPaise: b.openingBankPaise || 0, from, to, orders, expenses, entries });
  }
  app.get('/api/cashbook', needLogin, needOwner, wrap(async (req, res) => {
    needBranch(); // each branch has its own drawer
    const { from, to } = range(req, 93);
    const book = await bookData(from, to);
    const day = istYmd(new Date(to.getTime() - 1));
    const close = await CashClose.findOne({ day }).lean();
    const b = await books();
    res.json({ ...book, day, close, setup: Boolean(b.startDate), bankName: b.bankName || 'Bank' });
  }));
  app.post('/api/cash-entries', needLogin, needOwner, wrap(async (req, res) => {
    const b = req.body || {};
    if (!ENTRY_TYPES.includes(b.type) || b.type === 'adjust') throw new InputError('Choose what kind of entry this is');
    const day = String(b.date || istYmd());
    const at = day === istYmd() ? new Date() : noonIST(day);
    const entry = await CashEntry.create({
      no: await nextCashNo(), type: b.type, account: ['deposit', 'withdraw'].includes(b.type) ? 'cash' : (b.account === 'bank' ? 'bank' : 'cash'),
      amountPaise: money(b.amount, 'the amount'), note: text(b.note, 120, 'note'), at, by: me(req),
    });
    res.json(entry);
  }));
  app.post('/api/cash-entries/:id/void', needLogin, needOwner, wrap(async (req, res) => {
    const reason = text(req.body?.reason, 120, 'the reason', true);
    const c = await CashEntry.findOneAndUpdate({ _id: oid(req.params.id, 'Entry'), 'voided.at': { $exists: false } }, { $set: { voided: { at: new Date(), by: me(req), reason } } }, { new: true }).lean();
    if (!c) throw new InputError('Already voided');
    if (c.type === 'adjust') await CashClose.deleteOne({ day: istYmd(c.at) });
    res.json(c);
  }));
  // End of day: count the drawer; any difference is booked so the books match the cash in hand.
  app.post('/api/cash-close', needLogin, needOwner, wrap(async (req, res) => {
    needBranch();
    const day = String(req.body?.day || istYmd());
    const { start, end } = istDateRange(day);
    if (start > new Date()) throw new InputError('That day has not started yet');
    if (await CashClose.exists({ day })) throw new InputError('This day is already closed');
    const counted = rupeesOrZero(req.body?.counted ?? '');
    const expected = (await bookData(start, end)).closing.cash;
    const diff = counted - expected;
    const note = text(req.body?.note, 120, 'note');
    if (diff !== 0) {
      await CashEntry.create({ no: await nextCashNo(), type: 'adjust', account: 'cash', amountPaise: diff, note: note || `Cash count ${day}`, at: new Date(Math.min(end.getTime() - 60000, Date.now())), by: me(req) });
    }
    const close = await CashClose.create({ day, expectedPaise: expected, countedPaise: counted, differencePaise: diff, note, by: me(req) });
    res.json(close);
  }));

  // ---------- stock of consumables ----------
  app.get('/api/stock', needLogin, wrap(async (req, res) => {
    const [items, moves] = await Promise.all([
      StockItem.find({ active: true }).sort({ name: 1 }).lean(),
      StockMove.find().sort({ at: -1 }).limit(60).lean(),
    ]);
    res.json({ items, moves });
  }));
  app.post('/api/stock', needLogin, needOwner, wrap(async (req, res) => {
    const b = req.body || {};
    const item = await StockItem.create({ name: text(b.name, 60, 'the item name', true), unit: text(b.unit || 'kg', 12, 'unit'), reorderAt: Math.max(0, Number(b.reorderAt) || 0) });
    res.json(item);
  }));
  app.post('/api/stock/:id/move', needLogin, wrap(async (req, res) => {
    const b = req.body || {};
    const kind = ['use', 'adjust'].includes(b.kind) ? b.kind : 'use';
    if (kind === 'adjust' && req.user.role !== 'owner') throw new InputError('Only the owner can correct stock');
    let qty = Math.round(Number(b.qty) * 1000) / 1000;
    if (!Number.isFinite(qty) || qty === 0) throw new InputError('Enter the quantity');
    if (kind === 'use') qty = -Math.abs(qty);
    const item = await StockItem.findByIdAndUpdate(oid(req.params.id, 'Stock item'), { $inc: { qty } }, { new: true }).lean();
    if (!item) throw new InputError('Stock item not found');
    await StockMove.create({ item: { id: item._id, name: item.name, unit: item.unit }, qty, kind, note: text(b.note, 120, 'note'), by: me(req) });
    res.json(item);
  }));

  // ---------- reports ----------
  async function periodData(from, to, { withPayments = false } = {}) {
    const [orders, expenses, entries] = await Promise.all([
      Order.find({ createdAt: { $gte: from, $lt: to } }).select(`seq orderNo customerName customerPhone customerGstin status createdAt items totalPaise taxablePaise discountPaise gstRate gstPaise cgstPaise sgstPaise${withPayments ? ' payments refunds' : ''}`).lean(),
      Expense.find({ date: { $gte: from, $lt: to } }).lean(),
      CashEntry.find({ at: { $gte: from, $lt: to } }).lean(),
    ]);
    return { orders, expenses, entries };
  }
  app.get('/api/books/pnl', needLogin, needOwner, wrap(async (req, res) => {
    const { from, to } = range(req);
    res.json(profitAndLoss(await periodData(from, to)));
  }));
  const monthRange = (m) => {
    if (!/^\d{4}-\d{2}$/.test(String(m))) throw new InputError('Pick a month');
    const [y, mo] = m.split('-').map(Number);
    const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    return { from: istDateRange(`${m}-01`).start, to: istDateRange(`${m}-${String(last).padStart(2, '0')}`).end };
  };
  app.get('/api/books/gst', needLogin, needOwner, wrap(async (req, res) => {
    const { from, to } = monthRange(String(req.query.month || istYmd().slice(0, 7)));
    const s = await shop();
    const d = await periodData(from, to);
    res.json({ ...gstSummary({ ...d, sac: s.books?.sac || '9997' }), shopGstin: s.gstin || '', gstRate: s.gstRate || 0 });
  }));
  app.get('/api/books/gst.csv', needLogin, needOwner, wrap(async (req, res) => {
    const month = String(req.query.month || istYmd().slice(0, 7));
    const { from, to } = monthRange(month);
    const s = await shop();
    const g = gstSummary({ ...(await periodData(from, to)), sac: s.books?.sac || '9997' });
    const A = paiseToAmount;
    const d = (x) => istYmd(new Date(x));
    const st = `33-${s.books?.state || 'Tamil Nadu'}`;
    const rows = [
      [`GST summary ${month}`, s.shopName, s.gstin || 'GSTIN not set'], [],
      ['GSTR-1 B2B invoices'], ['GSTIN of recipient', 'Receiver name', 'Invoice number', 'Invoice date', 'Invoice value', 'Place of supply', 'Rate', 'Taxable value', 'CGST', 'SGST'],
      ...g.b2b.map((x) => [x.gstin, x.name, x.invoiceNo, d(x.date), A(x.valuePaise), st, x.rate, A(x.taxablePaise), A(x.cgstPaise), A(x.sgstPaise)]), [],
      ['GSTR-1 B2C (small)'], ['Type', 'Place of supply', 'Rate', 'Taxable value', 'CGST', 'SGST', 'Invoices'],
      ...g.b2cs.map((x) => ['OE', st, x.rate, A(x.taxablePaise), A(x.cgstPaise), A(x.sgstPaise), x.count]), [],
      ['GSTR-1 HSN/SAC summary'], ['SAC', 'Description', 'UQC', 'Total value', 'Rate', 'Taxable value', 'CGST', 'SGST'],
      ...g.hsn.map((x) => [x.sac, 'Laundry and dry cleaning services', x.uqc, A(x.valuePaise), x.rate, A(x.taxablePaise), A(x.cgstPaise), A(x.sgstPaise)]), [],
      ['GSTR-1 documents issued'], ['Nature', 'From', 'To', 'Total', 'Cancelled'],
      ...g.docs.map((x) => ['Invoices for outward supply', x.from, x.to, x.total, x.cancelled]), [],
      ['Input tax credit (purchase bills with supplier GSTIN; check against GSTR-2B)'], ['Supplier GSTIN', 'Supplier', 'Bill number', 'Bill date', 'For', 'Bill value', 'Rate', 'Taxable value', 'CGST', 'SGST', 'IGST'],
      ...g.itc.map((x) => [x.gstin, x.name, x.billNo, d(x.date), x.category, A(x.valuePaise), x.rate, A(x.taxablePaise), A(x.cgstPaise), A(x.sgstPaise), A(x.igstPaise)]), [],
      ['GSTR-3B (estimate)'], ['Head', 'Taxable value', 'IGST', 'CGST', 'SGST'],
      ['3.1(a) Outward taxable supplies', A(g.out.taxablePaise), A(g.out.igstPaise), A(g.out.cgstPaise), A(g.out.sgstPaise)],
      ['4(A)(5) All other ITC', '', A(g.in.igstPaise), A(g.in.cgstPaise), A(g.in.sgstPaise)],
      ['Tax payable in cash (estimate)', '', A(g.pay.igstPaise), A(g.pay.cgstPaise), A(g.pay.sgstPaise)],
      ['Bills without GST (not in GSTR-1)', A(g.nonGstPaise), '', '', `${g.nonGstCount} bills`],
    ];
    res.set('Content-Disposition', `attachment; filename="washbae-gst-${month}.csv"`).type('text/csv').send('\ufeff' + rows.map(csvRow).join('\r\n'));
  }));

  // ---------- Tally ----------
  app.get('/api/books/tally.xml', needLogin, needOwner, wrap(async (req, res) => {
    const { from, to } = range(req);
    const s = await shop();
    const b = s.books || {};
    const L = ledgerNames(b.ledgers || {});
    const d = await periodData(from, to, { withPayments: true });
    const entries = d.entries;
    // Payments made in this period on older supplier bills are exported as well; the bill itself was in an earlier export.
    const expenses = await Expense.find({ $or: [{ date: { $gte: from, $lt: to } }, { 'payments.at': { $gte: from, $lt: to } }] }).lean();
    const inRange = (x) => new Date(x.at) >= from && new Date(x.at) < to;
    // Receipts: only those in the period. Bills: only those created in the period.
    const receiptOrders = await Order.find({ $or: [{ 'payments.at': { $gte: from, $lt: to } }, { 'refunds.at': { $gte: from, $lt: to } }], createdAt: { $lt: from } }).select('orderNo customerName customerPhone customerGstin status payments refunds totalPaise').lean();
    const salesV = tallyVouchers({ orders: d.orders.map((o) => ({ ...o, payments: (o.payments || []).filter(inRange), refunds: (o.refunds || []).filter(inRange) })), L, customerMode: b.customerMode });
    const oldReceiptsV = tallyVouchers({ orders: receiptOrders.map((o) => ({ ...o, payments: (o.payments || []).filter(inRange), refunds: (o.refunds || []).filter(inRange) })), L, customerMode: b.customerMode }).filter((x) => x.type === 'Receipt' || x.id.startsWith('rf-'));
    const billsNow = expenses.filter((e) => e.date >= from && e.date < to).map((e) => ({ ...e, payments: e.supplier?.name ? e.payments.filter(inRange) : e.payments }));
    const olderBills = expenses.filter((e) => e.date < from && e.supplier?.name).map((e) => ({ ...e, payments: e.payments.filter(inRange) }));
    const expV = tallyVouchers({ expenses: billsNow, entries, L });
    const oldPayV = tallyVouchers({ expenses: olderBills, L }).filter((x) => x.type === 'Payment');
    const vouchers = [...salesV, ...oldReceiptsV, ...expV, ...oldPayV].sort((a, x) => new Date(a.date) - new Date(x.date));
    const fromY = istYmd(from);
    const toY = istYmd(new Date(to.getTime() - 1));
    if (req.query.what === 'masters') {
      const ledgers = tallyLedgers({ vouchers, L, orders: [...d.orders, ...receiptOrders], expenses, state: b.state || 'Tamil Nadu' });
      res.set('Content-Disposition', `attachment; filename="washbae-tally-ledgers-${fromY}-to-${toY}.xml"`).type('application/xml').send(tallyMastersXml(ledgers, b.tallyCompany));
      return;
    }
    if (req.query.preview) {
      const count = vouchers.reduce((m, x) => ({ ...m, [x.type]: (m[x.type] || 0) + 1 }), {});
      const earlier = await TallyExport.find({ from: { $lte: toY }, to: { $gte: fromY } }).sort({ at: -1 }).lean();
      res.json({ total: vouchers.length, count, overlaps: earlier });
      return;
    }
    await TallyExport.create({ from: fromY, to: toY, vouchers: vouchers.length, by: me(req) });
    res.set('Content-Disposition', `attachment; filename="washbae-tally-vouchers-${fromY}-to-${toY}.xml"`).type('application/xml').send(tallyVouchersXml(vouchers, b.tallyCompany));
  }));
  app.get('/api/books/tally-log', needLogin, needOwner, wrap(async (req, res) => {
    res.json(await TallyExport.find().sort({ at: -1 }).limit(24).lean());
  }));

  // ---------- books setup ----------
  app.get('/api/books/settings', needLogin, needOwner, wrap(async (req, res) => {
    const b = await books();
    const L = ledgerNames(b.ledgers || {});
    res.json({
      startDate: b.startDate || '', openingCashPaise: b.openingCashPaise || 0, openingBankPaise: b.openingBankPaise || 0, bankName: b.bankName || '',
      sac: b.sac || '9997', state: b.state || 'Tamil Nadu', tallyCompany: b.tallyCompany || '', customerMode: b.customerMode || 'single',
      ledgers: [...CORE_LEDGERS.map((c) => ({ key: c.key, label: c.name, group: c.group, value: L[c.key] })), ...CATEGORIES.map((c) => ({ key: `cat_${c.key}`, label: c.label, group: c.group, value: L[`cat_${c.key}`] }))],
    });
  }));
  app.patch('/api/books/settings', needLogin, needOwner, wrap(async (req, res) => {
    const b = req.body || {};
    const set = {};
    if (b.startDate !== undefined) { if (b.startDate) istDateRange(b.startDate); set['books.startDate'] = String(b.startDate || ''); }
    if (b.openingCash !== undefined) set['books.openingCashPaise'] = optMoney(b.openingCash);
    if (b.openingBank !== undefined) set['books.openingBankPaise'] = optMoney(b.openingBank);
    if (b.bankName !== undefined) set['books.bankName'] = text(b.bankName, 60, 'bank name');
    if (b.sac !== undefined) { const sac = String(b.sac).trim(); if (!/^\d{4,8}$/.test(sac)) throw new InputError('SAC code is 4 to 8 digits'); set['books.sac'] = sac; }
    if (b.state !== undefined) set['books.state'] = text(b.state, 40, 'state', true);
    if (b.tallyCompany !== undefined) set['books.tallyCompany'] = text(b.tallyCompany, 80, 'Tally company name');
    if (b.customerMode !== undefined) set['books.customerMode'] = b.customerMode === 'each' ? 'each' : 'single';
    if (b.ledgers && typeof b.ledgers === 'object') {
      const allowed = new Set([...CORE_LEDGERS.map((c) => c.key), ...CATEGORIES.map((c) => `cat_${c.key}`)]);
      const clean = {};
      for (const [k, v] of Object.entries(b.ledgers)) if (allowed.has(k)) clean[k] = text(v, 60, 'ledger name', true);
      set['books.ledgers'] = clean;
    }
    // Where a branch's cash book starts is its own; ledgers, SAC and the Tally company are the same everywhere.
    const own = {}, shared = {};
    for (const [k, v] of Object.entries(set)) (k.replace('books.', '') in BRANCH_BOOKS ? own : shared)[k] = v;
    if (Object.keys(own).length) await Settings.updateOne({ _id: settingsId(needBranch()) }, { $set: own }, { upsert: true, setDefaultsOnInsert: false });
    if (Object.keys(shared).length) await Settings.updateOne({ _id: 'shop' }, { $set: shared });
    resetShop();
    res.json({ ok: true });
  }));
}
