// Customer accounts by email or Google: how a login gets to see bills, and that it never sees anyone else's.
import { test, expect } from '@playwright/test';
import { FAKE, newPhone, newEmail, ownerApi, makeOrder, waitForMessage, waitForEmail, emailLogin, staffLogin } from './helpers.mjs';

test('sign up with email, prove the number with a code, see the orders', async ({ page, request, playwright, baseURL }) => {
  const owner = await ownerApi(playwright, baseURL);
  const phone = newPhone(), email = newEmail();
  const order = await makeOrder(owner, phone, 'Email Customer');
  await emailLogin(page, request, email);
  await expect(page.locator('#pf')).toBeVisible();
  await expect(page.locator('main')).not.toContainText(order.orderNo);
  await page.locator('#pfname').fill('Email Customer');
  await page.locator('#pfphone').fill(phone);
  await page.locator('#pfgo').click();
  await expect(page.locator('#pfcode')).toBeVisible();
  const code = (await waitForMessage(request, phone, 'wb_login_code')).params[0];
  await page.locator('#pfcode').fill(code === '111111' ? '222222' : '111111');
  await page.locator('#pfgo').click();
  await expect(page.locator('#pferr')).toContainText('Wrong code');
  await page.locator('#pfcode').fill(code);
  await page.locator('#pfgo').click();
  await expect(page.locator('#live')).toContainText(order.orderNo);
  await expect(page.locator('#live .steps4 .now')).toHaveText('Received');

  // From now on the bill and its PDF arrive by email too.
  const second = await makeOrder(owner, phone, 'Email Customer');
  const mail = await waitForEmail(request, email, new RegExp(second.orderNo));
  expect(mail.files).toEqual([{ name: `${second.orderNo}.pdf`, head: '%PDF-' }]);
  expect(mail.html).toContain(second.billUrl);
  expect(mail.html).toContain('Total');
  await expect.poll(async () => (await (await owner.get(`/api/orders/${second._id}`)).json()).messages.filter((m) => m.ok).map((m) => m.channel).sort().join()).toBe('email,whatsapp');
});

test('claiming someone else\'s number shows nothing until staff confirm it at the counter', async ({ page, browser, request, playwright, baseURL }) => {
  const owner = await ownerApi(playwright, baseURL);
  const phone = newPhone(), email = newEmail('claim');
  const order = await makeOrder(owner, phone, 'Real Owner');
  const ctx = await browser.newContext({ baseURL });
  const cust = await ctx.newPage();
  await emailLogin(cust, request, email);
  await cust.locator('#pfname').fill('Claimer');
  await cust.locator('#pfphone').fill(phone);
  await cust.locator('#pfgo').click();
  await expect(cust.locator('#pfcode')).toBeVisible();
  await cust.reload(); // never enters the code
  await expect(cust.locator('#pend')).toBeVisible();
  const seen = await (await cust.request.get('/api/my')).json();
  expect(seen.needsPhone).toBe(true);
  expect(JSON.stringify(seen)).not.toContain(order.orderNo);
  expect((await cust.request.post(`/api/my/orders/${order.orderNo}/deliver`, { data: { address: '1 Road' } })).status()).toBe(401);
  expect((await cust.request.post('/api/my/issues', { data: { topic: 'Other', message: 'x' } })).status()).toBe(401);

  // Staff see the request while billing. Not ticking it links nothing.
  await staffLogin(page);
  const bill = async (tick) => {
    await page.goto('/#/orders');
    await page.goto('/#/new');
    await page.locator('#cphone').fill(phone);
    await expect(page.locator('#claims')).toContainText(email);
    if (tick) await page.locator('[data-claim]').check();
    await page.locator('button.plus').first().click();
    await page.locator('#save').click();
    await expect(page).toHaveURL(/#\/order\/[a-f0-9]{24}/);
  };
  await bill(false);
  expect((await (await cust.request.get('/api/my')).json()).needsPhone).toBe(true);
  await bill(true);
  const now = await (await cust.request.get('/api/my')).json();
  expect(now.orders).toHaveLength(3);
  await ctx.close();
});

test('Continue with Google: an email staff wrote on the bill opens that customer\'s orders; unverified ones are refused', async ({ page, request, playwright, baseURL }) => {
  const owner = await ownerApi(playwright, baseURL);
  const phone = newPhone(), email = newEmail('google');
  const prices = await (await owner.get('/api/prices')).json();
  const order = await (await owner.post('/api/orders', { data: { customerName: 'Google Customer', customerPhone: phone, customerEmail: email.toUpperCase(), items: [{ code: String(prices[0]._id), qty: 1 }] } })).json();
  await request.get(`${FAKE}/_google?${new URLSearchParams({ email, name: 'Google Customer', verified: 'no' })}`);
  await page.goto('/my');
  await page.locator('#gbtn').click();
  await expect(page.locator('#emerr')).toContainText('Google sign-in did not finish');
  await request.get(`${FAKE}/_google?${new URLSearchParams({ email, name: 'Google Customer' })}`);
  await page.locator('#gbtn').click();
  await expect(page.locator('#live')).toContainText(order.orderNo);
  await page.locator('#out').click();
  await expect(page.locator('#gbtn')).toBeVisible();
  // A login link made for one browser does nothing in another.
  const other = await playwright.request.newContext({ baseURL });
  await other.get('/api/my/google/callback?code=x&state=y');
  expect((await other.get('/api/my')).status()).toBe(401);
});

test('home delivery is booked once, pickups can be cancelled, and deleting the account removes the login', async ({ page, request, playwright, baseURL }) => {
  const owner = await ownerApi(playwright, baseURL);
  const phone = newPhone(), email = newEmail('home');
  const order = await makeOrder(owner, phone, 'Home Customer');
  await owner.patch(`/api/customers/${phone}`, { data: { email } });
  await emailLogin(page, request, email);
  await page.locator(`[data-home="${order.orderNo}"]`).click();
  await page.locator('.home textarea').fill('7 Delivery Street, Thindal');
  await page.locator('.home button').click();
  await expect(page.locator('#live')).toContainText('Home delivery booked');
  const again = await Promise.all([1, 2].map(() => page.request.post(`/api/my/orders/${order.orderNo}/deliver`, { data: { address: '7 Delivery Street' } })));
  expect(again.map((r) => r.status())).toEqual([400, 400]);
  expect((await (await owner.get(`/api/orders/${order._id}`)).json()).jobs.filter((j) => j.type === 'delivery')).toHaveLength(1);

  await page.locator('#baddr').fill('7 Delivery Street, Thindal');
  await page.locator('#book button.primary').click();
  await expect(page.locator('#bookings')).toContainText(/J-\d{4}/);
  page.once('dialog', (d) => d.accept());
  await page.locator('[data-cancel]').click();
  await expect(page.locator('#bookings')).toHaveCount(0);

  page.once('dialog', (d) => d.accept());
  const [gone] = await Promise.all([page.waitForResponse(/\/api\/my\/delete$/), page.locator('#delacct').click()]);
  expect(`${gone.status()} ${await gone.text()}`).toBe('200 {"ok":true}');
  await expect(page.locator('main')).toContainText('Email me a code');
  expect((await page.request.get('/api/my')).status()).toBe(401);
  await emailLogin(page, request, newEmail('fresh'));
  await expect(page.locator('#pf')).toBeVisible();
});
