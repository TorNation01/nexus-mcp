# email

Send via SMTP (`nodemailer`), read via IMAP (`imapflow`). Either transport block is optional — only configured ones expose tools.

## Tools

- `email.send` — SMTP send.
- `email.list_inbox` — List recent messages by UID.
- `email.read_email` — Fetch one message by UID.
- `email.search` — Filter by subject/from/since.
- `email.health` — Verify both connections.

## Config

```yaml
smtp:
  host: smtp.example.com
  port: 587
  secure: false
  user: nathan@example.com
  pass: ${SMTP_PASS}
  from: 'Nexus <nathan@example.com>'
imap:
  host: imap.example.com
  port: 993
  secure: true
  user: nathan@example.com
  pass: ${IMAP_PASS}
  mailbox: INBOX
```

Leave `smtp:` or `imap:` out entirely to disable that side.
