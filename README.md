# LINK Point of Sale: setup

1. GitHub: create a new repository and upload everything inside this folder (keep the `api` folder).
2. Vercel: Add New > Project > import the repository > Deploy.
3. Vercel > Storage > create a **Blob** store with access set to **Private**, and connect it to the project.
4. Vercel > Settings > Environment Variables:

| Name | Value |
|---|---|
| LINK_PASSWORD | password for the LINK login (long and unique) |
| SIGNUP_CODE | code staff need to create an account |
| SESSION_SECRET | 40 or more random characters |
| BREVO_API_KEY | from Brevo |
| BREVO_SENDER_EMAIL | a sender address verified in Brevo |
| PAYSTACK_SECRET_KEY | start with the `sk_test_` key |

5. Paystack > Settings > API Keys & Webhooks > Webhook URL: `https://YOUR-SITE/api?a=webhook`
6. Redeploy, log in as `LINK`, and test an invoice and a QR payment to your own email.

A receipt is emailed automatically after online payment when a client email was entered. Receipts cannot be sent by hand. EFT payments do not trigger a receipt.
