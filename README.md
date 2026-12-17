# Washbae — Shop Starter

A small billing app for Washbae laundry. Staff create a bill in seconds, send it on WhatsApp, take cash or UPI payments and mark orders ready or delivered. The owner sees today's billing, collection, pending money and late orders.

Built with Node.js, Express and MongoDB, with a plain-JavaScript front end (no build step). Runs on Render with a MongoDB Atlas database.

## Screens

| Screen | Who | What it does |
| --- | --- | --- |
| Quick bill | Staff, owner | Customer name + phone, tap items, total updates live, optional advance, save |
| Orders | Staff, owner | Search; filter by in shop, ready, unpaid, delivered |
| Order | Staff, owner | Bill, WhatsApp send, payments, Mark ready (sends "ready" message), Mark delivered |
| Dashboard | Owner | Billed today, cash/UPI in, pending money, ready, due today, late, last 7 days |
| Price list | Owner | Change prices and days, hide items, add items |
| Bill page `/b/<link>` | Customer | The link sent on WhatsApp; shows the bill and a UPI pay button |

## Environment variables

| Name | Required | Example |
| --- | --- | --- |
| `MONGODB_URI` | yes | Atlas connection string (`mongodb+srv://…/washbae`) |
| `STAFF_PIN` | yes | PIN staff use to log in |
| `OWNER_PIN` | yes | Different PIN that also opens the dashboard and price list |
| `SHOP_UPI_ID` | no | `washbae@okaxis` — shows "Pay by UPI" on bills |
| `SHOP_PHONE` | no | Printed on the bill |
| `SHOP_ADDRESS` | no | Printed on the bill |
| `NODE_ENV` | yes on Render | `production` |

Changing a PIN logs everyone out.

## Run locally

```bash
npm install
MONGODB_URI="mongodb://127.0.0.1:27017/washbae" npm run dev   # PINs default to 1111 (staff) / 9999 (owner) outside production
npm test                                                       # unit tests for prices, dates, phone numbers, WhatsApp and UPI links
```

## Notes

- Money is stored in paise (integers), so totals never have rounding errors.
- Prices are always taken from the server's price list, never from the phone.
- Payments are checked against the balance in one database step, so a double tap can't overpay.
- Order numbers come from an atomic counter: WB-0001, WB-0002…
- The sample price list in `server/prices.js` is loaded only into an empty database; after that, edit prices in the app.
