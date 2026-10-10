# Courage Exchange v16 — Render publishing guide

## Important deployment choice
This package keeps the app's existing SQLite database code. It is **not** a PostgreSQL conversion. The `render.yaml` blueprint uses a 1 GB persistent disk mounted at `/var/data`, so it requires a paid Render web-service plan. This is the lowest-risk way to publish this SQLite-based code without rewriting its synchronous database calls. Do not connect it to `courage-exchange-db` yet; adding `pg` to package.json does not migrate the code.

## Before deploying
1. Keep your original project and database backup somewhere safe. Do not put `.env`, database files, SMTP credentials, session/encryption keys, or Paystack secret keys in a public repository.
2. Create a **private** GitHub repository and upload only the contents of this project folder. Do not upload `node_modules`, `.env`, or `data/*.db`. The included `.gitignore` excludes those files.
3. In Render, choose **New + → Blueprint**, connect the private GitHub repository, and deploy the `render.yaml` blueprint. Review the plan and disk charges before confirming. The disk is necessary for this SQLite deployment.
4. In the service's Environment settings, fill in the values marked as needing input: `APP_URL`, `OWNER_ADMIN_EMAIL`, `OWNER_ADMIN_PASSWORD`, `OWNER_ADMIN_PHONE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, and Paystack keys. Use your real HTTPS site URL for `APP_URL`. Keep the working Gmail App Password; never use your normal Gmail password.
5. For the first test, use Paystack **test** keys. Do not accept real customer payments until you have completed all payment tests and confirmed server-side payment verification.
6. Deploy and open `https://YOUR-RENDER-SERVICE.onrender.com/api/health`. A healthy service should return JSON with `ok: true`. Then test registration, email OTP, login, inventory, checkout, duplicate confirmation, purchase history, admin actions, and the 30-minute SOLD listing behavior.
7. Add your custom domain in Render's service settings, then follow Render's DNS instructions at the domain provider. Set `APP_URL` to the final HTTPS domain and redeploy.
8. Configure SMTP and send a real OTP test. Check spam/junk if it doesn't appear. Do not disable email verification as a workaround.
9. Switch to Paystack live keys only after test transactions, webhook/callback handling, order status, and purchase details have all been verified.

## Environment variables
Set these in Render's Environment page, not in source code: `APP_URL`, `SESSION_SECRET`, `ENCRYPTION_KEY`, `OWNER_ADMIN_EMAIL`, `OWNER_ADMIN_PASSWORD`, `OWNER_ADMIN_PHONE`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `PAYSTACK_PUBLIC_KEY`, `PAYSTACK_SECRET_KEY`, and `DATABASE_FILE=/var/data/courage-exchange.db`. The Blueprint creates random session/encryption values automatically. **Do not regenerate `ENCRYPTION_KEY` after encrypted data has been stored**, or that data may become unreadable. Back up this key securely.

## Database and migration notes
- The deployment creates a fresh SQLite database on the persistent disk. This ZIP does not include your local database, customer records, inventory, or orders.
- To transfer existing records, stop writes to the old site and use a deliberate, tested migration procedure. Never upload the live database to public GitHub.
- The Render PostgreSQL database named `courage-exchange-db` is not used by this package. PostgreSQL support requires a separate code migration of all database queries and transactions.
- A Render free PostgreSQL database can expire; check the current plan/expiry in your dashboard and export anything you need before expiry.

## Before selling
Confirm you own or have permission to sell all assets and code. Test on mobile and desktop. Provide truthful terms, privacy information, support contact, refund policy, and inventory rights. Remove demo accounts and test products. Give the buyer ownership of their hosting/domain and rotate all credentials at handover. Do not promise features or production security that have not been independently tested.
