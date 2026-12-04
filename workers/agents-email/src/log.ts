function safeDomain(domain: string) {
  return domain.replace(/[^\w.-]/g, "?").slice(0, 253);
}

function emit(fields: Record<string, string | number>) {
  console.log(JSON.stringify({ ...fields, ts: new Date().toISOString() }));
}

export function logDrop(reason: string, domain: string) {
  emit({ event: "drop", reason, domain: safeDomain(domain) });
}

export function logAccept(domain: string, status: number, attempts: number) {
  emit({ event: "accept", domain: safeDomain(domain), status, attempts });
}

export function logWebhookFailure(domain: string, status: number, attempts: number) {
  emit({ event: "webhook_failed", domain: safeDomain(domain), status, attempts });
}
