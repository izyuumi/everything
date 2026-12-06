#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'USAGE'
Usage: agents-mail-send.sh --to ADDR [--to ADDR ...] --subject TEXT --body-file FILE [--in-reply-to '<id@host>'] [--references '<id@host> ...'] [--dry-run | --send]
Dry run is the default and sends nothing. A real send needs --send. From is always agents@mail.yumi.to.
A recipient not on the allowlist is refused with HTTP 403 and error E_RECIPIENT_NOT_ALLOWED, and nothing is sent.
Other errors include 401 unauthorized, 400 validation, 413 request too large, and 502 send_failed.
Environment: AGENTS_MAIL_SEND_URL (endpoint), AGENTS_MAIL_SEND_TOKEN_FILE (bearer token file, mode 600)
USAGE
}

url=${AGENTS_MAIL_SEND_URL:-https://agents-mail-send.yumi-f4f.workers.dev/send}
token_file=${AGENTS_MAIL_SEND_TOKEN_FILE:-/home/box/agent-data/secrets/agents-mail-send.token}
mode=dry
subject=""
body_file=""
in_reply_to=""
references=""
tos=()

while [ $# -gt 0 ]; do
  case "$1" in
    --to) tos+=("${2:?--to needs a value}"); shift 2 ;;
    --subject) subject=${2:?--subject needs a value}; shift 2 ;;
    --body-file) body_file=${2:?--body-file needs a value}; shift 2 ;;
    --in-reply-to) in_reply_to=${2:?--in-reply-to needs a value}; shift 2 ;;
    --references) references=${2:?--references needs a value}; shift 2 ;;
    --dry-run) [ "$mode" = send ] && { echo "choose --dry-run or --send, not both" >&2; exit 2; }; mode=dry; seen_dry=1; shift ;;
    --send) [ "${seen_dry:-0}" = 1 ] && { echo "choose --dry-run or --send, not both" >&2; exit 2; }; mode=send; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

[ ${#tos[@]} -gt 0 ] && [ -n "$subject" ] && [ -n "$body_file" ] || { usage >&2; exit 2; }
[ -r "$body_file" ] || { echo "body file not readable: $body_file" >&2; exit 2; }
[ -r "$token_file" ] || { echo "token file not readable: $token_file" >&2; exit 2; }
perm=$(stat -c %a "$token_file" 2>/dev/null || stat -f %Lp "$token_file")
[ "$perm" = 600 ] || { echo "token file must be mode 600 (is $perm)" >&2; exit 2; }

payload=$(mktemp)
response=$(mktemp)
trap 'rm -f "$payload" "$response"' EXIT
chmod 600 "$payload" "$response"

python3 - "$mode" "$subject" "$body_file" "$in_reply_to" "$references" "${tos[@]}" >"$payload" <<'PY'
import json, sys
mode, subject, body_file, in_reply_to, references, *tos = sys.argv[1:]
data = {
    "from": "agents@mail.yumi.to",
    "to": tos,
    "subject": subject,
    "text": open(body_file, encoding="utf-8").read(),
    "dry_run": mode != "send",
}
if in_reply_to:
    data["in_reply_to"] = in_reply_to
if references:
    data["references"] = references
print(json.dumps(data))
PY

[ "$mode" = send ] && echo "SENDING a real email from agents@mail.yumi.to" >&2
status=$(printf 'header = "Authorization: Bearer %s"\n' "$(tr -d '\n\r' <"$token_file")" |
  curl -sS -K - -X POST -H 'Content-Type: application/json' --data-binary @"$payload" \
    -o "$response" -w '%{http_code}' "$url")
cat "$response"
echo
echo "HTTP $status" >&2
[ "$status" = 200 ]
