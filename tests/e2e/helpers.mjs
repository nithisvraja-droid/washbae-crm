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

/** An API client logged in as the owner, looking at one branch ('erode', 'tiruppur') or 'all'. */
export async function ownerApi(playwright, baseURL, branch = 'erode') {
  const api = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { 'X-Branch': branch } });
  const r = await api.post('/api/login', { data: { pin: '9999' } });
  expect(r.ok()).toBeTruthy();
  return api;
}

/** Logs the browser in as the owner through the real login screen. */
export async function staffLogin(page, pin = '9999', branch = 'Erode') {
  await page.goto('/#/login');
  await page.locator('#lbr').getByRole('button', { name: branch, exact: true }).click();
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

export const newEmail = (who = 'customer') => `${who}.${Date.now().toString(36)}${(seq++).toString(36)}@example.com`;
/** Waits for an email the app sent (through the fake Brevo). */
export async function waitForEmail(request, to, match) {
  let found;
  await expect.poll(async () => { found = (await (await request.get(`${FAKE}/_emails?to=${encodeURIComponent(to)}`)).json()).filter((m) => match.test(m.subject)).at(-1); return Boolean(found); }, { timeout: 15_000 }).toBe(true);
  return found;
}
/** Logs the page in as a customer with an emailed code. */
export async function emailLogin(page, request, email) {
  await page.goto('/my');
  await page.locator('#em').fill(email);
  await page.locator('#emgo').click();
  await expect(page.locator('#emcode')).toBeVisible();
  const code = (await waitForEmail(request, email, /login code/)).subject.match(/\d{6}/)[0];
  await page.locator('#emcode').fill(code);
  await page.locator('#emgo').click();
}
