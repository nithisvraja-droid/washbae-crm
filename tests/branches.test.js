// The branch rule: what one branch can see, change and number.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as M from '../server/models.js';
import { inBranch, currentBranch, needBranch, branchShop, allowedBranches, matchBranch, BRANCHES } from '../server/branches.js';
import { hashEntry } from '../server/audit.js';
import { gstSummary } from '../server/accounts.js';

/** Catches the filter that would reach MongoDB, without a database. */
function spy(Model, method, answer = null) {
  const seen = [];
  Model.collection[method] = (filter) => { seen.push(filter); return method === 'find' || method === 'aggregate' ? { toArray: async () => [] } : Promise.resolve(answer); };
  return seen;
}
const HOME = { $in: ['erode', null] };

test('every kind of query is limited to the branch it runs in', async () => {
  const { Order } = M;
  const one = spy(Order, 'findOne'), many = spy(Order, 'find'), count = spy(Order, 'countDocuments', 0), del = spy(Order, 'deleteMany', { deletedCount: 0 }),
    upd = spy(Order, 'updateMany', {}), fau = spy(Order, 'findOneAndUpdate', null), agg = spy(Order, 'aggregate');
  await inBranch('tiruppur', async () => {
    await Order.findOne({ orderNo: 'WB-0001' }).lean();
    await Order.findById('64b000000000000000000001');
    await Order.exists({ customerPhone: '9' });
    await Order.find({ status: 'ready' }).sort({ createdAt: -1 }).lean();
    await Order.countDocuments();
    await Order.deleteMany({});
    await Order.updateMany({}, { $set: { lang: 'ta' } });
    await Order.findOneAndUpdate({ orderNo: 'WB-0001' }, { $set: { shelf: 'A1' } });
    await Promise.all([Order.findOne({}), new Promise((r) => { setTimeout(r, 5); }).then(() => Order.findOne({}))]);
    await Order.aggregate([{ $group: { _id: null } }]);
  });
  assert.equal(one.length, 5);
  for (const f of [...one, ...many, ...count, ...del, ...upd, ...fau]) assert.equal(f.branch, 'tiruppur');
  assert.deepEqual(agg[0][0], { $match: { branch: 'tiruppur' } });
});

test('old records without a branch count as Erode; outside a branch nothing is filtered', async () => {
  const { Order } = M;
  const one = spy(Order, 'findOne');
  await inBranch('erode', () => Order.findOne({ orderNo: 'WB-0001' }).lean());
  await inBranch('erode', () => inBranch(null, async () => Order.exists({ customerPhone: '9' })));
  await inBranch('erode', () => inBranch(null, () => Order.findOne({ customerPhone: '9' })));
  await inBranch('erode', () => Order.findOne({ branch: 'tiruppur' })); // asked for by name: left alone
  await Order.findOne({ customerPhone: '9' });
  assert.deepEqual(one.map((f) => f.branch), [HOME, undefined, undefined, 'tiruppur', undefined]);
});

test('every record that belongs to a branch has the rule, and shared ones do not', () => {
  for (const n of ['Order', 'Job', 'Price', 'Expense', 'CashEntry', 'CashClose', 'StockItem', 'StockMove', 'Issue', 'Notice', 'PaymentEvent', 'TallyExport']) assert.ok(M[n].schema.path('branch'), n);
  for (const n of ['Customer', 'Account', 'Otp', 'Supplier', 'GarmentPhoto']) assert.equal(M[n].schema.path('branch'), undefined, n);
});

test('new records are stamped with the branch, and "both branches" must choose one', async () => {
  const make = async () => { const p = new M.Price({ group: 'Wash', name: 'Shirt', pricePaise: 1000, days: 1 }); await p.validate(); return p.branch; };
  assert.equal(await inBranch('tiruppur', make), 'tiruppur');
  assert.equal(await inBranch('erode', make), 'erode');
  await assert.rejects(inBranch(null, make, true), /Choose Erode or Tiruppur first/);
  assert.equal(currentBranch(), null);
  assert.equal(needBranch(), 'erode');
});

test('each branch has its own unbroken numbers', async () => {
  const seq = {};
  M.Counter.collection.findOneAndUpdate = async (f) => { seq[f._id] = (seq[f._id] || 0) + 1; return { _id: f._id, seq: seq[f._id] }; };
  const all = async () => [(await M.nextOrderNo()).orderNo, await M.nextJobNo(), await M.nextReceiptNo(), await M.nextRefundNo(), await M.nextExpenseNo(), await M.nextCashNo(), await M.nextIssueNo()];
  assert.deepEqual(await inBranch('erode', all), ['WB-0001', 'J-0001', 'R-0001', 'RF-0001', 'E-0001', 'C-0001', 'IS-0001']);
  assert.deepEqual(await inBranch('tiruppur', all), ['WT-0001', 'TJ-0001', 'TR-0001', 'TRF-0001', 'TE-0001', 'TC-0001', 'TIS-0001']);
  assert.equal((await inBranch('erode', () => M.nextOrderNo())).orderNo, 'WB-0002');
  assert.ok(seq.order && seq['order:tiruppur']);
});

test('Tiruppur shares the GSTIN but never borrows the Erode address, phone or UPI ID', () => {
  const base = { shopName: 'Washbae', gstin: '33X', gstRate: 18, address: 'Thindal, Erode', phone: '111', upiId: 'e@upi', billFooter: 'Thanks', racks: { labels: ['A'], perRack: 5 }, alertPhones: ['9'], wentLiveAt: new Date(), books: { sac: '9997', openingCashPaise: 500, startDate: '2026-12-01' } };
  const t = branchShop(base, {}, 'tiruppur');
  assert.equal(t.gstin, '33X'); assert.equal(t.gstRate, 18); assert.equal(t.billFooter, 'Thanks'); assert.deepEqual(t.alertPhones, ['9']);
  for (const k of ['address', 'phone', 'upiId']) assert.equal(t[k], '', k);
  assert.equal(t.wentLiveAt, null); assert.equal(t.books.openingCashPaise, 0); assert.equal(t.books.startDate, ''); assert.equal(t.books.sac, '9997');
  assert.deepEqual(t.racks.labels, []);
  assert.equal(t.place, 'Tiruppur branch');
  assert.equal(branchShop(base, { address: 'Avinashi Road, Tiruppur' }, 'tiruppur').place, 'Avinashi Road, Tiruppur');
  assert.equal(branchShop(base, null, 'erode').place, 'Thindal, Erode');
  assert.equal(branchShop(base, null, null).address, 'Thindal, Erode');
});

test('who may open which branch', () => {
  assert.deepEqual(allowedBranches({ role: 'owner' }), BRANCHES.map((b) => b.code));
  assert.deepEqual(allowedBranches({ role: 'staff' }), ['erode']); // people added before there were branches
  assert.deepEqual(allowedBranches({ role: 'staff', branch: 'tiruppur' }), ['tiruppur']);
  assert.deepEqual(allowedBranches({ role: 'staff', branch: 'both' }), ['erode', 'tiruppur']);
  assert.deepEqual(matchBranch('erode'), HOME);
});

test('activity entries written before there were branches still check out', () => {
  const e = { seq: 1, at: new Date(0), action: 'Bill made', kind: 'bill', by: { name: 'A' } };
  assert.equal(hashEntry('', e), hashEntry('', { ...e, branch: undefined }));
  assert.notEqual(hashEntry('', e), hashEntry('', { ...e, branch: 'tiruppur' }));
});

test('GSTR-1 lists each run of bill numbers separately', () => {
  const o = (orderNo, at, status = 'received') => ({ orderNo, status, createdAt: new Date(at), items: [], totalPaise: 0 });
  const g = gstSummary({ orders: [o('WB-0001', 1), o('WT-0001', 2), o('WB-0002', 3, 'cancelled'), o('WT-0002', 4)] });
  assert.deepEqual(g.docs, [{ from: 'WB-0001', to: 'WB-0002', total: 2, cancelled: 1 }, { from: 'WT-0001', to: 'WT-0002', total: 2, cancelled: 0 }]);
});

test('every link that names a record by its id is checked against the branch', () => {
  const src = ['index', 'books'].map((f) => readFileSync(new URL(`../server/${f}.js`, import.meta.url), 'utf8')).join('\n');
  const kinds = new Set([...src.matchAll(/app\.\w+\('\/api\/([\w-]+)\/:id/g)].map((m) => m[1]));
  const shared = ['staff', 'suppliers', 'my', 'notices', 'photos', 'customers'];
  const guarded = src.match(/const BRANCH_DOCS = \{([^}]+)\}/)[1];
  for (const k of kinds) if (!shared.includes(k)) assert.ok(guarded.includes(k), `/api/${k}/:id is not checked`);
});
