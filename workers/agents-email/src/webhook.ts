import type { Email } from "postal-mime";
import { MAX_TEXT_BYTES, SIGNATURE_HEADER, WEBHOOK_TIMEOUT_MS } from "./config";
import { hmacSha256Hex, signatureHeaderValue } from "./sign";
import { capText, htmlToText } from "./text";

export function buildPayload(parsedEmail: Email, verifiedFrom: string, envelopeTo: string) {
  const { text, truncated } = capText(parsedEmail.text ?? htmlToText(parsedEmail.html ?? ""), MAX_TEXT_BYTES);
  return {
    from: verifiedFrom,
    to: envelopeTo,
    subject: parsedEmail.subject ?? "",
    date: parsedEmail.date ?? null,
    message_id: parsedEmail.messageId ?? null,
    text,
    text_truncated: truncated,
    attachments: parsedEmail.attachments.map(({ filename, content, encoding }) => ({
      name: Array.from(filename || "unnamed").slice(0, 255).join(""),
      size: typeof content !== "string" ? content.byteLength :
        encoding === "base64" ? atob(content).length : new TextEncoder().encode(content).byteLength,
    })),
  };
}

export async function postSigned(env: Env, bodyString: string, fetchImpl = fetch) {
  const signature = signatureHeaderValue(await hmacSha256Hex(env.WEBHOOK_SECRET, bodyString));
  for (let attempts = 1; ; attempts++) {
    let status = 0;
    try {
      const response = await fetchImpl(env.WEBHOOK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", [SIGNATURE_HEADER]: signature },
        body: bodyString,
        redirect: "manual",
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      });
      status = response.status;
      if (status < 500 || status >= 600) return { ok: response.ok, status, attempts };
    } catch {
      status = 0;
    }
    if (attempts === 2) return { ok: false, status, attempts };
  }
}
