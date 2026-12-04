import PostalMime from "postal-mime";
import { evaluateGate } from "./auth";
import { MAX_RAW_BYTES } from "./config";
import { logAccept, logDrop, logWebhookFailure } from "./log";
import { buildPayload, postSigned } from "./webhook";

export default {
  async email(message: Pick<ForwardableEmailMessage, "to" | "raw" | "rawSize">, env: Env) {
    if (message.rawSize > MAX_RAW_BYTES) return logDrop("too_large", "unknown");
    let parsed;
    try {
      parsed = await PostalMime.parse(await new Response(message.raw).arrayBuffer());
    } catch {
      return logDrop("parse_error", "unknown");
    }
    const gate = evaluateGate(parsed.headers, env.ALLOWLIST);
    if (!gate.ok) return logDrop(gate.reason, gate.domain);
    const body = JSON.stringify(buildPayload(parsed, gate.address, message.to));
    try {
      const { ok, status, attempts } = await postSigned(env, body);
      if (ok) logAccept(gate.domain, status, attempts);
      else logWebhookFailure(gate.domain, status, attempts);
    } catch {
      logWebhookFailure(gate.domain, 0, 0);
    }
  },
} satisfies ExportedHandler<Env>;
