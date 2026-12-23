// Starting for real: clears the trial once, with the owner's PIN, and never again.
import { test, expect } from '@playwright/test';
import { newPhone, ownerApi, makeOrder, staffLogin } from './helpers.mjs';

test('go-live page clears the trial once and real bills start at WB-0001', async ({ page, playwright, baseURL }, info) => {
  test.skip(info.project.name !== 'desktop-chrome', 'It works only once');
  const owner = await ownerApi(playwright, baseURL);
  await makeOrder(owner, newPhone(), 'Trial Bill');
  const other = await ownerApi(playwright, baseURL, 'tiruppur');
  const kept = await makeOrder(other, newPhone(), 'Stays At Tiruppur');
  const prices = (await (await owner.get('/api/prices')).json()).length;
  const staff = await playwright.request.newContext({ baseURL });
  await staff.post('/api/login', { data: { pin: '1111' } });
  expect((await staff.post('/api/golive/start', { data: { confirm: 'START FRESH', pin: '1111' } })).status()).toBe(403);
  expect((await owner.post('/api/golive/start', { data: { confirm: 'START FRESH', pin: '1234' } })).status()).toBe(400);
  expect((await owner.post('/api/golive/start', { data: { confirm: 'yes', pin: '9999' } })).status()).toBe(400);
  expect((await (await owner.get('/api/orders?view=all')).json()).length).toBeGreaterThan(0);

  await staffLogin(page);
  await page.goto('/#/golive');
  await page.getByText('Clear the test data').click();
  await page.locator('#fconf').fill('start fresh');
  await page.locator('#fpin').fill('9999');
  await expect(page.locator('#fgo')).toBeDisabled(); // not before a copy is downloaded
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#freshBk').click()]);
  expect(dl.suggestedFilename()).toContain('washbae-backup');
  await page.locator('#fgo').click();
  await expect(page.getByRole('heading', { name: 'First two weeks' })).toBeVisible();

  expect(await (await owner.get('/api/orders?view=all')).json()).toHaveLength(0);
  expect((await (await owner.get('/api/prices')).json()).length).toBe(prices);
  expect((await makeOrder(owner, newPhone(), 'First Real')).orderNo).toBe('WB-0001');
  expect((await owner.post('/api/golive/start', { data: { confirm: 'START FRESH', pin: '9999' } })).status()).toBe(400);
  expect((await (await owner.get('/api/orders?view=all')).json())).toHaveLength(1);
  // The Tiruppur trial is untouched, its customers too; it can start for real later, and only once.
  expect((await (await other.get('/api/orders?view=all')).json()).map((o) => o.orderNo)).toContain(kept.orderNo);
  expect((await (await other.get(`/api/customers/lookup?phone=${kept.customerPhone}`)).json()).name).toBe('Stays At Tiruppur');
  expect((await other.post('/api/golive/start', { data: { confirm: 'START FRESH', pin: '9999' } })).ok()).toBeTruthy();
  expect(await (await other.get('/api/orders?view=all')).json()).toHaveLength(0);
  expect((await makeOrder(other, newPhone(), 'First Real')).orderNo).toBe('WT-0001');
  expect((await (await owner.get('/api/orders?view=all')).json())).toHaveLength(1);
  const v = await (await owner.get('/api/audit/verify')).json();
  expect(v.ok).toBe(true);
});
