// Two branches, one app: Erode and Tiruppur keep their own bills, numbers, prices and cash, and nobody can reach the other's by accident.
import { test, expect } from '@playwright/test';
import { newPhone, ownerApi, makeOrder, staffLogin, waitForMessage } from './helpers.mjs';

const newPin = () => String(20000000 + Math.floor(Math.random() * 70000000));
const at = (branch) => ({ headers: { 'X-Branch': branch } });

test('staff open only their own branch, and cannot see or change the other one', async ({ page, playwright, baseURL }) => {
  const erode = await ownerApi(playwright, baseURL), tiruppur = await ownerApi(playwright, baseURL, 'tiruppur');
  const pin = newPin();
  const made = await tiruppur.post('/api/staff', { data: { name: `Tiruppur Counter ${pin}`, pin, branch: 'tiruppur' } });
  expect(made.ok(), await made.text()).toBeTruthy();
  const here = await makeOrder(tiruppur, newPhone(), 'Tiruppur Customer');
  const there = await makeOrder(erode, newPhone(), 'Erode Customer');
  expect(here.orderNo).toMatch(/^WT-\d{4}$/);
  expect(there.orderNo).toMatch(/^WB-\d{4}$/);

  // On the login page: no branch chosen, then the wrong one, then the right one.
  await page.goto('/#/login');
  await page.locator('#pin').fill(pin);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.locator('#err')).toContainText('Choose your branch');
  await page.locator('#lbr').getByRole('button', { name: 'Erode' }).click();
  await page.locator('#pin').fill(pin);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.locator('#err')).toContainText('Your PIN is for the Tiruppur branch');
  await page.locator('#lbr').getByRole('button', { name: 'Tiruppur' }).click();
  await page.locator('#pin').fill(pin);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/#\/new/);
  await expect(page.locator('#brsel')).toBeDisabled();
  await expect(page.locator('#brsel')).toHaveValue('tiruppur');
  await page.goto('/#/orders');
  await page.locator('#q').fill('Customer');
  await expect(page.locator('#list')).toContainText(here.orderNo);
  await expect(page.locator('#list')).not.toContainText('WB-');
  await page.goto(`/#/order/${there._id}`);
  await expect(page.locator('#view')).toContainText('This belongs to the Erode branch');

  // Straight at the server: the same answer, whatever the browser claims.
  const staff = await playwright.request.newContext({ baseURL });
  expect((await staff.post('/api/login', { data: { pin, branch: 'tiruppur' } })).ok()).toBeTruthy();
  expect((await staff.get(`/api/orders/${there._id}`)).status()).toBe(403);
  expect((await staff.post(`/api/orders/${there._id}/payments`, { data: { amount: '1', mode: 'cash' } })).status()).toBe(403);
  expect((await staff.get('/api/orders?view=all', at('erode'))).status()).toBe(403);
  expect((await staff.post('/api/orders', { ...at('erode'), data: {} })).status()).toBe(403);
  expect((await staff.post('/api/branch', { data: { branch: 'erode' } })).status()).toBe(400);
  expect((await staff.get('/api/orders?view=all', at('all'))).status()).toBe(403);
  const nos = (await (await staff.get('/api/orders?view=all')).json()).map((o) => o.orderNo);
  expect(nos).toContain(here.orderNo);
  expect(nos.every((n) => n.startsWith('WT-'))).toBe(true);
  // Erode staff cannot log in at Tiruppur either.
  expect((await staff.post('/api/login', { data: { pin: '1111', branch: 'tiruppur' } })).status()).toBe(403);
});

test('the owner switches branches, sees both side by side, and a scanned bill opens its own branch', async ({ page, playwright, baseURL }) => {
  const erode = await ownerApi(playwright, baseURL), tiruppur = await ownerApi(playwright, baseURL, 'tiruppur');
  const a = await makeOrder(erode, newPhone(), 'Side Erode'), b = await makeOrder(tiruppur, newPhone(), 'Side Tiruppur');
  await staffLogin(page);
  await expect(page.locator('#brcmp')).toHaveCount(0);
  await page.locator('#brsel').selectOption('all');
  await expect(page.locator('#brcmp')).toContainText('Tiruppur');
  await page.goto('/#/orders');
  await page.locator('#q').fill('Side ');
  await expect(page.locator('#list')).toContainText(a.orderNo);
  await expect(page.locator('#list')).toContainText(b.orderNo);
  // A new bill needs one branch.
  await page.goto('/#/new');
  await page.locator('.brpick').getByRole('button', { name: 'Erode' }).click();
  await expect(page.locator('#cphone')).toBeVisible();
  await expect(page.locator('#brsel')).toHaveValue('erode');
  // Opening a Tiruppur bill (a scanned tag, a link) while on Erode moves the screen there.
  await page.goto(`/#/order/${b._id}`);
  await expect(page.locator('#view')).toContainText(b.orderNo);
  await expect(page.locator('#brsel')).toHaveValue('tiruppur');

  const both = await ownerApi(playwright, baseURL, 'all');
  expect((await erode.get(`/api/orders/${b._id}`)).status()).toBe(409);
  const prices = await (await tiruppur.get('/api/prices')).json();
  const body = { customerName: 'No Branch', customerPhone: newPhone(), items: [{ code: String(prices[0]._id), qty: 1 }] };
  const refused = await both.post('/api/orders', { data: body });
  expect(refused.status()).toBe(400);
  expect((await refused.json()).error).toContain('Choose Erode or Tiruppur first');
  // Money taken with both on screen is still numbered and counted where the bill belongs.
  const paid = await (await both.post(`/api/orders/${b._id}/payments`, { data: { amount: '1', mode: 'cash' } })).json();
  expect(paid.payments.at(-1).receiptNo).toMatch(/^TR-\d{4}$/);
  const d = await (await both.get('/api/dashboard')).json();
  expect(d.branches.map((x) => x.name)).toEqual(['Erode', 'Tiruppur']);
  expect(d.today.bills).toBe(d.branches[0].bills + d.branches[1].bills);
  expect(d.today.billedPaise).toBe(d.branches[0].billedPaise + d.branches[1].billedPaise);
  const v = await (await both.get('/api/audit/verify')).json();
  expect(v.ok).toBe(true);
});

test('prices, address and the cash count are separate for each branch', async ({ playwright, baseURL, request }) => {
  const erode = await ownerApi(playwright, baseURL), tiruppur = await ownerApi(playwright, baseURL, 'tiruppur');
  const [pe, pt] = await Promise.all([erode, tiruppur].map(async (x) => (await x.get('/api/prices?all=1')).json()));
  const mine = pt[0], twin = pe.find((p) => p.name === mine.name && p.group === mine.group);
  expect(twin._id).not.toBe(mine._id);
  expect((await tiruppur.patch(`/api/prices/${mine._id}`, { data: { price: String(twin.pricePaise / 100 + 7) } })).ok()).toBeTruthy();
  expect((await erode.patch(`/api/prices/${mine._id}`, { data: { price: '1' } })).status()).toBe(409);
  const shown = async (b) => (await (await request.get(`/api/public/prices?branch=${b}`)).json()).find((p) => p.name === mine.name && p.group === mine.group).pricePaise;
  expect(await shown('tiruppur')).toBe(twin.pricePaise + 700);
  expect(await shown('erode')).toBe(twin.pricePaise);
  expect((await tiruppur.post('/api/prices/copy', { data: { from: 'erode' } })).ok()).toBeTruthy();
  expect(await shown('tiruppur')).toBe(twin.pricePaise);

  const before = await (await erode.get('/api/settings')).json();
  const set = await (await tiruppur.patch('/api/settings', { data: { address: '5 Avinashi Road, Tiruppur', phone: '9000000002', upiId: 'tiruppur@upi' } })).json();
  expect(set).toMatchObject({ address: '5 Avinashi Road, Tiruppur', upiId: 'tiruppur@upi', branchName: 'Tiruppur' });
  const after = await (await erode.get('/api/settings')).json();
  expect([after.address, after.phone, after.upiId]).toEqual([before.address, before.phone, before.upiId]);
  const order = await makeOrder(tiruppur, newPhone(), 'Bill Address');
  const html = await (await request.get(new URL(order.billUrl).pathname)).text();
  expect(html).toContain('5 Avinashi Road, Tiruppur');
  expect(html).toMatch(/upi:\/\/pay\?pa=tiruppur(@|%40)upi/);
  const pdf = await request.get(`${new URL(order.billUrl).pathname}/pdf`);
  expect(pdf.ok()).toBeTruthy();

  // The same day can be counted once in each drawer, on a day long past so other tests are not affected.
  const day = `2025-${String(1 + Math.floor(Math.random() * 12)).padStart(2, '0')}-${String(1 + Math.floor(Math.random() * 28)).padStart(2, '0')}`;
  const count = (x) => x.post('/api/cash-close', { data: { day, counted: '0' } });
  expect((await count(erode)).ok()).toBeTruthy();
  expect((await count(tiruppur)).ok()).toBeTruthy();
  expect((await count(tiruppur)).status()).toBe(400);
});

test('a customer books at Tiruppur and sees the orders of both branches in one account', async ({ page, request, playwright, baseURL }) => {
  const erode = await ownerApi(playwright, baseURL), tiruppur = await ownerApi(playwright, baseURL, 'tiruppur');
  const phone = newPhone();
  await page.goto('/book');
  await page.locator('#name').fill('Two Branches');
  await page.locator('#phone').fill(phone);
  await page.locator('#address').fill('8 Kumaran Road, Tiruppur');
  await page.locator('#go').click();
  await expect(page.locator('#err')).toContainText('choose a branch');
  await page.locator('#branch').getByRole('button', { name: 'Tiruppur' }).click();
  await page.locator('#go').click();
  await expect(page.locator('#ref')).toContainText(/TJ-\d{4}/);
  const jobsOf = async (x) => { const r = await (await x.get('/api/jobs?view=open')).json(); return (Array.isArray(r) ? r : r.jobs).filter((j) => j.customerPhone === phone); };
  expect(await jobsOf(tiruppur)).toHaveLength(1);
  expect(await jobsOf(erode)).toHaveLength(0);

  const t = await makeOrder(tiruppur, phone, 'Two Branches'), e = await makeOrder(erode, phone, 'Two Branches');
  await page.goto('/my');
  await page.locator('#phone').fill(phone);
  await page.locator('#go').click();
  await expect(page.locator('#code')).toBeVisible();
  await page.locator('#code').fill((await waitForMessage(request, phone, 'wb_login_code')).params[0]);
  await page.locator('#go').click();
  await expect(page.locator(`[data-no="${t.orderNo}"]`)).toContainText('Tiruppur');
  await expect(page.locator(`[data-no="${e.orderNo}"]`)).toContainText('Erode');
  await expect(page.locator('#bookings')).toContainText('Tiruppur');
  // Home delivery of the Tiruppur bill becomes a job for the Tiruppur driver.
  await page.locator(`[data-home="${t.orderNo}"]`).click();
  await page.locator('.home textarea').fill('8 Kumaran Road, Tiruppur');
  await page.locator('.home button').click();
  await expect(page.locator('#live')).toContainText('Home delivery booked');
  const found = (await jobsOf(tiruppur)).find((j) => j.type === 'delivery');
  expect(found.jobNo).toMatch(/^TJ-/);
});

test('each branch goes live on its own', async ({ playwright, baseURL }) => {
  const tiruppur = await ownerApi(playwright, baseURL, 'tiruppur');
  const g = await (await tiruppur.get('/api/golive')).json();
  expect(g).toMatchObject({ branchName: 'Tiruppur', firstBill: 'WT-0001' });
});

test('leaving a page while it is still loading does not freeze the buttons', async ({ page }) => {
  await staffLogin(page);
  await expect(page.locator('#brsel')).toHaveValue('erode');
  // The owner changes branch, and opens another page before the dashboard has arrived.
  await page.route('**/api/dashboard*', async (r) => { await new Promise((x) => setTimeout(x, 1500)); await r.continue().catch(() => {}); });
  await page.goto('/#/dashboard');
  const slow = page.waitForRequest((r) => r.url().includes('/api/dashboard') && r.headers()['x-branch'] === 'tiruppur');
  await page.locator('#brsel').selectOption('tiruppur');
  await slow;
  await page.goto('/#/orders');
  await expect(page.locator('#q')).toBeVisible();
  const back = page.waitForRequest((r) => r.url().includes('/api/orders') && r.headers()['x-branch'] === 'erode');
  await page.locator('#brsel').selectOption('erode');
  await back;
  await expect(page.locator('#brsel')).toHaveValue('erode');
});
