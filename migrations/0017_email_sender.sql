-- Per-job sender address (for example payment@billing.aryuki.com for Billing receipts). NULL = the default EMAIL_FROM.
ALTER TABLE email_jobs ADD COLUMN sender_email TEXT;
