// Bill changes and refunds: every change needs a reason, keeps the old version, and the money adds up.
import { test, expect } from '@playwright/test';
import { FAKE, newPhone, ownerApi, makeOrder, staffLogin } from './helpers.mjs';

test('owner changes a bill on screen; the old bill is kept in the activity log', async ({ page, playwright, baseURL }) => {
  const owner = await ownerApi(playwright, baseURL);
  const order = await makeOrder(owner, newPhone(), 'Edit Tester');
  await staffLogin(page);
  await page.goto(`/#/order/${order._id}`);
  await page.locator('#editBill').click();
  await page.getByRole('button', { name: 'One more' }).first().click();
  await page.locator('#ereason').fill('Customer added one more piece');
  await page.locator('#esave').click();
  await expect(page).toHaveURL(new RegExp(`#/order/${order._id}`));
  await expect(page.getByText('Bill changed: Customer added one more piece').first()).toBeVisible();

  const now = await (await owner.get(`/api/orders/${order._id}`)).json();
  expect(now.items[0].qty).toBe(3);
  expect(now.totalPaise).toBeGreaterThan(order.totalPaise);
  const log = (await (await owner.get(`/api/audit?ref=${order.orderNo}`)).json()).rows.find((r) => r.action === 'Bill edited');
  expect(log.before.totalPaise).toBe(order.totalPaise);
  expect(log.after.totalPaise).toBe(now.totalPaise);
  expect(log.summary).toContain('Customer added one more piece');
});

test('a bill cannot be changed without a reason or below what was paid', async ({ playwright, baseURL }) => {
  const owner = await ownerApi(playwright, baseURL);
  const order = await makeOrder(owner, newPhone(), 'Edit Rules');
  const code = order.items[0].code;
  expect((await owner.patch(`/api/orders/${order._id}`, { data: { items: [{ code, qty: 1 }] } })).status()).toBe(400);
  await owner.post(`/api/orders/${order._id}/payments`, { data: { amount: String(order.totalPaise / 100), mode: 'cash' } });
  const r = await owner.patch(`/api/orders/${order._id}`, { data: { items: [{ code, qty: 1 }], reason: 'one piece returned' } });
  expect(r.status()).toBe(400);
  expect((await r.json()).error).toMatch(/refund/i);
});

test('cash refund, then cancel: books, receipts and the payments check all agree', async ({ playwright, baseURL, page }) => {
  const owner = await ownerApi(playwright, baseURL);
  const order = await makeOrder(owner, newPhone(), 'Refund Tester');
  const paid = order.totalPaise / 100;
  await owner.post(`/api/orders/${order._id}/payments`, { data: { amount: String(paid), mode: 'cash' } });
  expect((await owner.post(`/api/orders/${order._id}/refunds`, { data: { amount: String(paid + 1), mode: 'cash', reason: 'too much' } })).status()).toBe(400);
  expect((await owner.post(`/api/orders/${order._id}/refunds`, { data: { amount: '1', mode: 'cash' } })).status()).toBe(400); // no reason

  const half = Math.floor(paid / 2);
  let r = await owner.post(`/api/orders/${order._id}/refunds`, { data: { amount: String(half), mode: 'cash', reason: 'one shirt stained' } });
  expect(r.ok(), await r.text()).toBeTruthy();
  let now = await r.json();
  expect(now.paidPaise).toBe(order.totalPaise - half * 100);
  expect(now.balancePaise).toBe(half * 100);
  expect(now.refunds[0].refundNo).toMatch(/^RF-\d{4}$/);

  r = await owner.post(`/api/orders/${order._id}/refunds`, { data: { amount: String(paid - half), mode: 'upi', reason: 'order cancelled' } });
  now = await r.json();
  expect(now.paidPaise).toBe(0);
  expect((await owner.post(`/api/orders/${order._id}/cancel`, { data: { reason: 'customer cancelled' } })).ok()).toBeTruthy();

  const rec = await (await owner.get('/api/reconcile')).json();
  expect(rec.refunds.filter((x) => x.orderNo === order.orderNo)).toHaveLength(2);
  expect(rec.problems.filter((p) => p.text.includes(order.orderNo))).toEqual([]);
  // The customer's bill shows the refunds.
  await page.goto(new URL(order.billUrl).pathname);
  await expect(page.locator('.receipts .rf')).toHaveCount(2);
});

test('online payment refunded back through Razorpay', async ({ page, playwright, baseURL, request }) => {
  const owner = await ownerApi(playwright, baseURL);
  const order = await makeOrder(owner, newPhone(), 'Online Refund');
  await page.goto(new URL(order.billUrl).pathname);
  await page.getByRole('link', { name: /online/ }).click();
  await page.locator('#payok').click();
  await expect(page.locator('.line.bal')).toContainText('₹0');
  const r = await owner.post(`/api/orders/${order._id}/refunds`, { data: { amount: '10', mode: 'online', reason: 'goodwill' } });
  expect(r.ok(), await r.text()).toBeTruthy();
  const now = await r.json();
  expect(now.refunds[0].gatewayId).toMatch(/^rfnd_/);
  const sent = await (await request.get(`${FAKE}/_refunds`)).json();
  expect(sent.some((x) => x.id === now.refunds[0].gatewayId && x.amount === 1000)).toBe(true);
});
