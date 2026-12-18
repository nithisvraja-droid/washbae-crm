// The counter loses internet in the middle of billing: the bill is kept on the phone and
// saved once when the connection comes back, however many times it syncs.
import { test, expect } from '@playwright/test';
import { newPhone, ownerApi, staffLogin } from './helpers.mjs';

test('a bill made with no internet syncs once when the connection returns', async ({ page, context, playwright, baseURL }) => {
  const phone = newPhone();
  await staffLogin(page);
  await page.goto('/#/new');
  await expect(page.locator('button.plus').first()).toBeVisible();

  await context.setOffline(true);
  await page.locator('#cphone').fill(phone);
  await page.locator('#cname').fill('Offline Tester');
  await page.locator('button.plus').first().click();
  await page.locator('#save').click();
  await expect(page).toHaveURL(/#\/queued/);

  const api = await ownerApi(playwright, baseURL);
  expect(await (await api.get(`/api/orders?q=${phone}`)).json()).toHaveLength(0);

  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(async () => (await (await api.get(`/api/orders?q=${phone}`)).json()).length, { timeout: 20_000 }).toBe(1);

  // The phone tries again (another online event, a reload): still one bill.
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.reload();
  await page.waitForTimeout(2000);
  const orders = await (await api.get(`/api/orders?q=${phone}`)).json();
  expect(orders).toHaveLength(1);
  expect(orders[0].customerName).toBe('Offline Tester');
});

test('the server refuses a second copy of the same bill', async ({ playwright, baseURL }) => {
  const api = await ownerApi(playwright, baseURL);
  const phone = newPhone();
  const prices = await (await api.get('/api/prices')).json();
  const body = { clientId: `dup-${phone}`, customerName: 'Twice', customerPhone: phone, items: [{ code: String(prices[0]._id), qty: 1 }] };
  const [a, b] = await Promise.all([api.post('/api/orders', { data: body }), api.post('/api/orders', { data: body })]);
  expect((await a.json()).orderNo).toBe((await b.json()).orderNo);
  expect(await (await api.get(`/api/orders?q=${phone}`)).json()).toHaveLength(1);
});
