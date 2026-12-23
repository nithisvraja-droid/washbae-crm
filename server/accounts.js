// Accounting for Washbae: expenses, cash & bank book, profit & loss, GST return summaries and Tally export.
// Pure functions only (no database), so every number here is covered by tests. Money is whole paise.
import { InputError } from './bill.js';

// key, label shown in the app, default Tally ledger, Tally group, and how it counts.
// 'direct'/'indirect' are expenses on the P&L; 'asset' and 'advance' are not expenses.
export const CATEGORIES = [
  ['detergent', 'Detergent & chemicals', 'Detergent & Chemicals', 'Direct Expenses', 'direct'],
  ['packaging', 'Packaging (covers, hangers, tags)', 'Packaging Materials', 'Direct Expenses', 'direct'],
  ['salary', 'Salary & wages', 'Salary & Wages', 'Indirect Expenses', 'indirect'],
  ['rent', 'Rent', 'Rent', 'Indirect Expenses', 'indirect'],
  ['electricity', 'Electricity', 'Electricity Charges', 'Indirect Expenses', 'indirect'],
  ['water', 'Water', 'Water Charges', 'Indirect Expenses', 'indirect'],
  ['fuel', 'Fuel & delivery', 'Fuel & Conveyance', 'Indirect Expenses', 'indirect'],
  ['repairs', 'Repairs & maintenance', 'Repairs & Maintenance', 'Indirect Expenses', 'indirect'],
  ['phone', 'Phone & internet', 'Telephone & Internet', 'Indirect Expenses', 'indirect'],
  ['marketing', 'Marketing', 'Advertisement', 'Indirect Expenses', 'indirect'],
  ['professional', 'CA & professional fees', 'Professional Fees', 'Indirect Expenses', 'indirect'],
  ['bankcharges', 'Bank charges', 'Bank Charges', 'Indirect Expenses', 'indirect'],
  ['other', 'Other expenses', 'Miscellaneous Expenses', 'Indirect Expenses', 'indirect'],
  ['asset', 'Machine / equipment (asset)', 'Plant & Machinery', 'Fixed Assets', 'asset'],
  ['advance', 'Staff advance', 'Staff Advances', 'Loans & Advances (Asset)', 'advance'],
].map(([key, label, ledger, group, kind]) => ({ key, label, ledger, group, kind }));
export const CATEGORY = Object.fromEntries(CATEGORIES.map((c) => [c.key, c]));

// Ledgers that are not expense categories. Names can be changed in Books > Setup to match the CA's Tally company.
export const CORE_LEDGERS = [
  ['sales', 'Laundry Services', 'Sales Accounts'],
  ['customers', 'Laundry Customers', 'Sundry Debtors'],
  ['cash', 'Cash', 'Cash-in-Hand'],
  ['bank', 'Bank Account', 'Bank Accounts'],
  ['outCgst', 'Output CGST', 'Duties & Taxes'],
  ['outSgst', 'Output SGST', 'Duties & Taxes'],
  ['inCgst', 'Input CGST', 'Duties & Taxes'],
  ['inSgst', 'Input SGST', 'Duties & Taxes'],
  ['inIgst', 'Input IGST', 'Duties & Taxes'],
  ['capital', 'Capital Account', 'Capital Account'],
  ['drawings', 'Drawings', 'Capital Account'],
  ['otherIncome', 'Other Income', 'Indirect Incomes'],
  ['cashDiff', 'Cash Short & Excess', 'Indirect Expenses'],
].map(([key, name, group]) => ({ key, name, group }));
const DUTY_HEAD = { outCgst: 'Central Tax', outSgst: 'State Tax', inCgst: 'Central Tax', inSgst: 'State Tax', inIgst: 'Integrated Tax' };

/** Ledger names to use: defaults, overridden by the owner's names from settings. */
export function ledgerNames(custom = {}) {
  const L = {};
  for (const c of CORE_LEDGERS) L[c.key] = String(custom[c.key] || c.name).trim();
  for (const c of CATEGORIES) L[`cat_${c.key}`] = String(custom[`cat_${c.key}`] || c.ledger).trim();
  return L;
}

export const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export function gstin(v, label = 'GSTIN') {
  const s = String(v ?? '').trim().toUpperCase().replace(/\s/g, '');
  if (!s) return '';
  if (!GSTIN_RE.test(s)) throw new InputError(`${label} should be 15 characters, like 33ABCDE1234F1Z5`);
  return s;
}

/** Split an expense bill into taxable value and GST. Inclusive = the amount already includes GST. */
export function splitGst(amountPaise, rate = 0, { inclusive = true, interState = false } = {}) {
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) throw new InputError('Enter an amount more than zero');
  if (![0, 5, 12, 18, 28, 40].includes(rate)) throw new InputError('GST rate must be 0, 5, 12, 18, 28 or 40');
  let taxablePaise = amountPaise;
  let gstPaise = 0;
  if (rate) {
    if (inclusive) { taxablePaise = Math.round((amountPaise * 100) / (100 + rate)); gstPaise = amountPaise - taxablePaise; }
    else gstPaise = Math.round((amountPaise * rate) / 100);
  }
  const cgstPaise = interState ? 0 : Math.floor(gstPaise / 2);
  const sgstPaise = interState ? 0 : gstPaise - cgstPaise;
  const igstPaise = interState ? gstPaise : 0;
  return { taxablePaise, gstRate: rate, cgstPaise, sgstPaise, igstPaise, gstPaise, totalPaise: taxablePaise + gstPaise };
}

export const accountOf = (mode) => (mode === 'cash' ? 'cash' : 'bank'); // UPI, card, online and bank transfers land in the bank
const live = (x) => !x.voided?.at;
const sum = (arr, f) => arr.reduce((n, x) => n + (f(x) || 0), 0);
/** What an expense costs the business: GST is a cost only when it can't be claimed back. */
export const expenseCost = (e) => (e.itc ? e.taxablePaise : e.totalPaise);

// ---------- cash & bank book ----------
const CASH_TYPES = {
  deposit: 'Cash deposited in bank', withdraw: 'Cash withdrawn from bank', capital: 'Owner added money',
  drawings: 'Owner took money', income: 'Other income', adjust: 'Cash count difference',
};
export const ENTRY_TYPES = Object.keys(CASH_TYPES);

/** Every movement of money, newest last. amountPaise is + for money in, - for money out. */
export function movements({ orders = [], expenses = [], entries = [] }) {
  const out = [];
  for (const o of orders) {
    // A cancelled bill only has money on it if it was paid and then refunded: both really happened, so both count.
    for (const p of o.payments || []) {
      out.push({ at: new Date(p.at), account: accountOf(p.mode), amountPaise: p.amountPaise, kind: 'receipt', ref: p.receiptNo || o.orderNo, text: `${o.orderNo} · ${o.customerName}` });
    }
    for (const r of o.refunds || []) {
      out.push({ at: new Date(r.at), account: accountOf(r.mode), amountPaise: -r.amountPaise, kind: 'refund', ref: r.refundNo, text: `Refund · ${o.orderNo} · ${o.customerName}` });
    }
  }
  for (const e of expenses.filter(live)) {
    for (const p of e.payments || []) {
      out.push({ at: new Date(p.at), account: accountOf(p.mode), amountPaise: -p.amountPaise, kind: 'expense', ref: e.no, text: `${CATEGORY[e.category]?.label || e.category}${e.supplier?.name ? ' · ' + e.supplier.name : ''}${e.staff?.name ? ' · ' + e.staff.name : ''}` });
    }
  }
  for (const c of entries.filter(live)) {
    const t = CASH_TYPES[c.type] || c.type;
    const note = c.note ? ` · ${c.note}` : '';
    if (c.type === 'deposit') {
      out.push({ at: new Date(c.at), account: 'cash', amountPaise: -c.amountPaise, kind: c.type, ref: c.no, text: t + note });
      out.push({ at: new Date(c.at), account: 'bank', amountPaise: c.amountPaise, kind: c.type, ref: c.no, text: t + note });
    } else if (c.type === 'withdraw') {
      out.push({ at: new Date(c.at), account: 'bank', amountPaise: -c.amountPaise, kind: c.type, ref: c.no, text: t + note });
      out.push({ at: new Date(c.at), account: 'cash', amountPaise: c.amountPaise, kind: c.type, ref: c.no, text: t + note });
    } else {
      const sign = c.type === 'drawings' ? -1 : 1; // adjust is already signed
      out.push({ at: new Date(c.at), account: c.account === 'bank' ? 'bank' : 'cash', amountPaise: sign * c.amountPaise, kind: c.type, ref: c.no, text: t + note });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/** Cash book for [from, to): opening balance, each line with running balance, closing balance. */
export function cashBook({ openingCashPaise = 0, openingBankPaise = 0, from, to, ...data }) {
  const all = movements(data);
  const bal = { cash: openingCashPaise, bank: openingBankPaise };
  for (const m of all) if (m.at < from) bal[m.account] += m.amountPaise;
  const opening = { ...bal };
  const lines = [];
  const totals = { cash: { in: 0, out: 0 }, bank: { in: 0, out: 0 } };
  for (const m of all) {
    if (m.at < from || m.at >= to) continue;
    bal[m.account] += m.amountPaise;
    totals[m.account][m.amountPaise >= 0 ? 'in' : 'out'] += Math.abs(m.amountPaise);
    lines.push({ ...m, balancePaise: bal[m.account] });
  }
  return { opening, closing: { ...bal }, totals, lines };
}

// ---------- profit & loss ----------
export function profitAndLoss({ orders = [], expenses = [], entries = [] }) {
  const sold = orders.filter((o) => o.status !== 'cancelled');
  const salesPaise = sum(sold, (o) => o.taxablePaise ?? o.totalPaise);
  const discountPaise = sum(sold, (o) => o.discountPaise);
  const otherIncomePaise = sum(entries.filter((c) => live(c) && c.type === 'income'), (c) => c.amountPaise);
  const cashDiffPaise = sum(entries.filter((c) => live(c) && c.type === 'adjust'), (c) => c.amountPaise); // + excess, - shortage
  const byCat = new Map();
  let assetsPaise = 0;
  let advancesPaise = 0;
  for (const e of expenses.filter(live)) {
    const c = CATEGORY[e.category] || CATEGORY.other;
    if (c.kind === 'asset') { assetsPaise += expenseCost(e); continue; }
    if (c.kind === 'advance') { advancesPaise += e.totalPaise; continue; }
    byCat.set(c.key, (byCat.get(c.key) || 0) + expenseCost(e));
  }
  const lines = CATEGORIES.filter((c) => byCat.has(c.key)).map((c) => ({ key: c.key, label: c.label, kind: c.kind, paise: byCat.get(c.key) }));
  const directPaise = sum(lines.filter((l) => l.kind === 'direct'), (l) => l.paise);
  const indirectPaise = sum(lines.filter((l) => l.kind === 'indirect'), (l) => l.paise);
  const grossProfitPaise = salesPaise - directPaise;
  const netProfitPaise = grossProfitPaise + otherIncomePaise + cashDiffPaise - indirectPaise;
  const drawingsPaise = sum(entries.filter((c) => live(c) && c.type === 'drawings'), (c) => c.amountPaise);
  return { bills: sold.length, salesPaise, discountPaise, otherIncomePaise, cashDiffPaise, lines, directPaise, indirectPaise, grossProfitPaise, netProfitPaise, assetsPaise, advancesPaise, drawingsPaise };
}

// ---------- GST (returns are filed by the CA; these are the figures to file) ----------
export function gstSummary({ orders = [], expenses = [], sac = '9997' }) {
  const all = [...orders].sort((a, b) => (a.seq || 0) - (b.seq || 0) || new Date(a.createdAt) - new Date(b.createdAt));
  const sold = all.filter((o) => o.status !== 'cancelled' && (o.gstPaise || 0) > 0);
  const b2b = sold.filter((o) => o.customerGstin).map((o) => ({
    gstin: o.customerGstin, name: o.customerName, invoiceNo: o.orderNo, date: o.createdAt, valuePaise: o.totalPaise,
    rate: o.gstRate, taxablePaise: o.taxablePaise, cgstPaise: o.cgstPaise, sgstPaise: o.sgstPaise,
  }));
  const b2csMap = new Map();
  for (const o of sold.filter((x) => !x.customerGstin)) {
    const r = b2csMap.get(o.gstRate) || { rate: o.gstRate, count: 0, taxablePaise: 0, cgstPaise: 0, sgstPaise: 0 };
    r.count += 1; r.taxablePaise += o.taxablePaise; r.cgstPaise += o.cgstPaise; r.sgstPaise += o.sgstPaise;
    b2csMap.set(o.gstRate, r);
  }
  const b2cs = [...b2csMap.values()].sort((a, b) => a.rate - b.rate);
  const hsnMap = new Map();
  for (const o of sold) {
    const r = hsnMap.get(o.gstRate) || { sac, rate: o.gstRate, uqc: 'NA', count: 0, valuePaise: 0, taxablePaise: 0, cgstPaise: 0, sgstPaise: 0 };
    r.count += 1; r.valuePaise += o.totalPaise; r.taxablePaise += o.taxablePaise; r.cgstPaise += o.cgstPaise; r.sgstPaise += o.sgstPaise;
    hsnMap.set(o.gstRate, r);
  }
  const hsn = [...hsnMap.values()];
  // GSTR-1 wants each run of bill numbers listed separately; each branch has its own.
  const series = new Map();
  for (const o of all) { const k = String(o.orderNo).replace(/-?\d+$/, ''); series.set(k, [...(series.get(k) || []), o]); }
  const docs = [...series.values()].map((l) => ({ from: l[0].orderNo, to: l[l.length - 1].orderNo, total: l.length, cancelled: l.filter((o) => o.status === 'cancelled').length }));
  const nonGst = orders.filter((o) => o.status !== 'cancelled' && !(o.gstPaise > 0));

  const itc = expenses.filter((e) => live(e) && e.itc && e.supplier?.gstin && e.gstRate > 0).map((e) => ({
    gstin: e.supplier.gstin, name: e.supplier.name, billNo: e.billNo || e.no, date: e.date, category: CATEGORY[e.category]?.label || e.category,
    valuePaise: e.totalPaise, rate: e.gstRate, taxablePaise: e.taxablePaise, cgstPaise: e.cgstPaise || 0, sgstPaise: e.sgstPaise || 0, igstPaise: e.igstPaise || 0,
  }));
  const out = { taxablePaise: sum(sold, (o) => o.taxablePaise), cgstPaise: sum(sold, (o) => o.cgstPaise), sgstPaise: sum(sold, (o) => o.sgstPaise), igstPaise: 0 };
  const inp = { taxablePaise: sum(itc, (x) => x.taxablePaise), cgstPaise: sum(itc, (x) => x.cgstPaise), sgstPaise: sum(itc, (x) => x.sgstPaise), igstPaise: sum(itc, (x) => x.igstPaise) };
  // Set-off: IGST credit is used against IGST first, then CGST, then SGST; CGST and SGST credit against their own head.
  let igstLeft = inp.igstPaise;
  const pay = { igstPaise: Math.max(0, out.igstPaise - igstLeft) };
  igstLeft = Math.max(0, igstLeft - out.igstPaise);
  let cg = out.cgstPaise - Math.min(out.cgstPaise, igstLeft); igstLeft -= out.cgstPaise - cg;
  let sg = out.sgstPaise - Math.min(out.sgstPaise, igstLeft); igstLeft -= out.sgstPaise - sg;
  pay.cgstPaise = Math.max(0, cg - inp.cgstPaise);
  pay.sgstPaise = Math.max(0, sg - inp.sgstPaise);
  const carry = { cgstPaise: Math.max(0, inp.cgstPaise - cg), sgstPaise: Math.max(0, inp.sgstPaise - sg), igstPaise: igstLeft };
  return { b2b, b2cs, hsn, docs, nonGstCount: nonGst.length, nonGstPaise: sum(nonGst, (o) => o.totalPaise), itc, out, in: inp, pay, carry };
}

// ---------- Tally (TallyPrime / Tally.ERP 9 XML import) ----------
const xml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
export const tallyDate = (d) => new Date(new Date(d).getTime() + 330 * 60000).toISOString().slice(0, 10).replace(/-/g, '');
const amt = (p) => (p / 100).toFixed(2);

export function partyLedger(o, L, mode = 'single') {
  if (o.customerGstin) return `${o.customerName} [${o.customerGstin}]`;
  return mode === 'each' ? `${o.customerName} (${String(o.customerPhone || '').slice(-4)})` : L.customers;
}
export const supplierLedger = (s) => (s?.gstin ? `${s.name} [${s.gstin}]` : s?.name);

/**
 * Accounting vouchers for Tally. Each line: { ledger, paise } where + is debit and - is credit; every voucher balances.
 * Sales = bills, Receipt = money from customers, Purchase = bills from suppliers, Payment = money paid out, Contra = cash <-> bank.
 */
export function tallyVouchers({ orders = [], expenses = [], entries = [], L, customerMode = 'single' }) {
  const v = [];
  for (const o of orders) {
    const party = partyLedger(o, L, customerMode);
    const money = () => {
      for (const p of o.payments || []) {
        v.push({ id: `r-${o._id}-${p.receiptNo}`, type: 'Receipt', date: p.at, number: p.receiptNo, party, narration: `${p.receiptNo} for ${o.orderNo} · ${p.mode.toUpperCase()}`, lines: [{ ledger: L[accountOf(p.mode)], paise: p.amountPaise }, { ledger: party, paise: -p.amountPaise, bill: { name: o.orderNo, type: 'Agst Ref' } }] });
      }
      for (const r of o.refunds || []) {
        v.push({ id: `rf-${o._id}-${r.refundNo}`, type: 'Payment', date: r.at, number: r.refundNo, party, narration: `Refund ${r.refundNo} for ${o.orderNo} · ${r.mode.toUpperCase()} · ${r.reason || ''}`, lines: [{ ledger: party, paise: r.amountPaise, bill: { name: o.orderNo, type: 'Agst Ref' } }, { ledger: L[accountOf(r.mode)], paise: -r.amountPaise }] });
      }
    };
    if (o.status === 'cancelled') { money(); continue; } // no sale, but money in and back out still happened
    const lines = [{ ledger: party, paise: o.totalPaise, bill: { name: o.orderNo, type: 'New Ref' } }, { ledger: L.sales, paise: -(o.taxablePaise ?? o.totalPaise) }];
    if (o.cgstPaise) lines.push({ ledger: L.outCgst, paise: -o.cgstPaise });
    if (o.sgstPaise) lines.push({ ledger: L.outSgst, paise: -o.sgstPaise });
    const items = (o.items || []).map((i) => `${i.qty} x ${i.name}`).join(', ');
    v.push({ id: `o-${o._id}`, type: 'Sales', date: o.createdAt, number: o.orderNo, party, narration: `${o.orderNo} · ${o.customerName} ${o.customerPhone || ''} · ${items}${o.discountPaise ? ` · discount ${amt(o.discountPaise)}` : ''}`, lines });
    money();
  }
  for (const e of expenses.filter(live)) {
    const c = CATEGORY[e.category] || CATEGORY.other;
    const head = L[`cat_${c.key}`];
    const debit = [];
    if (e.itc) {
      debit.push({ ledger: head, paise: e.taxablePaise });
      if (e.cgstPaise) debit.push({ ledger: L.inCgst, paise: e.cgstPaise });
      if (e.sgstPaise) debit.push({ ledger: L.inSgst, paise: e.sgstPaise });
      if (e.igstPaise) debit.push({ ledger: L.inIgst, paise: e.igstPaise });
    } else debit.push({ ledger: head, paise: e.totalPaise });
    const what = `${e.no} · ${c.label}${e.description ? ' · ' + e.description : ''}${e.staff?.name ? ' · ' + e.staff.name : ''}`;
    const recovered = e.advanceRecoveredPaise || 0;
    if (e.supplier?.name) {
      // Bill from a supplier: book it against the supplier, then each payment clears the supplier.
      const sup = supplierLedger(e.supplier);
      v.push({ id: `e-${e._id}`, type: 'Purchase', date: e.date, number: e.no, party: sup, reference: e.billNo, narration: what, lines: [...debit, { ledger: sup, paise: -e.totalPaise, bill: { name: e.billNo || e.no, type: 'New Ref' } }] });
      for (const [i, p] of (e.payments || []).entries()) {
        v.push({ id: `ep-${e._id}-${i}`, type: 'Payment', date: p.at, number: `${e.no}-${i + 1}`, party: sup, narration: `Paid ${e.supplier.name} for ${e.billNo || e.no} · ${p.mode.toUpperCase()}`, lines: [{ ledger: sup, paise: p.amountPaise, bill: { name: e.billNo || e.no, type: 'Agst Ref' } }, { ledger: L[accountOf(p.mode)], paise: -p.amountPaise }] });
      }
    } else {
      // Paid on the spot (petty cash, salary): one Payment voucher per payment, split across the debit lines.
      const pays = e.payments || [];
      if (!pays.length && !recovered) continue;
      const paidTotal = sum(pays, (p) => p.amountPaise) + recovered;
      if (paidTotal !== e.totalPaise) {
        // The app only allows this for bills with a supplier, so this is a safety net.
        throw new InputError(`${e.no} is not fully paid. Add a supplier for bills paid later.`);
      }
      const credits = pays.map((p) => ({ ledger: L[accountOf(p.mode)], paise: -p.amountPaise }));
      if (recovered) credits.push({ ledger: L.cat_advance, paise: -recovered });
      v.push({ id: `e-${e._id}`, type: 'Payment', date: pays[0]?.at || e.date, number: e.no, narration: what, lines: [...debit, ...credits] });
    }
  }
  for (const c of entries.filter(live)) {
    const acct = L[c.account === 'bank' ? 'bank' : 'cash'];
    const base = { id: `c-${c._id}`, date: c.at, number: c.no, narration: `${c.no} · ${CASH_TYPES[c.type]}${c.note ? ' · ' + c.note : ''}` };
    const a = c.amountPaise;
    if (c.type === 'deposit') v.push({ ...base, type: 'Contra', lines: [{ ledger: L.bank, paise: a }, { ledger: L.cash, paise: -a }] });
    else if (c.type === 'withdraw') v.push({ ...base, type: 'Contra', lines: [{ ledger: L.cash, paise: a }, { ledger: L.bank, paise: -a }] });
    else if (c.type === 'capital') v.push({ ...base, type: 'Receipt', lines: [{ ledger: acct, paise: a }, { ledger: L.capital, paise: -a }] });
    else if (c.type === 'income') v.push({ ...base, type: 'Receipt', lines: [{ ledger: acct, paise: a }, { ledger: L.otherIncome, paise: -a }] });
    else if (c.type === 'drawings') v.push({ ...base, type: 'Payment', lines: [{ ledger: L.drawings, paise: a }, { ledger: acct, paise: -a }] });
    else if (c.type === 'adjust' && a > 0) v.push({ ...base, type: 'Receipt', lines: [{ ledger: L.cash, paise: a }, { ledger: L.cashDiff, paise: -a }] });
    else if (c.type === 'adjust' && a < 0) v.push({ ...base, type: 'Payment', lines: [{ ledger: L.cashDiff, paise: -a }, { ledger: L.cash, paise: a }] });
  }
  for (const x of v) {
    const bal = sum(x.lines, (l) => l.paise);
    if (bal !== 0) throw new Error(`Voucher ${x.number} does not balance (${bal})`);
  }
  return v.sort((a, b) => new Date(a.date) - new Date(b.date));
}

/** Ledger masters needed by a set of vouchers, with their Tally groups and GST settings. */
export function tallyLedgers({ vouchers, L, orders = [], expenses = [], state = 'Tamil Nadu' }) {
  const used = new Set(vouchers.flatMap((x) => x.lines.map((l) => l.ledger)));
  const byName = new Map();
  for (const c of CORE_LEDGERS) byName.set(L[c.key], { name: L[c.key], group: c.group, duty: DUTY_HEAD[c.key], sales: c.key === 'sales' });
  for (const c of CATEGORIES) byName.set(L[`cat_${c.key}`], { name: L[`cat_${c.key}`], group: c.group });
  for (const o of orders) if (o.customerGstin) byName.set(partyLedger(o, L), { name: partyLedger(o, L), group: 'Sundry Debtors', gstin: o.customerGstin, state });
  for (const o of orders) if (!o.customerGstin) { const n = partyLedger(o, L, 'each'); if (used.has(n)) byName.set(n, { name: n, group: 'Sundry Debtors' }); }
  for (const e of expenses) if (e.supplier?.name) byName.set(supplierLedger(e.supplier), { name: supplierLedger(e.supplier), group: 'Sundry Creditors', gstin: e.supplier.gstin, state: e.interState ? '' : state });
  return [...used].map((n) => byName.get(n) || { name: n, group: 'Suspense A/c' }).filter((m) => m.name !== 'Cash' || m.group !== 'Cash-in-Hand');
}

const envelope = (report, company, body) => `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
 <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
 <BODY>
  <IMPORTDATA>
   <REQUESTDESC><REPORTNAME>${report}</REPORTNAME>${company ? `<STATICVARIABLES><SVCURRENTCOMPANY>${xml(company)}</SVCURRENTCOMPANY></STATICVARIABLES>` : ''}</REQUESTDESC>
   <REQUESTDATA>
${body}
   </REQUESTDATA>
  </IMPORTDATA>
 </BODY>
</ENVELOPE>
`;

export function tallyMastersXml(ledgers, company = '') {
  const body = ledgers.map((m) => `    <TALLYMESSAGE xmlns:UDF="TallyUDF">
     <LEDGER NAME="${xml(m.name)}" ACTION="Create">
      <NAME.LIST><NAME>${xml(m.name)}</NAME></NAME.LIST>
      <PARENT>${xml(m.group)}</PARENT>
      <ISBILLWISEON>${/Sundry/.test(m.group) ? 'Yes' : 'No'}</ISBILLWISEON>${m.duty ? `
      <TAXTYPE>GST</TAXTYPE>
      <GSTDUTYHEAD>${m.duty}</GSTDUTYHEAD>` : ''}${m.sales ? `
      <GSTAPPLICABLE>&#4; Applicable</GSTAPPLICABLE>
      <GSTTYPEOFSUPPLY>Services</GSTTYPEOFSUPPLY>` : ''}${m.gstin ? `
      <PARTYGSTIN>${xml(m.gstin)}</PARTYGSTIN>
      <GSTREGISTRATIONTYPE>Regular</GSTREGISTRATIONTYPE>${m.state ? `
      <LEDSTATENAME>${xml(m.state)}</LEDSTATENAME>` : ''}` : ''}
     </LEDGER>
    </TALLYMESSAGE>`).join('\n');
  return envelope('All Masters', company, body);
}

export function tallyVouchersXml(vouchers, company = '') {
  const body = vouchers.map((x) => `    <TALLYMESSAGE xmlns:UDF="TallyUDF">
     <VOUCHER REMOTEID="washbae-${xml(x.id)}" VCHTYPE="${x.type}" ACTION="Create" OBJVIEW="Accounting Voucher View">
      <DATE>${tallyDate(x.date)}</DATE>
      <EFFECTIVEDATE>${tallyDate(x.date)}</EFFECTIVEDATE>
      <VOUCHERTYPENAME>${x.type}</VOUCHERTYPENAME>
      <VOUCHERNUMBER>${xml(x.number)}</VOUCHERNUMBER>${x.party ? `
      <PARTYLEDGERNAME>${xml(x.party)}</PARTYLEDGERNAME>` : ''}${x.reference ? `
      <REFERENCE>${xml(x.reference)}</REFERENCE>` : ''}
      <PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>
      <ISINVOICE>No</ISINVOICE>
      <NARRATION>${xml(x.narration)}</NARRATION>
${x.lines.map((l) => `      <ALLLEDGERENTRIES.LIST>
       <LEDGERNAME>${xml(l.ledger)}</LEDGERNAME>
       <ISDEEMEDPOSITIVE>${l.paise > 0 ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE>
       <AMOUNT>${amt(-l.paise)}</AMOUNT>${l.bill ? `
       <BILLALLOCATIONS.LIST>
        <NAME>${xml(l.bill.name)}</NAME>
        <BILLTYPE>${l.bill.type}</BILLTYPE>
        <AMOUNT>${amt(-l.paise)}</AMOUNT>
       </BILLALLOCATIONS.LIST>` : ''}
      </ALLLEDGERENTRIES.LIST>`).join('\n')}
     </VOUCHER>
    </TALLYMESSAGE>`).join('\n');
  return envelope('Vouchers', company, body);
}
