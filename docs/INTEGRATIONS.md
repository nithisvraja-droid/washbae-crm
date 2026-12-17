# Switching on WhatsApp automation, login codes and online payments

Everything is already built. **The easy way:** log in as owner → **More → Connect WhatsApp & payments**.
That page has the same steps, boxes to paste each key, test buttons, a one-tap **Create message templates**
button (no typing templates in Meta) and a **Make webhook secret** button for Razorpay. No Render, no code.

Advanced alternative: put the keys in **Render → washbae → Environment** (or the linked Environment Group);
Render values take priority over keys saved in the app. After saving, Render restarts the app
and **More → Shop settings → Automation & payments** shows ON.

Never paste these keys into chat or into the code. They only go into Render.

---

## 1. Online payments: Razorpay (start in Test mode, go live after KYC)

1. Sign up at razorpay.com with the shop's details. Test mode works immediately; Live mode needs KYC
   (PAN, bank account, business proof) and usually takes a few working days.
2. Dashboard → Account & Settings → **API Keys** → Generate. Add to Render:
   - `RAZORPAY_KEY_ID` (starts `rzp_test_` or `rzp_live_`)
   - `RAZORPAY_KEY_SECRET`
3. Dashboard → **Webhooks** → Add webhook:
   - URL: `https://washbae.onrender.com/api/razorpay/webhook`
   - Secret: make up a long random string and add the same value to Render as `RAZORPAY_WEBHOOK_SECRET`
   - Event: **payment_link.paid**
4. Test: open any unpaid bill link → **Pay online** → use Razorpay's test UPI/card details → the bill shows
   "Payment received" and a receipt (mode ONLINE) appears on the order.
5. To go live, swap the two keys for the `rzp_live_` ones and add the webhook again in Live mode.

Cost: Razorpay's standard fee per successful payment (about 2% on most methods, check their pricing page).
No monthly fee.

---

## 2. Automatic WhatsApp messages and login codes: WhatsApp Cloud API (Meta)

You need a phone number that is **not** already used on the WhatsApp app (a new SIM is easiest).

1. Go to business.facebook.com → create a Business portfolio for Washbae.
2. developers.facebook.com → My Apps → Create app → type **Business** → add the **WhatsApp** product.
3. WhatsApp → API Setup → **Add phone number** → verify the new number by SMS/call, set the display name "Washbae".
4. Business settings → Users → **System users** → add one (Admin) → **Generate token** for your app with
   permissions `whatsapp_business_messaging` and `whatsapp_business_management`, expiry **Never**.
5. Add to Render:
   - `WA_TOKEN` = that permanent token
   - `WA_PHONE_ID` = the **Phone number ID** shown on API Setup (not the phone number itself)
6. Add a payment method in WhatsApp Manager (Meta charges per message; utility and login messages are cheap,
   check Meta's India rate card).
7. Create these **message templates** in WhatsApp Manager → Message templates. Use exactly these names,
   language **English**, category **Utility** (except the login code). Copy the text exactly; `{{1}}` etc.
   are filled in by the app. Meta usually approves utility templates within minutes to a day.

| Name | Category | Text |
|---|---|---|
| `wb_order_received` | Utility | Hi {{1}}, we have received your order {{2}}. Total: {{3}}. Ready by {{4}}. Track and pay here: {{5}} |
| `wb_order_processing` | Utility | Hi {{1}}, your order {{2}} is now in {{3}}. We will tell you when it is ready. |
| `wb_order_ready` | Utility | Hi {{1}}, your order {{2}} is ready. Balance to pay: {{3}}. Bill: {{4}} |
| `wb_out_for_delivery` | Utility | Hi {{1}}, your order {{2}} is out for delivery with {{3}} and will reach you soon. |
| `wb_payment_receipt` | Utility | Hi {{1}}, we received {{2}} for order {{3}}. Receipt: {{4}}. Balance: {{5}}. Thank you! |
| `wb_payment_reminder` | Utility | Hi {{1}}, a balance of {{2}} is pending for your orders {{3}}. Pay here: {{4}} |
| `wb_feedback_request` | Utility | Hi {{1}}, your order {{2}} has been delivered. Could you rate us? It takes 10 seconds: {{3}} |
| `wb_pickup_confirmed` | Utility | Hi {{1}}, your pickup {{2}} is booked for {{3}}. We will message you before we arrive. |
| `wb_order_delayed` | Utility | Hi {{1}}, sorry, your order {{2}} is taking a little longer than planned. We will message you as soon as it is ready. |
| `wb_shop_alert` | Utility | Washbae alert: new {{1}} {{2}} from {{3}} ({{4}}). {{5}} |
| `wb_login_code` | **Authentication** | (Meta writes the text.) Choose "Copy code" button. |

Meta asks for an example value for each `{{n}}`; use things like `Asha`, `WB-0012`, `₹240`, `Sat, 19 Dec`,
`https://washbae.onrender.com/b/example`.

When the WhatsApp keys are in, these go out on their own:

| When | Message |
|---|---|
| Bill saved | order received + tracking link |
| First station (washing etc.) | in process |
| Put on shelf / marked ready | ready + balance |
| Delivery task assigned | out for delivery, with the staff member's name |
| Any payment (cash, UPI, card, online) | receipt |
| Delivered | rating request |
| Customer books a pickup | pickup confirmed |
| New booking, bill or online payment | alert to the shop's **Alert numbers** (Shop settings) |
| Owner taps **Dues → Send automatic reminders** | payment reminder (once a day at most per customer) |

The owner can switch automatic messages off in Shop settings. Every message is listed there with Sent/Failed.
If a template is not approved yet, that message shows **Failed** with Meta's reason; nothing else breaks.

---

## 3. Login codes for customers (OTP)

- With the WhatsApp keys above and the `wb_login_code` template approved, customers at `/my` get a 6-digit code
  on WhatsApp. New customers can sign up the same way.
- Optional SMS backup (used if WhatsApp fails, or on its own): MSG91.
  1. Sign up at msg91.com, complete **DLT registration** (required by TRAI for SMS in India; needs the business
     PAN/GST and takes a few days), and create an **OTP template** with the variable `##OTP##`.
  2. Add to Render: `MSG91_AUTH_KEY` and `MSG91_OTP_TEMPLATE_ID`.
- Once codes are switched on, the old "mobile + bill number" login is turned off automatically.
- Codes expire after 10 minutes, allow 5 tries, and a number can request at most 5 codes an hour.
