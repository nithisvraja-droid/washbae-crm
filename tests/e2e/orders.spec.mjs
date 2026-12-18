// Shop side to customer side: bill at the counter, move through every station, the customer
// follows it live on the bill link and gets WhatsApp updates at each milestone.
import { test, expect } from '@playwright/test';
import { newPhone, messages, waitForMessage, ownerApi, staffLogin } from './helpers.mjs';

test('bill → washing → drying → ironing → ready → delivered, tracked by the customer', async ({ page, request, playwright, baseURL }) => {
  const phone = newPhone();
  await staffLogin(page);

  // Bill at the counter through the real screen.
  await page.goto('/#/new');
  await page.locator('#cphone').fill(phone);
  await page.locator('#cname').fill('Tracking Tester');
  await page.locator('button.plus').first().click();
  await page.locator('button.plus').first().click();
  await page.locator('#save').click();
  await expect(page).toHaveURL(/#\/order\/[a-f0-9]{24}/);
  const id = page.url().match(/#\/order\/([a-f0-9]{24})/)[1];

  const api = await ownerApi(playwright, baseURL);
  const order = await (await api.get(`/api/orders/${id}`)).json();
  const billPath = new URL(order.billUrl).pathname;
  await waitForMessage(request, phone, 'wb_order_received');

  // The customer opens the bill link from WhatsApp.
  const customer = await page.context().browser().newPage();
  await customer.goto(billPath);
  await expect(customer.locator('.track li').first()).toHaveText(/Received/);

  for (const stage of ['washing', 'drying', 'ironing', 'packing']) {
    const r = await api.post(`/api/orders/${id}/stage`, { data: { stage } });
    expect(r.ok(), await r.text()).toBeTruthy();
  }
  await customer.reload();
  const track = customer.locator('.track');
  await expect(track).toContainText('Washing');
  await expect(track).toContainText('Drying');
  await expect(track).toContainText('Ironing');
  await expect(track.locator('li', { hasText: 'Packing' })).toContainText('now');
  await expect(track.locator('li.done', { hasText: 'Drying' })).toBeVisible();
  await expect(track.locator('li', { hasText: /^Ready/ })).not.toHaveClass(/done/);
  // "We started on your clothes" goes once, not at every station.
  await expect.poll(async () => (await messages(request, phone, 'wb_order_processing')).length).toBe(1);

  expect((await api.post(`/api/orders/${id}/stage`, { data: { stage: 'shelf', shelf: 'A1' } })).ok()).toBeTruthy();
  await waitForMessage(request, phone, 'wb_order_ready');
  await customer.reload();
  await expect(customer.locator('.track li.done', { hasText: /^Ready/ })).toBeVisible();
  await expect(customer.locator('.pill')).toContainText(/Ready/);

  expect((await api.post(`/api/orders/${id}/status`, { data: { status: 'delivered' } })).ok()).toBeTruthy();
  await customer.reload();
  await expect(customer.locator('.track li').last()).toHaveClass(/done/);
  await waitForMessage(request, phone, 'wb_feedback_request');

  // The order list in the staff app shows it as delivered.
  const list = await (await api.get(`/api/orders?view=delivered&q=${phone}`)).json();
  expect(list).toHaveLength(1);
  await customer.close();
});

test('an iron-only order does not show stations it never went through', async ({ playwright, baseURL, page }) => {
  const api = await ownerApi(playwright, baseURL);
  const phone = newPhone();
  const prices = await (await api.get('/api/prices')).json();
  const o = await (await api.post('/api/orders', { data: { customerName: 'Iron Only', customerPhone: phone, items: [{ code: String(prices[0]._id), qty: 1 }] } })).json();
  await api.post(`/api/orders/${o._id}/stage`, { data: { stage: 'ironing' } });
  await page.goto(new URL(o.billUrl).pathname);
  const track = page.locator('.track');
  await expect(track).toContainText('Ironing');
  await expect(track).not.toContainText('Washing');
  await expect(track).not.toContainText('Drying');
});
