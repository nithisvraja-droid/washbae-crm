import { expect } from '@playwright/test';

export const FAKE = 'http://127.0.0.1:4900';
let seq = 0;
/** A fresh 10-digit mobile number for each test, so tests never see each other's orders. */
export const newPhone = () => `9${String(Date.now()).slice(-7)}${String(seq++ % 100).padStart(2, '0')}`;

/** WhatsApp messages the app sent to this number (through the fake WhatsApp API). */
export async function messages(request, phone, template) {
  const r = await request.get(`${FAKE}/_messages?to=91${phone}`);
  const all = await r.json();
  return template ? all.filter((m) => m.template === template) : all;
}
export async function waitForMessage(request, phone, template) {
  let found;
  await expect.poll(async () => { found = (await messages(request, phone, template)).at(-1); return Boolean(found); }, { timeout: 15_000 }).toBe(true);
  return found;
}

/** An API client logged in as the owner. */
export async function ownerApi(playwright, baseURL) {
  const api = await playwright.request.newContext({ baseURL });
  const r = await api.post('/api/login', { data: { pin: '9999' } });
  expect(r.ok()).toBeTruthy();
  return api;
}

/** Logs the browser in as the owner through the real login screen. */
export async function staffLogin(page, pin = '9999') {
  await page.goto('/#/login');
  await page.locator('#pin').fill(pin);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/#\/(dashboard|new)/);
}

/** Makes a bill through the API (used where the test is about what happens after billing). */
export async function makeOrder(api, phone, name = 'E2E Customer') {
  const prices = await (await api.get('/api/prices')).json();
  const item = prices[0];
  const r = await api.post('/api/orders', { data: { customerName: name, customerPhone: phone, items: [{ code: String(item._id), qty: 2 }] } });
  expect(r.ok(), await r.text()).toBeTruthy();
  return r.json();
}
