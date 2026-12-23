// Printing straight to a receipt printer. The browser's Bluetooth and USB are replaced by stand-ins that keep the bytes.
import { test, expect } from '@playwright/test';
import { newPhone, ownerApi, makeOrder, staffLogin } from './helpers.mjs';

const text = (bytes) => bytes.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : b === 10 ? '\n' : '')).join('');
const cuts = (bytes) => bytes.reduce((n, b, i) => n + (b === 0x1d && bytes[i + 1] === 0x56 ? 1 : 0), 0);

for (const kind of ['ble', 'usb']) {
  test(`a bill and its garment tags print over ${kind === 'ble' ? 'Bluetooth' : 'USB'}`, async ({ page, playwright, baseURL }) => {
    await page.addInitScript(() => {
      window.paper = [];
      const take = (d) => { window.paper.push(...new Uint8Array(d.buffer ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) : d)); };
      const ch = { properties: { write: false, writeWithoutResponse: true }, writeValueWithoutResponse: async (d) => { if (d.byteLength > 20) throw new Error('too long'); take(d); } };
      const gatt = { connected: false, connect: async () => { gatt.connected = true; return { getPrimaryServices: async () => [{ getCharacteristics: async () => [ch] }], disconnect() {} }; } };
      Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { requestDevice: async () => ({ gatt }) } });
      const itf = { interfaceNumber: 0, alternates: [{ interfaceClass: 7, endpoints: [{ direction: 'out', endpointNumber: 2 }] }] };
      const usb = { opened: false, configurations: [{ interfaces: [itf] }], configuration: { interfaces: [itf] }, open: async () => { usb.opened = true; }, claimInterface: async () => {}, transferOut: async (n, d) => take(d) };
      Object.defineProperty(navigator, 'usb', { configurable: true, value: { requestDevice: async () => usb, getDevices: async () => [usb] } });
    });
    const owner = await ownerApi(playwright, baseURL);
    const order = await makeOrder(owner, newPhone(), 'Printer Tester'); // 2 pieces
    await staffLogin(page);
    await page.goto('/#/settings');
    await page.locator('#pm').selectOption(kind);
    await page.locator('#pcop button[data-v="2"]').click();
    await page.locator('#pconn').click();
    await expect(page.getByText('Printer connected')).toBeVisible();

    await page.evaluate((id) => { window.paper.length = 0; location.hash = `#/order/${id}`; }, order._id);
    await page.locator('#prt').click();
    await expect.poll(async () => cuts(await page.evaluate(() => window.paper))).toBe(2);
    const bill = text(await page.evaluate(() => window.paper));
    for (const part of [order.orderNo, 'Printer Tester', 'TOTAL', 'Pieces', 'Customer copy', 'Shop copy', order.billUrl]) expect(bill).toContain(part);

    await page.evaluate(() => { window.paper.length = 0; });
    await page.locator('#ptags').click();
    await expect.poll(async () => cuts(await page.evaluate(() => window.paper))).toBe(2);
    const tags = text(await page.evaluate(() => window.paper));
    expect(tags).toContain('Piece 1 of 2');
    expect(tags).toContain('Piece 2 of 2');
  });
}
