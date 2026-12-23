// Garment photos: taken while billing, kept safe through a dropped connection, seen by the customer
// on their own bill only, and next to a complaint when one comes in.
import { test, expect } from '@playwright/test';
import { newPhone, ownerApi, makeOrder, staffLogin } from './helpers.mjs';

// A real picture, drawn by the browser, so shrinking is tested too.
const picture = async (page, w = 2400, h = 1800) => Buffer.from(await page.evaluate(([W, H]) => {
  const c = Object.assign(document.createElement('canvas'), { width: W, height: H });
  const g = c.getContext('2d');
  for (let i = 0; i < 300; i++) { g.fillStyle = `hsl(${i * 37 % 360} 60% 60%)`; g.fillRect((i * 97) % W, (i * 61) % H, 220, 160); }
  return c.toDataURL('image/png').split(',')[1];
}, [w, h]), 'base64');

async function snap(page, button) {
  const buffer = await picture(page);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button.click()]);
  await chooser.setFiles({ name: 'shirt.png', mimeType: 'image/png', buffer });
}
async function fillBill(page, phone, name) {
  await page.goto('/#/new');
  await page.locator('#cphone').fill(phone);
  await page.locator('#cname').fill(name);
  await page.locator('button.plus').first().click();
}

test('photo taken while billing shows on the bill, the customer page and the complaint', async ({ page, playwright, baseURL }) => {
  const owner = await ownerApi(playwright, baseURL);
  const phone = newPhone();
  await staffLogin(page);
  await fillBill(page, phone, 'Photo Tester');
  await snap(page, page.locator('#phadd'));
  await page.locator('[data-pn="0"]').fill('Ink stain on the pocket');
  await page.locator('#save').click();
  await expect(page).toHaveURL(/#\/order\/[a-f0-9]{24}/);
  await expect(page.locator('#ophotos img')).toHaveCount(1, { timeout: 15_000 });
  await expect(page.locator('#ophotos')).toContainText('Ink stain on the pocket');

  const id = page.url().match(/#\/order\/([a-f0-9]{24})/)[1];
  const order = await (await owner.get(`/api/orders/${id}`)).json();
  expect(order.photos).toHaveLength(1);
  expect(order.photos[0].size).toBeLessThan(350 * 1024);
  const img = await owner.get(`/api/photos/${order.photos[0]._id}`);
  expect(img.headers()['content-type']).toBe('image/jpeg');

  // The customer sees it with their own link; another bill's link, or no login, does not open it.
  const bill = new URL(order.billUrl).pathname;
  const guest = await playwright.request.newContext({ baseURL });
  expect((await guest.get(`${bill}/photo/${order.photos[0]._id}`)).status()).toBe(200);
  const other = await makeOrder(owner, newPhone(), 'Someone Else');
  expect((await guest.get(`${new URL(other.billUrl).pathname}/photo/${order.photos[0]._id}`)).status()).toBe(404);
  expect((await guest.get(`/api/photos/${order.photos[0]._id}`)).status()).toBe(401);
  await page.goto(bill);
  await expect(page.locator('.photos')).toContainText('Ink stain on the pocket');

  // A complaint shows the photo beside it, and keeps it for longer.
  await guest.post(`${bill}/issue`, { form: { topic: 'Damage or stain', message: 'There is ink on my shirt' } });
  const issue = (await (await owner.get('/api/issues')).json()).find((i) => i.orderNo === order.orderNo);
  expect(issue.photos).toHaveLength(1);
  const kept = (await (await owner.get(`/api/orders/${id}`)).json()).photos[0];
  expect(new Date(kept.expiresAt) - Date.now()).toBeGreaterThan(85 * 86400000);
});

test('no internet: the bill and its photo wait on the phone and both arrive once', async ({ page, context, playwright, baseURL }) => {
  const owner = await ownerApi(playwright, baseURL);
  const phone = newPhone();
  await staffLogin(page);
  await page.goto('/#/new');
  await expect(page.locator('button.plus').first()).toBeVisible();
  await context.setOffline(true);
  await page.locator('#cphone').fill(phone);
  await page.locator('#cname').fill('Offline Photo');
  await page.locator('button.plus').first().click();
  await snap(page, page.locator('#phadd'));
  await expect(page.locator('#photos img')).toHaveCount(1);
  await page.locator('#save').click();
  await expect(page).toHaveURL(/#\/queued/);
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  const find = async () => { const [o] = await (await owner.get(`/api/orders?q=${phone}`)).json(); return o ? (await (await owner.get(`/api/orders/${o._id}`)).json()).photos.length : 0; };
  await expect.poll(find, { timeout: 25_000 }).toBe(1);
  await page.reload();
  await page.waitForTimeout(1500);
  expect(await find()).toBe(1);
});

test('counter staff can add photos but only the owner can delete them; sending one twice stores it once', async ({ playwright, baseURL, page }) => {
  const owner = await ownerApi(playwright, baseURL);
  const order = await makeOrder(owner, newPhone(), 'Photo Rules');
  await page.goto('/book');
  const image = await page.evaluate(() => { const c = Object.assign(document.createElement('canvas'), { width: 60, height: 60 }); c.getContext('2d').fillRect(0, 0, 40, 40); return c.toDataURL('image/jpeg'); });
  const staff = await playwright.request.newContext({ baseURL });
  await staff.post('/api/login', { data: { pin: '1111' } });
  const data = { key: `photo-${order._id}`, image, note: 'Missing button' };
  expect((await staff.post(`/api/orders/${order._id}/photos`, { data })).status()).toBe(201);
  const again = await (await staff.post(`/api/orders/${order._id}/photos`, { data })).json();
  expect(again.photos).toHaveLength(1);
  expect((await staff.post(`/api/orders/${order._id}/photos`, { data: { key: 'notaphoto1', image: 'data:image/jpeg;base64,aGVsbG8=' } })).status()).toBe(400);
  expect((await staff.delete(`/api/photos/${again.photos[0]._id}`)).status()).toBe(403);
  expect((await owner.delete(`/api/photos/${again.photos[0]._id}`)).ok()).toBeTruthy();
  await expect.poll(async () => (await (await owner.get(`/api/audit?ref=${order.orderNo}`)).json()).rows.some((r) => r.action === 'Garment photo deleted' && r.summary.includes('Missing button'))).toBe(true);
  expect((await (await owner.get('/api/audit/verify')).json()).ok).toBe(true);
});
