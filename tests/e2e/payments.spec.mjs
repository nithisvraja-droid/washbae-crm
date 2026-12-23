// Online payments: a failed payment, then a good one, a repeated webhook, receipts and the payments check.
import { test, expect } from '@playwright/test';
import { FAKE, newPhone, waitForMessage, ownerApi, makeOrder, messages } from './helpers.mjs';

test('failed payment, then paid online: one receipt, balances and the payments check all match', async ({ page, request, playwright, baseURL }) => {
  const api = await ownerApi(playwright, baseURL);
  const phone = newPhone();
  const order = await makeOrder(api, phone, 'Payment Tester');
  expect(order.balancePaise).toBeGreaterThan(0);
  const bill = new URL(order.billUrl).pathname;

  // 1. The bank declines the payment.
  await page.goto(bill);
  await page.getByRole('link', { name: /online/ }).click();
  await expect(page.locator('#amt')).toContainText(order.orderNo);
  await page.locator('#payfail').click();
  await expect(page).toHaveURL(/payfail=1/);
  await expect(page.locator('#pay')).toContainText('did not go through');
  let now = await (await api.get(`/api/orders/${order._id}`)).json();
  expect(now.paidPaise).toBe(0);
  expect(now.payments).toHaveLength(0);

  // 2. They try again and it goes through.
  await page.getByRole('link', { name: /online/ }).click();
  await page.locator('#payok').click();
  await expect(page).toHaveURL(/paid=1/);
  await expect(page.locator('.line.bal')).toContainText('₹0');
  await expect(page.locator('.receipts a')).toHaveCount(1);
  await waitForMessage(request, phone, 'wb_payment_receipt');

  // 3. Razorpay sends the same webhook again (it retries): nothing is counted twice.
  const payIds = await (await request.get(`${FAKE}/_payments`)).json();
  const last = payIds.at(-1);
  expect((await (await request.post(`${FAKE}/_replay/${last}`)).json()).status).toBe(200);
  now = await (await api.get(`/api/orders/${order._id}`)).json();
  expect(now.payments).toHaveLength(1);
  expect(now.paidPaise).toBe(order.totalPaise);
  expect(now.balancePaise).toBe(0);
  expect(await messages(request, phone, 'wb_payment_receipt')).toHaveLength(1);

  // 4. The receipt opens and shows the same number.
  const receiptNo = now.payments[0].receiptNo;
  await page.locator('.receipts a').first().click();
  await expect(page.locator('.head')).toContainText('Payment receipt');
  await expect(page.locator('.head .no')).toHaveText(receiptNo);

  // 5. The owner's payments check matches it and lists the failed attempt.
  const rec = await (await api.get('/api/reconcile')).json();
  expect(rec.payments.some((p) => p.receiptNo === receiptNo && p.mode === 'online' && p.amountPaise === order.totalPaise)).toBe(true);
  expect(rec.online.failed.some((f) => f.orderNo === order.orderNo)).toBe(true);
  expect(rec.online.matched).toBe(rec.online.gateway);
  expect(rec.problems.filter((p) => p.text.includes(order.orderNo) || ['unmatched', 'duplicate', 'noreceipt'].includes(p.kind))).toEqual([]);
});

test('a forged payment webhook is rejected', async ({ request, playwright, baseURL }) => {
  const api = await ownerApi(playwright, baseURL);
  const order = await makeOrder(api, newPhone(), 'Forgery Tester');
  const body = { event: 'payment_link.paid', payload: { payment_link: { entity: { id: 'plink_fake', amount_paid: order.totalPaise, notes: { orderId: order._id } } }, payment: { entity: { id: 'pay_forged', amount: order.totalPaise } } } };
  const r = await request.post('/api/razorpay/webhook', { data: body, headers: { 'X-Razorpay-Signature': 'deadbeef' } });
  expect(r.status()).toBe(400);
  const now = await (await api.get(`/api/orders/${order._id}`)).json();
  expect(now.paidPaise).toBe(0);
});

test('cash at the counter gets a receipt and shows in the payments check', async ({ playwright, baseURL, page }) => {
  const api = await ownerApi(playwright, baseURL);
  const order = await makeOrder(api, newPhone(), 'Cash Tester');
  const r = await api.post(`/api/orders/${order._id}/payments`, { data: { amount: String(order.balancePaise / 100), mode: 'cash' } });
  expect(r.ok(), await r.text()).toBeTruthy();
  const now = await r.json();
  expect(now.balancePaise).toBe(0);
  const receiptNo = now.payments[0].receiptNo;
  expect(receiptNo).toBeTruthy();
  const rec = await (await api.get('/api/reconcile')).json();
  expect(rec.payments.some((p) => p.receiptNo === receiptNo && p.mode === 'cash')).toBe(true);
  await page.goto(`${new URL(order.billUrl).pathname}/r/${receiptNo}`);
  await expect(page.locator('.head .no')).toHaveText(receiptNo);
});
