// Customer side: booking a pickup (with double taps and retries), logging in with a WhatsApp code.
import { test, expect } from '@playwright/test';
import { newPhone, messages, waitForMessage } from './helpers.mjs';

test('booking a pickup: a double tap and a retry still make one booking', async ({ page, request }) => {
  const phone = newPhone();
  await page.goto('/book');
  await page.locator('#branch').getByRole('button', { name: 'Erode' }).click();
  await page.locator('#name').fill('Booking Tester');
  await page.locator('#phone').fill(phone);
  await page.locator('#address').fill('12 Test Street, Thindal');
  await page.locator('#go').dblclick();
  await expect(page.locator('#ref')).toContainText(/J-\d{4}/);
  const jobNo = (await page.locator('#ref').textContent()).match(/J-\d{4}/)[0];

  // The same customer books again from another tab a minute later: they get the booking they already have.
  const again = await request.post('/api/public/book', { data: { name: 'Booking Tester', phone, address: '12 Test Street', slot: 'Today, 3 – 6 pm', clientId: `retry-${phone}` } });
  expect(again.status()).toBe(200);
  expect(await again.json()).toMatchObject({ jobNo, duplicate: true });

  // Two copies of one request arriving together (bad network, phone resends) are saved once.
  const other = newPhone();
  const body = { name: 'Race Tester', phone: other, address: '1 Race Road', slot: 'Today, 3 – 6 pm', clientId: `race-${other}` };
  const [a, b] = await Promise.all([request.post('/api/public/book', { data: body }), request.post('/api/public/book', { data: body })]);
  expect((await a.json()).jobNo).toBe((await b.json()).jobNo);

  // The customer was told once, not twice.
  await waitForMessage(request, phone, 'wb_pickup_confirmed');
  await page.waitForTimeout(1000);
  expect(await messages(request, phone, 'wb_pickup_confirmed')).toHaveLength(1);
});

test('customer logs in with the WhatsApp code and books from their account', async ({ page, request }) => {
  const phone = newPhone();
  await page.goto('/my');
  await page.locator('#phone').fill(phone);
  await page.locator('#go').click();
  await expect(page.locator('#code')).toBeVisible();
  const msg = await waitForMessage(request, phone, 'wb_login_code');
  const code = msg.params[0];
  expect(code).toMatch(/^\d{6}$/);

  // A wrong code is refused first.
  await page.locator('#code').fill(code === '111111' ? '222222' : '111111');
  await page.locator('#go').click();
  await expect(page.locator('#err')).toContainText(/Wrong code/);

  await page.locator('#code').fill(code);
  await page.locator('#go').click();
  await expect(page.getByRole('heading', { name: /^hi/i })).toBeVisible();
  await page.locator('#bname').fill('Account Tester');

  const addr = page.locator('#baddr');
  if (await addr.isVisible()) await addr.fill('5 Account Street, Erode');
  await page.locator('#bbr').getByRole('button', { name: 'Erode' }).click();
  const book = page.locator('#book button.primary');
  await book.dblclick();
  await expect(page.getByText(/Pickup J-\d{4}/).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: /hi Account/i })).toBeVisible();
  await expect.poll(async () => (await messages(request, phone, 'wb_pickup_confirmed')).length).toBe(1);
});
