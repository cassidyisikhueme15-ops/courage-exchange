# Courage Exchange v16 — deployment checklist

- [ ] Read `PUBLISH-ON-RENDER.md` before deployment.
- [ ] Keep `.env`, database files, SMTP credentials, session/encryption keys, and Paystack secret keys out of GitHub.
- [ ] Use a private GitHub repository.
- [ ] Deploy the included `render.yaml` Blueprint only after reviewing the paid service and persistent-disk cost.
- [ ] Confirm `DATABASE_FILE=/var/data/courage-exchange.db`.
- [ ] Set `APP_URL` to the actual HTTPS URL.
- [ ] Set strong owner admin credentials and verify admin access.
- [ ] Preserve the working Gmail SMTP configuration and test email OTP.
- [ ] Test Paystack using test keys first.
- [ ] Test registration, email OTP, login, search/currency filtering, inventory, duplicate confirmation, checkout, payment verification, purchase history, and admin actions.
- [ ] Confirm SOLD listings remain visible for 30 minutes and then disappear.
- [ ] Verify the health endpoint `/api/health`.
- [ ] Test persistence by deploying again and confirming the database records remain.
- [ ] Review Privacy Policy, Terms & Conditions, and refund policy against actual business practices.
- [ ] Before handover, transfer domain/hosting ownership as agreed and rotate credentials.

**This package uses SQLite with a Render persistent disk. It is not a PostgreSQL conversion.**
