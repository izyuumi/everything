export const E_RECIPIENT_NOT_ALLOWED = "E_RECIPIENT_NOT_ALLOWED";

export function parseRecipientAllowlist(raw: string | undefined) {
  return (raw ?? "").toLowerCase().split(",").map(value => value.trim()).filter(Boolean);
}

export function allowlistRejects(
  message: { to: string[]; cc?: string[]; bcc?: string[] },
  raw: string | undefined,
) {
  const list = parseRecipientAllowlist(raw);
  const addresses = [...message.to, ...(message.cc ?? []), ...(message.bcc ?? [])];
  if (list.length === 0 || addresses.some(address => !list.includes(address))) {
    return E_RECIPIENT_NOT_ALLOWED;
  }
  return null;
}
