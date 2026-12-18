import PDFDocument from 'pdfkit';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { rupees } from './bill.js';

const FONTS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fonts');
const PINK = '#9a5f08'; // Washbae golden-brown
const INK = '#1b1712';
const MUTED = '#6b6b73';
const dt = (d, opts) => new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', ...opts });
const day = (d) => dt(d, { day: 'numeric', month: 'short', year: 'numeric' });

/** Writes an A5 invoice for one order to a writable stream (the HTTP response). */
export function writeInvoicePdf(order, shop, out) {
  const doc = new PDFDocument({ size: 'A5', margin: 32, info: { Title: `${order.orderNo} · ${shop.shopName}` } });
  doc.registerFont('sans', path.join(FONTS, 'DejaVuSans.ttf'));
  doc.registerFont('bold', path.join(FONTS, 'DejaVuSans-Bold.ttf'));
  doc.registerFont('mono', path.join(FONTS, 'DejaVuSansMono.ttf'));
  doc.registerFont('monob', path.join(FONTS, 'DejaVuSansMono-Bold.ttf'));
  doc.pipe(out);

  const L = 32;
  const R = doc.page.width - 32;
  const W = R - L;
  const isTax = order.gstPaise > 0;

  // Header
  doc.rect(0, 0, doc.page.width, 6).fill(PINK);
  let nameX = L;
  let logoDone = false;
  if (shop.logo) {
    try { doc.image(shop.logo, L, 20, { fit: [150, 46], align: 'left', valign: 'top' }); logoDone = true; } catch { /* unreadable image: skip it */ }
  }
  if (logoDone) doc.y = 70;
  else doc.fillColor(INK).font('bold').fontSize(18).text(shop.shopName, nameX, 24, { width: W * 0.6 });
  doc.font('sans').fontSize(8).fillColor(MUTED);
  const contact = [shop.address, shop.phone && `Ph: ${shop.phone}`, order.gstin && `GSTIN: ${order.gstin}`, shop.hours && `Open ${shop.hours}`].filter(Boolean);
  if (contact.length) doc.text(contact.join('\n'), nameX, doc.y + 2, { width: W * 0.6 });
  const headBottom = doc.y;

  doc.font('monob').fontSize(9).fillColor(PINK).text(isTax ? 'TAX INVOICE' : 'BILL', L, 26, { width: W, align: 'right' });
  doc.font('monob').fontSize(14).fillColor(INK).text(order.orderNo, L, 40, { width: W, align: 'right' });
  doc.font('mono').fontSize(8).fillColor(MUTED)
    .text(`Date: ${day(order.createdAt)}`, L, 60, { width: W, align: 'right' })
    .text(order.status === 'cancelled' ? 'Status: CANCELLED' : `Ready by: ${day(order.dueDate)}`, { width: W, align: 'right' });

  let y = Math.max(headBottom, doc.y) + 14;
  doc.moveTo(L, y).lineTo(R, y).lineWidth(0.6).strokeColor('#dddde2').stroke();
  y += 10;
  doc.font('mono').fontSize(7.5).fillColor(MUTED).text('BILL TO', L, y);
  doc.font('bold').fontSize(11).fillColor(INK).text(order.customerName, L, y + 11);
  doc.font('mono').fontSize(9).fillColor(INK).text(`+91 ${order.customerPhone}`, L, y + 27);
  if (order.customerGstin) {
    doc.font('mono').fontSize(9).fillColor(INK).text(`GSTIN: ${order.customerGstin}`, L, y + 39);
    y += 12;
  }
  y += 48;

  // Items table
  const col = { n: L, item: L + 18, qty: L + W * 0.6, rate: L + W * 0.72, amt: R };
  doc.rect(L, y, W, 18).fill(INK);
  doc.font('monob').fontSize(7.5).fillColor('#ffffff');
  doc.text('#', col.n + 4, y + 5).text('ITEM', col.item, y + 5)
    .text('QTY', col.qty, y + 5, { width: 30, align: 'right' })
    .text('RATE', col.rate, y + 5, { width: 50, align: 'right' })
    .text('AMOUNT', col.amt - 70, y + 5, { width: 66, align: 'right' });
  y += 24;
  order.items.forEach((it, i) => {
    if (y > doc.page.height - 170) { doc.addPage(); y = 40; }
    doc.font('mono').fontSize(8.5).fillColor(MUTED).text(String(i + 1), col.n + 4, y);
    doc.font('sans').fontSize(9).fillColor(INK).text(it.name, col.item, y, { width: col.qty - col.item - 8 });
    const rowH = Math.max(14, doc.heightOfString(it.name, { width: col.qty - col.item - 8 }) + 4);
    doc.font('mono').fontSize(8.5)
      .text(String(it.qty), col.qty, y, { width: 30, align: 'right' })
      .text(rupees(it.unitPaise), col.rate, y, { width: 50, align: 'right' })
      .text(rupees(it.linePaise), col.amt - 70, y, { width: 66, align: 'right' });
    y += rowH;
    doc.moveTo(L, y - 3).lineTo(R, y - 3).lineWidth(0.4).strokeColor('#ececf0').stroke();
  });

  // Totals
  y += 6;
  const line = (label, value, opts = {}) => {
    doc.font(opts.bold ? 'monob' : 'mono').fontSize(opts.size || 9).fillColor(opts.color || INK);
    doc.text(label, R - 200, y, { width: 120, align: 'right' });
    doc.text(value, R - 76, y, { width: 72, align: 'right' });
    y += (opts.size || 9) + 6;
  };
  line('Gross', rupees(order.grossPaise ?? order.totalPaise));
  if (order.discountPaise > 0) line('Discount', `− ${rupees(order.discountPaise)}`);
  if (isTax) {
    line('Taxable value', rupees(order.taxablePaise));
    line(`CGST ${order.gstRate / 2}%`, rupees(order.cgstPaise));
    line(`SGST ${order.gstRate / 2}%`, rupees(order.sgstPaise));
  }
  doc.moveTo(R - 200, y).lineTo(R, y).lineWidth(0.8).strokeColor(INK).stroke();
  y += 6;
  line('TOTAL', rupees(order.totalPaise), { bold: true, size: 12 });
  line('Paid', rupees(order.paidPaise));
  line('Balance', rupees(order.balancePaise), { bold: true, color: order.balancePaise > 0 ? PINK : INK });

  // Payments
  if (order.payments?.length) {
    y += 6;
    doc.font('monob').fontSize(7.5).fillColor(MUTED).text('PAYMENTS', L, y);
    y += 12;
    for (const p of order.payments) {
      doc.font('mono').fontSize(8).fillColor(INK)
        .text(`${p.receiptNo || ''}  ${dt(p.at, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}  ${p.mode.toUpperCase()}`, L, y, { width: W - 80 })
        .text(rupees(p.amountPaise), R - 76, y, { width: 72, align: 'right' });
      y += 12;
    }
  }

  if (order.status === 'cancelled') {
    doc.save().rotate(-20, { origin: [doc.page.width / 2, 300] })
      .font('bold').fontSize(46).fillColor('#d9480f').opacity(0.18)
      .text('CANCELLED', 0, 280, { width: doc.page.width, align: 'center' }).restore();
  }

  // Footer
  const fy = doc.page.height - 78;
  doc.moveTo(L, fy).lineTo(R, fy).lineWidth(0.6).strokeColor('#dddde2').stroke();
  doc.font('sans').fontSize(8).fillColor(MUTED).text(shop.billFooter || '', L, fy + 8, { width: W, align: 'center' });
  doc.font('mono').fontSize(6.5).text('Computer-generated bill. No signature required.', L, fy + 26, { width: W, align: 'center' });
  doc.end();
}
