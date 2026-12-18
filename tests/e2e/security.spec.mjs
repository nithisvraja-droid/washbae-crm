// Who can see and change what: customers only see their own bills, counter staff can't edit, refund,
// cancel or read the books, login codes work once, and the activity log shows any tampering.
import { test, expect } from '@playwright/test';
import mongoose from 'mongoose';
import { FAKE, newPhone, ownerApi, makeOrder, waitForMessage } from './helpers.mjs';

async function customerApi(playwright, baseURL, request, phone) {
  const api = await playwright.request.newContext({ baseURL });
  expect((await api.post('/api/my/otp', { data: { phone } })).ok()).toBeTruthy();
  const code = (await waitForMessage(request, phone, 'wb_login_code')).params[0];
  const ok = await api.post('/api/my/verify', { data: { phone, code } });
  expect(ok.ok(), await ok.text()).toBeTruthy();
  return { api, code };
}

test('a customer sees only their own orders and cannot reach staff data', async ({ playwright, baseURL, request }) => {
  const owner = await ownerApi(playwright, baseURL);
  const [a, b] = [newPhone(), newPhone()];
  const billA = await makeOrder(owner, a, 'Customer A');
  const billB = await makeOrder(owner, b, 'Customer B');
  const { api } = await customerApi(playwright, baseURL, request, a);

  const mine = await (await api.get('/api/my')).json();
  expect(mine.orders.map((o) => o.orderNo)).toEqual([billA.orderNo]);
  expect(JSON.stringify(mine)).not.toContain(billB.orderNo);
  // Reporting a problem on someone else's order is refused.
  const other = await api.post('/api/my/issues', { data: { orderNo: billB.orderNo, topic: 'Other', message: 'test' } });
  expect(other.status()).toBe(400);
  // Staff endpoints need a staff login.
  for (const path of [`/api/orders/${billB._id}`, '/api/orders', '/api/customers', '/api/reconcile', '/api/audit']) {
    expect((await api.get(path)).status(), path).toBe(401);
  }
  // A guessed bill link finds nothing.
  expect((await api.get('/b/AAAAAAAAAAAAAAAAAAAAAA')).status()).toBe(404);
});

test('a login code works once and cannot be guessed', async ({ playwright, baseURL, request }) => {
  const phone = newPhone();
  const { code } = await customerApi(playwright, baseURL, request, phone);
  const again = await playwright.request.newContext({ baseURL });
  const reuse = await again.post('/api/my/verify', { data: { phone, code } });
  expect(reuse.status()).toBe(400);
  expect((await reuse.json()).error).toMatch(/expired|new one/i);
  // A second code within a minute is refused.
  expect((await again.post('/api/my/otp', { data: { phone } })).ok()).toBeTruthy();
  expect((await again.post('/api/my/otp', { data: { phone } })).status()).toBe(400);
  // Five wrong guesses use the code up.
  for (let i = 0; i < 5; i++) await again.post('/api/my/verify', { data: { phone, code: String(100000 + i) } });
  const real = (await waitForMessage(request, phone, 'wb_login_code')).params[0];
  expect((await again.post('/api/my/verify', { data: { phone, code: real } })).status()).toBe(400);
});

test('counter staff cannot edit bills, refund, cancel or read the books', async ({ playwright, baseURL }) => {
  const owner = await ownerApi(playwright, baseURL);
  const order = await makeOrder(owner, newPhone(), 'Role Tester');
  await owner.post(`/api/orders/${order._id}/payments`, { data: { amount: '10', mode: 'cash' } });
  const staff = await playwright.request.newContext({ baseURL });
  expect((await staff.post('/api/login', { data: { pin: '1111' } })).ok()).toBeTruthy();

  expect((await staff.patch(`/api/orders/${order._id}`, { data: { items: [], reason: 'x' } })).status()).toBe(403);
  expect((await staff.post(`/api/orders/${order._id}/refunds`, { data: { amount: '10', mode: 'cash', reason: 'x' } })).status()).toBe(403);
  expect((await staff.post(`/api/orders/${order._id}/cancel`, { data: { reason: 'x' } })).status()).toBe(403);
  for (const path of ['/api/reconcile', '/api/audit', '/api/books/pnl', '/api/export/backup.json', '/api/staff', '/api/setup']) {
    expect((await staff.get(path)).status(), path).toBe(403);
  }
  // Staff can still take a payment, and it is logged under their name.
  const pay = await staff.post(`/api/orders/${order._id}/payments`, { data: { amount: '5', mode: 'upi' } });
  expect(pay.ok()).toBeTruthy();
  await expect.poll(async () => (await (await owner.get(`/api/audit?ref=${order.orderNo}`)).json()).rows.some((r) => r.action === 'Payment received' && r.by.name === 'Counter staff')).toBe(true);
  // A wrong PIN is recorded as a failed login.
  await playwright.request.newContext({ baseURL }).then((x) => x.post('/api/login', { data: { pin: '0000' } }));
  await expect.poll(async () => (await (await owner.get('/api/audit?kind=security&failed=1')).json()).rows.some((r) => r.action.includes('wrong PIN'))).toBe(true);
});

test('changing a stored activity entry is caught by the tamper check', async ({ playwright, baseURL }) => {
  const owner = await ownerApi(playwright, baseURL);
  await makeOrder(owner, newPhone(), 'Audit Tester');
  await expect.poll(async () => (await (await owner.get('/api/audit/verify')).json()).ok).toBe(true);

  // Someone with database access quietly changes an old entry.
  const conn = await mongoose.createConnection(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017', { dbName: 'washbae_e2e' }).asPromise();
  const col = conn.db.collection('auditlogs');
  const victim = await col.find().sort({ seq: 1 }).limit(1).next();
  await col.updateOne({ _id: victim._id }, { $set: { summary: 'nothing to see here' } });
  try {
    const v = await (await owner.get('/api/audit/verify')).json();
    expect(v.ok).toBe(false);
    expect(v.brokenAt).toBe(victim.seq);
    // The app itself has no way to change or delete entries.
    expect((await owner.delete('/api/audit')).status()).toBe(404);
  } finally {
    await col.updateOne({ _id: victim._id }, { $set: { summary: victim.summary ?? '' } });
    if (victim.summary === undefined) await col.updateOne({ _id: victim._id }, { $unset: { summary: 1 } });
    await conn.close();
  }
  expect((await (await owner.get('/api/audit/verify')).json()).ok).toBe(true);
});

test('fake WhatsApp and Razorpay are what the tests talk to', async ({ request }) => {
  expect((await request.get(`${FAKE}/_health`)).ok()).toBeTruthy();
});
