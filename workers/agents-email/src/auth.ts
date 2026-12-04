import { addressParser } from "postal-mime";
import { TRUSTED_AUTHSERV_ID } from "./config";

type HeadersList = { key: string; value: string }[];
type Result = { method: string; result: string; properties: Map<string, string> };

export function parseAuthenticationResults(value: string) {
  const parts: string[] = [];
  let part = "";
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (const char of value) {
    if (escaped) {
      if (!depth) part += char;
      escaped = false;
    } else if ((depth || quoted) && char === "\\") {
      escaped = true;
      if (!depth) part += char;
    } else if (!quoted && char === "(") {
      if (!depth) part += " ";
      depth++;
    } else if (depth) {
      if (char === ")") depth--;
    } else if (!quoted && char === ";") {
      parts.push(part.trim());
      part = "";
    } else {
      if (char === '"') quoted = !quoted;
      part += char;
    }
  }
  parts.push(part.trim());
  const authservId = (parts.shift() ?? "").replace(/\s+\d+$/, "").toLowerCase();
  const entries: Result[] = [];
  if (quoted || depth || escaped) return { authservId, entries };

  for (const section of parts) {
    if (!section || section.toLowerCase() === "none") continue;
    const method = /^([\w-]+)(?:\/\d+)?\s*=\s*([\w-]+)/.exec(section);
    if (!method) return { authservId, entries: [] };
    const properties = new Map<string, string>();
    const pair = /\s+([\w.-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s"]+))/gy;
    pair.lastIndex = method[0].length;
    while (pair.lastIndex < section.length) {
      const match = pair.exec(section);
      if (!match) return { authservId, entries: [] };
      const key = match[1]!.toLowerCase();
      if (properties.has(key)) return { authservId, entries: [] };
      properties.set(key, match[2]?.replace(/\\(.)/g, "$1") ?? match[3]!);
    }
    entries.push({ method: method[1]!.toLowerCase(), result: method[2]!.toLowerCase(), properties });
  }
  return { authservId, entries };
}

export function pickCloudflareResults(headers: HeadersList) {
  for (const { key, value } of headers) {
    if (key.toLowerCase() !== "authentication-results") continue;
    const results = parseAuthenticationResults(value);
    if (results.authservId === TRUSTED_AUTHSERV_ID) return results;
  }
  return null;
}

export function dmarcAlignedDomain(results: ReturnType<typeof parseAuthenticationResults>) {
  const matches = results.entries.filter(entry => entry.method === "dmarc");
  const entry = matches[0];
  if (matches.length !== 1 || entry?.result !== "pass") return null;
  const from = entry.properties.get("header.from") ?? "";
  return from.slice(from.lastIndexOf("@") + 1).toLowerCase() || null;
}

export function parseSingleFrom(headers: HeadersList) {
  const fields = headers.filter(({ key }) => key.toLowerCase() === "from");
  if (fields.length !== 1) return null;
  const entries = addressParser(fields[0]!.value);
  const address = entries[0]?.address?.toLowerCase();
  if (entries.length !== 1 || !address) return null;
  const [local, domain, extra] = address.split("@");
  if (!local || !domain || extra !== undefined || /\s/.test(domain)) return null;
  return { address, domain };
}

export function parseAllowlist(raw: string) {
  return raw.toLowerCase().split(",").map(value => value.trim()).filter(Boolean);
}

export function isAllowlisted(address: string, list: string[]) {
  return list.includes(address.toLowerCase());
}

export function evaluateGate(headers: HeadersList, allowlistRaw: string) {
  const results = pickCloudflareResults(headers);
  const from = parseSingleFrom(headers);
  const drop = (reason: string) => ({ ok: false as const, reason, domain: from?.domain ?? "unknown" });
  if (!results) return drop("no_trusted_auth_results");
  const aligned = dmarcAlignedDomain(results);
  if (!aligned) return drop("dmarc_not_pass");
  if (!from) return drop("bad_from");
  if (aligned !== from.domain) return drop("dmarc_misaligned");
  if (!isAllowlisted(from.address, parseAllowlist(allowlistRaw))) return drop("not_allowlisted");
  return { ok: true as const, ...from };
}
