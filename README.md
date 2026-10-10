# Courage Exchange v12

A production-oriented digital marketplace for Email and Service inventory.

## v12 updates

- Removed the business-template disclaimer from Privacy Policy and Terms & Conditions pages.
- Appearance now has a true live preview. Website name, tagline and colors update before Save is clicked.
- Marketplace search bar for listing name, country and type.
- Currency filter in the marketplace.
- Purchased listings remain visible as `SOLD` for 30 minutes, then are automatically removed.
- Duplicate-cart warning with `Proceed` and `Remove duplicate` options.
- Proceed opens a second confirmation with `I am sure` and `Not sure`.
- Purchased order details remain visible in My Purchases after payment confirmation.
- Admin Overview with customer, inventory, sold-recently, paid-order and revenue statistics.
- Admin customer enable/disable controls.
- Admin audit log endpoint.
- Courage Exchange Assistant restricted to Courage Exchange topics only. It does not use OpenAI billing.
- Gmail SMTP / email OTP configuration is unchanged.

## Run locally

```bash
npm install
npm start
```

Open `http://localhost:3000`.

## Email OTP

Gmail SMTP remains:

```env
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_USER=yourgmail@gmail.com
SMTP_PASS=your_google_app_password
SMTP_FROM=yourgmail@gmail.com
```

Use a Google App Password, not the normal Gmail password.

## Production

Set:

```env
NODE_ENV=production
APP_URL=https://your-domain.example
```

Keep `OPENAI` or other unrelated API keys out of this project unless you intentionally add an external service. The built-in Courage Exchange Assistant is a restricted FAQ-style assistant and does not require AI billing.

## Payment

Configure Paystack server-side before accepting real payments. Use test keys during testing.

## Important marketplace behavior

A successful server-side payment marks the purchased listing as SOLD. It remains visible as SOLD for 30 minutes so other customers can see that it was purchased, then the cleanup job removes it automatically.

Duplicate confirmation is deliberately conservative: a marketplace listing represents one unique digital account. Confirming a duplicate warning collapses repeated copies of that same listing to one copy before payment rather than charging a customer twice for one account.

## v15 Local Courage Exchange Assistant
The floating Courage Exchange Assistant is local and rule-based. It does **not** use OpenAI, so no OpenAI API key or OpenAI billing is required for the assistant. It can answer Courage Exchange-only questions, perform basic arithmetic, and perform simple approximate currency conversions using built-in rates. Currency results are explicitly labeled approximate and are not live exchange-rate quotes.

The assistant bubble can be dragged around the screen and remembers its position in the browser.

## v15 request protection
OTP, login, registration, cart, checkout, and assistant endpoints now return a clear rate-limit message and `Retry-After` value instead of a generic failure when requests are made too quickly.
