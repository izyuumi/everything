# agents-email-intake

Cloudflare Email Worker for `agents@yumi.to`. Mail that passes the gate is posted as signed JSON to a webhook. Everything else is dropped silently (no bounce, so the allowlist is not revealed).

## Gate

1. Use only the first `Authentication-Results` header whose authserv-id is `mx.cloudflare.net`. Other copies are ignored.
2. Require `dmarc=pass` with `header.from` equal to the domain of the single parsed RFC 5322 `From` address.
3. Require the `From` address to match the `ALLOWLIST` secret (comma-separated, exact, case-insensitive).

The envelope sender is never used. Dropped mail logs one JSON line with a reason, the sender domain and a timestamp.

## Webhook

POST to `WEBHOOK_URL` with `Content-Type: application/json` and `X-Hub-Signature-256: sha256=<lowercase hex HMAC-SHA256 of the raw body, keyed by WEBHOOK_SECRET>`. The header name and prefix live in `src/config.ts`. One retry on a 5xx or network error. The body carries from, to, subject, date, message_id, text (HTML stripped, capped at 50 KB) and attachment names and sizes only.

## Secrets

`ALLOWLIST`, `WEBHOOK_URL` and `WEBHOOK_SECRET` are Worker secrets (`wrangler secret put`), declared in `wrangler.jsonc` and typed in `src/env.d.ts`. Never commit them. Traces stay off because fetch spans would record the webhook URL.

## Development

```
npm ci
npm test
npm run typecheck
```
