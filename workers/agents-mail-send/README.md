# agents-mail-send

Authenticated Worker endpoint that sends mail with a required plain-text part and an optional HTML part from `agents@mail.yumi.to` through Cloudflare Email Sending. It exists so the agents can answer after the owner has approved one specific message. It never reacts to inbound mail: it has no `email()` handler, and the `agents-email-intake` Worker has no send binding.

## Rules enforced in code

- `from` must be `agents@mail.yumi.to`. The `send_email` binding repeats this with `allowed_sender_addresses`.
- A dry run is the default. Mail is sent only when the body has `"dry_run": false`; any other value is rejected.
- Recipients: 1 to 5 plain addresses, none on `mail.yumi.to`. Optional `cc` and `bcc` use the same rules.
- Every `to`, `cc` and `bcc` address must be on `RECIPIENT_ALLOWLIST`. Otherwise the Worker returns HTTP 403 with `E_RECIPIENT_NOT_ALLOWED` and does not send, including when only some addresses are allowed. An empty or missing list rejects everything.
- Bearer token in the `Authorization` header, compared in constant time. The Worker secret is `SEND_TOKEN` (at least 32 characters).
- Logs hold event names, error codes and the provider message id only, never addresses, subjects, bodies or the token.

## Request

`POST /send` with JSON:

```
{
  "from": "agents@mail.yumi.to",
  "to": ["person@example.com"],
  "subject": "One line",
  "text": "Plain body",
  "html": "<p>Rich body</p>",
  "in_reply_to": "<id@host>",
  "references": "<older@host> <id@host>",
  "dry_run": true
}
```

`html` is an optional string alongside the required `text`. HTML must contain non-whitespace content, fit within 150 KiB (153,600 UTF-8 bytes), and omit cite blockquotes such as `<blockquote type="cite">`. A dry run includes `html` in `message` when supplied.

`in_reply_to` is optional and sets both `In-Reply-To` and `References`; `references` adds earlier ids and needs `in_reply_to`. A dry run returns `{ok, dry_run: true, message}` and sends nothing. A send returns `{ok, dry_run: false, message_id}`.

## Box wrapper

`bin/agents-mail-send.sh --to ADDR --subject TEXT --body-file FILE [--in-reply-to ID] [--dry-run|--send]` reads the token from `/home/box/agent-data/secrets/agents-mail-send.token` (mode 600). It defaults to a dry run.

## Recipient allowlist

`RECIPIENT_ALLOWLIST` is a Wrangler var in `wrangler.jsonc` (not a secret): a comma-separated list of exact addresses. Matching is case-insensitive. Domain wildcards are not allowed.

To change who can be emailed, edit `vars.RECIPIENT_ALLOWLIST` in `wrangler.jsonc` and run `wrangler deploy`. Do not put the list in a Worker secret unless you want it harder to edit.

## Setup

DNS comes from `wrangler email sending enable mail.yumi.to` (`cf-bounce` MX, SPF, DKIM, and `_dmarc` on `mail.yumi.to`). Set the secret with `wrangler secret put SEND_TOKEN`, then `wrangler deploy`.

## Development

```
npm ci
npm test
npm run typecheck
```
