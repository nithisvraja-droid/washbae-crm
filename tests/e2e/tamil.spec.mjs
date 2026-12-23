// Tamil: the customer picks it once and every page and WhatsApp message follows.
import { test, expect } from '@playwright/test';
import { newPhone, ownerApi, makeOrder, messages, waitForMessage, staffLogin } from './helpers.mjs';

const TAMIL = /[\u0B80-\u0BFF]/;

test('booking in Tamil: page, confirmation and WhatsApp are Tamil; the shop still reads the slot in English', async ({ page, request, playwright, baseURL }) => {
  const phone = newPhone();
  await page.goto('/book?branch=erode');
  await page.locator('#lang').click();
  await expect(page.getByRole('heading', { name: 'பிக்அப் பதிவு' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'ta');
  // A mistake is explained in Tamil too.
  await page.locator('#go').click();
  await expect(page.locator('#err')).toHaveText(TAMIL);
  await page.locator('#name').fill('Tamil Tester');
  await page.locator('#phone').fill(phone);
  await page.locator('#address').fill('Perundurai Road, Thindal');
  await page.locator('#go').click();
  await expect(page.locator('#ref')).toContainText(/பதிவு எண் J-\d{4}/);
  const m = await waitForMessage(request, phone, 'wb_pickup_confirmed');
  expect(m.lang).toBe('ta');
  expect(m.params[2]).toMatch(TAMIL);
  const owner = await ownerApi(playwright, baseURL);
  const job = (await (await owner.get('/api/jobs?view=open')).json()).find((j) => j.customerPhone === phone);
  expect(job.slot).toMatch(/^[\x20-\x7E–]+$/);
  expect(decodeURIComponent(job.waOnTheWay)).toMatch(TAMIL);
  // The next page remembers the language.
  await page.goto('/my');
  await expect(page.getByRole('heading', { name: 'என் ஆர்டர்கள்' })).toBeVisible();
});

test('language chosen at the counter: Tamil bill page and messages, switchable by the customer', async ({ page, browser, request, playwright, baseURL }) => {
  const owner = await ownerApi(playwright, baseURL);
  const phone = newPhone();
  await staffLogin(page);
  await page.goto('/#/new');
  await page.locator('#cphone').fill(phone);
  await page.locator('#cname').fill('Counter Tamil');
  await page.locator('#blang button[data-v="ta"]').click();
  await page.locator('button.plus').first().click();
  await page.locator('#save').click();
  await expect(page).toHaveURL(/#\/order\/[a-f0-9]{24}/);
  const id = page.url().match(/#\/order\/([a-f0-9]{24})/)[1];
  expect((await waitForMessage(request, phone, 'wb_order_received')).lang).toBe('ta');
  const order = await (await owner.get(`/api/orders/${id}`)).json();
  expect(decodeURIComponent(order.waBill)).toContain('வணக்கம்');

  const customer = await (await browser.newContext()).newPage(); // the customer's own phone: no cookies
  const bill = new URL(order.billUrl).href;
  await customer.goto(bill);
  await expect(customer.locator('.track')).toContainText('பெறப்பட்டது');
  await expect(customer.locator('.line.bal')).toContainText('மீதி');
  await customer.locator('a.lang').click();
  await expect(customer.locator('.track')).toContainText('Received');
  // Their messages switch as well.
  await owner.post(`/api/orders/${id}/stage`, { data: { stage: 'shelf', shelf: 'A1' } });
  expect((await waitForMessage(request, phone, 'wb_order_ready')).lang).toBe('en');
  await customer.context().close();
});

test('customers who never chose stay in English', async ({ request, playwright, baseURL }) => {
  const owner = await ownerApi(playwright, baseURL);
  const phone = newPhone();
  await makeOrder(owner, phone, 'English Default');
  await waitForMessage(request, phone, 'wb_order_received');
  expect((await messages(request, phone)).every((m) => m.lang === 'en')).toBe(true);
});
