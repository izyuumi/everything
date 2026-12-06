import { bearerToken, tokenMatches } from "./auth";
import { allowlistRejects, E_RECIPIENT_NOT_ALLOWED } from "./allowlist";
import { compose } from "./compose";
import { MAX_REQUEST_BYTES } from "./config";

function reply(status: number, body: Record<string, unknown>, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });
}

function log(fields: Record<string, string | number | boolean>) {
  console.log(JSON.stringify({ ...fields, ts: new Date().toISOString() }));
}

export default {
  async fetch(request: Request, env: Env) {
    if (new URL(request.url).pathname !== "/send") return reply(404, { ok: false, error: "not_found" });
    if (request.method !== "POST") return reply(405, { ok: false, error: "method_not_allowed" }, { allow: "POST" });
    if (!(await tokenMatches(bearerToken(request), env.SEND_TOKEN))) {
      log({ event: "unauthorized" });
      return reply(401, { ok: false, error: "unauthorized" });
    }
    const raw = await request.text();
    if (raw.length > MAX_REQUEST_BYTES) return reply(413, { ok: false, error: "request_too_large" });
    let input: unknown;
    try {
      input = JSON.parse(raw);
    } catch {
      return reply(400, { ok: false, error: "body must be valid JSON" });
    }
    const composed = compose(input);
    if (!composed.ok) {
      log({ event: "rejected" });
      return reply(400, { ok: false, error: composed.error });
    }
    if (allowlistRejects(composed.message, env.RECIPIENT_ALLOWLIST)) {
      log({ event: "rejected", code: E_RECIPIENT_NOT_ALLOWED });
      return reply(403, {
        ok: false,
        error: E_RECIPIENT_NOT_ALLOWED,
        message: "every to, cc and bcc address must be on the recipient allowlist",
      });
    }
    if (composed.dryRun) {
      log({ event: "dry_run" });
      return reply(200, { ok: true, dry_run: true, message: composed.message });
    }
    try {
      const result = await env.EMAIL.send(composed.message);
      log({ event: "sent", message_id: result.messageId });
      return reply(200, { ok: true, dry_run: false, message_id: result.messageId });
    } catch (error) {
      const code = error instanceof Error && "code" in error ? String(error.code) : "unknown";
      log({ event: "send_failed", code });
      return reply(code === "unknown" ? 400 : 502, { ok: false, error: "send_failed", code });
    }
  },
} satisfies ExportedHandler<Env>;
