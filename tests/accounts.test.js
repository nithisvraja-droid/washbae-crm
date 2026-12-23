import test from 'node:test';
import assert from 'node:assert/strict';
import {
  splitGst, profitAndLoss, cashBook, gstSummary, tallyVouchers, tallyVouchersXml, tallyMastersXml, tallyLedgers,
  ledgerNames, gstin, expenseCost, tallyDate,
} from '../server/accounts.js';
import { computeTotals, InputError } from '../server/bill.js';

const at = (s) => new Date(`${s}+05:30`);
const L = ledgerNames();
const order = (seq, total, { rate = 18, status = 'received', pays = [], refunds = [], gstin: g, day = '2026-12-10T11:00:00' } = {}) => ({
  _id: `o${seq}`, seq, orderNo: `WB-${String(seq).padStart(4, '0')}`, customerName: `Cust ${seq}`, customerPhone: '98420112' + String(seq).padStart(2, '0'),
  status, createdAt: at(day), items: [{ name: 'Shirt – Wash & Iron', qty: 2 }], ...computeTotals(total, 0, rate, true), customerGstin: g,
  payments: pays.map(([amountPaise, mode, when], i) => ({ receiptNo: `R-${seq}${i}`, amountPaise, mode, at: at(when || day) })), refunds,
});
const expense = (no, category, amount, { rate = 0, itc = false, supplier, pays, recovered = 0, interState = false, day = '2026-12-11T10:00:00', voided } = {}) => {
  const g = splitGst(amount, rate, { interState });
  const payments = pays ?? [[amount - recovered, 'cash']];
  return { _id: no, no, category, date: at(day), ...g, itc, supplier, interState, advanceRecoveredPaise: recovered,
    payments: payments.map(([amountPaise, mode, when]) => ({ amountPaise, mode, at: at(when || day) })), voided };
};

test('splitGst splits inclusive and exclusive bills, and IGST for other states', () => {
  assert.deepEqual(splitGst(11800, 18), { taxablePaise: 10000, gstRate: 18, cgstPaise: 900, sgstPaise: 900, igstPaise: 0, gstPaise: 1800, totalPaise: 11800 });
  assert.equal(splitGst(10000, 18, { inclusive: false }).totalPaise, 11800);
  const i = splitGst(11800, 18, { interState: true });
  assert.equal(i.igstPaise, 1800); assert.equal(i.cgstPaise, 0);
  const odd = splitGst(10001, 5);
  assert.equal(odd.taxablePaise + odd.cgstPaise + odd.sgstPaise, 10001);
  assert.throws(() => splitGst(0, 18), InputError);
  assert.throws(() => splitGst(100, 7), InputError);
});

test('GSTIN check accepts real-looking numbers and rejects the rest', () => {
  assert.equal(gstin(' 33abcde1234f1z5 '), '33ABCDE1234F1Z5');
  assert.equal(gstin(''), '');
  assert.throws(() => gstin('33ABCDE1234F1Y5'), InputError);
  assert.throws(() => gstin('12345'), InputError);
});

test('expense cost: GST is a cost only when it cannot be claimed back', () => {
  assert.equal(expenseCost(expense('E-1', 'detergent', 11800, { rate: 18, itc: true })), 10000);
  assert.equal(expenseCost(expense('E-2', 'detergent', 11800, { rate: 18, itc: false })), 11800);
});

test('profit & loss: sales net of GST, direct and indirect costs, assets and advances kept out', () => {
  const orders = [order(1, 11800), order(2, 23600), order(3, 5900, { status: 'cancelled' })];
  const expenses = [
    expense('E-1', 'detergent', 11800, { rate: 18, itc: true, supplier: { name: 'Chem Co', gstin: '33ABCDE1234F1Z5' } }),
    expense('E-2', 'rent', 500000),
    expense('E-3', 'asset', 2000000),
    expense('E-4', 'advance', 100000),
    expense('E-5', 'fuel', 999999, { voided: { at: new Date() } }),
  ];
  const entries = [{ type: 'income', amountPaise: 5000, at: at('2026-12-12T10:00:00') }, { type: 'adjust', amountPaise: -2000, at: at('2026-12-12T21:00:00') }, { type: 'drawings', amountPaise: 300000, at: at('2026-12-12T21:00:00') }];
  const p = profitAndLoss({ orders, expenses, entries });
  assert.equal(p.bills, 2);
  assert.equal(p.salesPaise, 30000); // 10000 + 20000 taxable
  assert.equal(p.directPaise, 10000);
  assert.equal(p.indirectPaise, 500000);
  assert.equal(p.grossProfitPaise, 20000);
  assert.equal(p.netProfitPaise, 20000 + 5000 - 2000 - 500000);
  assert.equal(p.assetsPaise, 2000000);
  assert.equal(p.advancesPaise, 100000);
  assert.equal(p.drawingsPaise, 300000);
});

test('cash book: UPI/card go to bank, cash to the drawer, contra moves both, running balances', () => {
  const orders = [order(1, 11800, { pays: [[5000, 'cash', '2026-12-10T11:00:00'], [6800, 'upi', '2026-12-12T09:00:00']] })];
  const expenses = [expense('E-1', 'fuel', 1500, { day: '2026-12-12T12:00:00' })];
  const entries = [{ _id: 'c1', no: 'C-0001', type: 'deposit', amountPaise: 3000, at: at('2026-12-12T18:00:00') }];
  const b = cashBook({ openingCashPaise: 100000, openingBankPaise: 0, from: at('2026-12-12T00:00:00'), to: at('2026-12-13T00:00:00'), orders, expenses, entries });
  assert.deepEqual(b.opening, { cash: 105000, bank: 0 }); // the Dec 10 cash receipt is before the day
  assert.deepEqual(b.closing, { cash: 105000 - 1500 - 3000, bank: 6800 + 3000 });
  assert.equal(b.lines.length, 4);
  assert.equal(b.totals.bank.in, 9800);
  assert.equal(b.lines.at(-1).balancePaise, 9800);
});

test('GST summary: B2B, B2C by rate, SAC summary, document range, ITC and set-off', () => {
  const orders = [order(1, 11800), order(2, 23600, { gstin: '33AAAAA0000A1Z5' }), order(3, 11800, { status: 'cancelled' }), order(4, 5000, { rate: 0 })];
  const expenses = [
    expense('E-1', 'detergent', 5900, { rate: 18, itc: true, supplier: { name: 'Chem', gstin: '33ABCDE1234F1Z5' } }),
    expense('E-2', 'repairs', 11800, { rate: 18, itc: true, supplier: { name: 'Mech', gstin: '29ABCDE1234F1Z5' }, interState: true }),
    expense('E-3', 'rent', 50000, { rate: 18, itc: true }), // no supplier GSTIN: no claim
  ];
  const g = gstSummary({ orders, expenses, sac: '9997' });
  assert.equal(g.b2b.length, 1);
  assert.equal(g.b2b[0].taxablePaise, 20000);
  assert.deepEqual(g.b2cs, [{ rate: 18, count: 1, taxablePaise: 10000, cgstPaise: 900, sgstPaise: 900 }]);
  assert.equal(g.hsn[0].sac, '9997'); assert.equal(g.hsn[0].taxablePaise, 30000);
  assert.deepEqual(g.docs, [{ from: 'WB-0001', to: 'WB-0004', total: 4, cancelled: 1 }]);
  assert.equal(g.nonGstCount, 1);
  assert.deepEqual(g.out, { taxablePaise: 30000, cgstPaise: 2700, sgstPaise: 2700, igstPaise: 0 });
  assert.equal(g.itc.length, 2);
  assert.deepEqual(g.in, { taxablePaise: 15000, cgstPaise: 450, sgstPaise: 450, igstPaise: 1800 });
  // IGST credit 1800 used against CGST first (2700 -> 900), then CGST credit 450 -> 450 to pay; SGST 2700 - 450 = 2250.
  assert.deepEqual(g.pay, { igstPaise: 0, cgstPaise: 450, sgstPaise: 2250 });
});

test('Tally vouchers all balance, with the right types and Tally sign rules', () => {
  const orders = [order(1, 11800, { pays: [[11800, 'upi']] }), order(2, 5900, { gstin: '33AAAAA0000A1Z5' }), order(3, 100, { status: 'cancelled', pays: [[100, 'cash']], refunds: [{ refundNo: 'RF-0001', amountPaise: 100, mode: 'cash', reason: 'cancelled', at: at('2026-12-12T19:00:00') }] })];
  const expenses = [
    expense('E-1', 'detergent', 11800, { rate: 18, itc: true, supplier: { name: 'Chem & Co', gstin: '33ABCDE1234F1Z5' }, pays: [[5000, 'bank']] }),
    expense('E-2', 'salary', 1200000, { recovered: 200000, staff: { name: 'Meena' } }),
    expense('E-3', 'fuel', 1500, { voided: { at: new Date() } }),
  ];
  const entries = [{ _id: 'c1', no: 'C-0001', type: 'deposit', amountPaise: 3000, at: at('2026-12-12T18:00:00') }, { _id: 'c2', no: 'C-0002', type: 'adjust', amountPaise: -200, at: at('2026-12-12T21:00:00') }];
  const v = tallyVouchers({ orders, expenses, entries, L });
  const types = v.map((x) => x.type).sort();
  // The cancelled bill has no sale, but its payment and its refund both happened, so both are exported.
  assert.deepEqual(types, ['Contra', 'Payment', 'Payment', 'Payment', 'Payment', 'Purchase', 'Receipt', 'Receipt', 'Sales', 'Sales']);
  const refund = v.find((x) => x.number === 'RF-0001');
  assert.equal(refund.type, 'Payment');
  assert.equal(refund.lines.reduce((n, l) => n + l.paise, 0), 0);
  const sale = v.find((x) => x.number === 'WB-0001');
  assert.deepEqual(sale.lines.map(({ bill, ...l }) => l), [{ ledger: 'Laundry Customers', paise: 11800 }, { ledger: 'Laundry Services', paise: -10000 }, { ledger: 'Output CGST', paise: -900 }, { ledger: 'Output SGST', paise: -900 }]);
  assert.deepEqual(sale.lines[0].bill, { name: 'WB-0001', type: 'New Ref' });
  assert.deepEqual(v.find((x) => x.type === 'Receipt').lines[1].bill, { name: 'WB-0001', type: 'Agst Ref' });
  assert.equal(v.find((x) => x.number === 'WB-0002').party, 'Cust 2 [33AAAAA0000A1Z5]');
  const salary = v.find((x) => x.number === 'E-2');
  assert.deepEqual(salary.lines, [{ ledger: 'Salary & Wages', paise: 1200000 }, { ledger: 'Cash', paise: -1000000 }, { ledger: 'Staff Advances', paise: -200000 }]);

  const x = tallyVouchersXml(v, 'Washbae & Sons');
  assert.match(x, /<SVCURRENTCOMPANY>Washbae &amp; Sons<\/SVCURRENTCOMPANY>/);
  assert.match(x, /<LEDGERNAME>Chem &amp; Co \[33ABCDE1234F1Z5\]<\/LEDGERNAME>/);
  // Debit: ISDEEMEDPOSITIVE Yes with a negative amount. Credit: No with a positive amount.
  assert.match(x, /<LEDGERNAME>Laundry Customers<\/LEDGERNAME>\s*<ISDEEMEDPOSITIVE>Yes<\/ISDEEMEDPOSITIVE>\s*<AMOUNT>-118\.00<\/AMOUNT>/);
  assert.match(x, /<LEDGERNAME>Laundry Services<\/LEDGERNAME>\s*<ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE>\s*<AMOUNT>100\.00<\/AMOUNT>/);
  assert.equal((x.match(/<VOUCHER /g) || []).length, v.length);
  assert.match(x, /<BILLALLOCATIONS.LIST>\s*<NAME>WB-0001<\/NAME>\s*<BILLTYPE>New Ref<\/BILLTYPE>\s*<AMOUNT>-118\.00<\/AMOUNT>/);

  const m = tallyMastersXml(tallyLedgers({ vouchers: v, L, orders, expenses }));
  assert.match(m, /<LEDGER NAME="Output CGST" ACTION="Create">[\s\S]*?<GSTDUTYHEAD>Central Tax<\/GSTDUTYHEAD>/);
  assert.match(m, /<PARTYGSTIN>33AAAAA0000A1Z5<\/PARTYGSTIN>/);
  assert.match(m, /<LEDGER NAME="Chem &amp; Co \[33ABCDE1234F1Z5\]" ACTION="Create">\s*<NAME.LIST><NAME>[^<]+<\/NAME><\/NAME.LIST>\s*<PARENT>Sundry Creditors<\/PARENT>/);
  assert.doesNotMatch(m, /LEDGER NAME="Cash"/); // Tally already has Cash
});

test('custom ledger names flow into the vouchers', () => {
  const L2 = ledgerNames({ sales: 'Washing Income', bank: 'IOB Current A/c' });
  const v = tallyVouchers({ orders: [order(1, 11800, { pays: [[11800, 'card']] })], L: L2 });
  assert.ok(v.some((x) => x.lines.some((l) => l.ledger === 'Washing Income')));
  assert.ok(v.some((x) => x.lines.some((l) => l.ledger === 'IOB Current A/c')));
});

test('Tally dates are Indian dates', () => {
  assert.equal(tallyDate(at('2026-04-01T00:30:00')), '20260401');
  assert.equal(tallyDate(at('2026-03-31T23:59:00')), '20260331');
});
