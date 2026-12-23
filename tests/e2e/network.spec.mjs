// Bad networks: slow mobile data, the connection dropping while booking or while paying,
// plus the customer reporting a problem and downloading the PDF bill.
import { test, expect } from '@playwright/test';
import { newPhone, ownerApi, makeOrder } from './helpers.mjs';

test('booking on slow mobile data still works', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Network slowdown is a Chrome feature');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 600, downloadThroughput: 40 * 1024, uploadThroughput: 20 * 1024 });
  await page.goto('/book', { timeout: 45_000 });
  await page.locator('#branch').getByRole('button', { name: 'Erode' }).click();
  await page.locator('#name').fill('Slow Network');
  await page.locator('#phone').fill(newPhone());
  await page.locator('#address').fill('3 Slow Lane');
  await page.locator('#go').click();
  await expect(page.locator('#ref')).toContainText(/J-\d{4}/, { timeout: 30_000 });
});

test('connection drops after the booking reached the shop: tapping again does not book twice', async ({ page, playwright, baseURL }) => {
  const phone = newPhone();
  let first = true;
  await page.route('**/api/public/book', async (route) => {
    if (!first) return route.continue();
    first = false;
    await route.fetch(); // the shop gets the booking...
    await route.abort('internetdisconnected'); // ...but the answer never reaches the phone
  });
  await page.goto('/book?branch=erode');
  await page.locator('#name').fill('Dropped Booking');
  await page.locator('#phone').fill(phone);
  await page.locator('#address').fill('4 Signal Street');
  await page.locator('#go').click();
  await expect(page.locator('#err')).toContainText(/No internet/);
  await page.locator('#go').click();
  await expect(page.locator('#ref')).toContainText(/already booked/);
  const owner = await ownerApi(playwright, baseURL);
  const jobs = await (await owner.get('/api/jobs?view=open')).json();
  const list = Array.isArray(jobs) ? jobs : jobs.jobs || [];
  expect(list.filter((j) => j.customerPhone === phone)).toHaveLength(1);
});

test('connection drops on the way back from paying: the payment is still recorded', async ({ page, playwright, baseURL }) => {
  const owner = await ownerApi(playwright, baseURL);
  const order = await makeOrder(owner, newPhone(), 'Dropped Payment');
  const bill = new URL(order.billUrl).pathname;
  await page.goto(bill);
  await page.route('**/b/*/paid*', (route) => route.abort('internetdisconnected'));
  await page.getByRole('link', { name: /online/ }).click();
  await page.locator('#payok').click().catch(() => {});
  await page.unroute('**/b/*/paid*');
  await page.goto(bill);
  await expect(page.locator('.line.bal')).toContainText('₹0');
  const now = await (await owner.get(`/api/orders/${order._id}`)).json();
  expect(now.payments).toHaveLength(1);
});

test('customer reports a problem from the bill; staff resolve it', async ({ page, playwright, baseURL, request }) => {
  const owner = await ownerApi(playwright, baseURL);
  const order = await makeOrder(owner, newPhone(), 'Issue Tester');
  const bill = new URL(order.billUrl).pathname;
  await page.goto(bill);
  await page.getByText('Something wrong? Report a problem').click();
  await page.locator('select[name=topic]').selectOption('Damage or stain');
  await page.locator('textarea[name=message]').fill('Collar has a new stain');
  await page.getByRole('button', { name: 'Send to the shop' }).click();
  await expect(page.locator('#issue .okmsg')).toContainText(/IS-\d{4}/);

  const open = await (await owner.get('/api/issues')).json();
  const mine = open.find((i) => i.orderNo === order.orderNo);
  expect(mine).toMatchObject({ topic: 'Damage or stain', message: 'Collar has a new stain', status: 'open' });
  expect((await owner.post(`/api/issues/${mine._id}`, { data: { resolution: 'Rewashed free' } })).ok()).toBeTruthy();
  expect((await (await owner.get('/api/issues')).json()).some((i) => i._id === mine._id)).toBe(false);

  // The PDF bill downloads.
  const pdf = await request.get(`${bill}/pdf`);
  expect(pdf.headers()['content-type']).toContain('application/pdf');
  expect((await pdf.body()).subarray(0, 4).toString()).toBe('%PDF');
});
