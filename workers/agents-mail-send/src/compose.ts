import {
  ALLOWED_FROM, MAX_HTML_BYTES, MAX_RECIPIENTS, MAX_REFERENCES, MAX_REFERENCES_CHARS, MAX_SUBJECT_CHARS, MAX_TEXT_BYTES, SENDER_DOMAIN,
} from "./config";

export type Composed = {
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  text: string;
  html?: string;
  headers?: Record<string, string>;
};

export type Compose = { ok: true; dryRun: boolean; message: Composed } | { ok: false; error: string };

const LABEL = "[a-z0-9](?:[a-z0-9-]*[a-z0-9])?";
const ADDRESS = new RegExp(`^[^\\s@<>",;:()\\\\]+@${LABEL}(?:\\.${LABEL})+$`);
const MESSAGE_ID = /^<[^<>\s@]+@[^<>\s@]+>$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

const fail = (error: string): Compose => ({ ok: false, error });

function recipients(value: unknown, name: string, required: boolean) {
  if (value === undefined) {
    return required ? `${name} must be an address or a non-empty list of addresses` : [];
  }
  const list = typeof value === "string" ? [value] : value;
  if (!Array.isArray(list)) return `${name} must be an address or a list of addresses`;
  if (required && list.length === 0) return `${name} must be an address or a non-empty list of addresses`;
  if (list.length > MAX_RECIPIENTS) return `${name} may hold at most ${MAX_RECIPIENTS} addresses`;
  const out: string[] = [];
  for (const item of list) {
    const address = typeof item === "string" ? item.trim().toLowerCase() : "";
    if (!ADDRESS.test(address) || address.length > 254) return `${name} holds an invalid address`;
    const domain = address.slice(address.lastIndexOf("@") + 1);
    if (domain === SENDER_DOMAIN || domain.endsWith(`.${SENDER_DOMAIN}`)) return `${name} may not be on ${SENDER_DOMAIN}`;
    if (!out.includes(address)) out.push(address);
  }
  return out;
}

function messageIds(value: unknown, name: string) {
  if (typeof value !== "string") return `${name} must be a string`;
  const ids = value.trim().split(/\s+/).filter(Boolean);
  if (ids.length === 0 || ids.length > MAX_REFERENCES) return `${name} must hold 1 to ${MAX_REFERENCES} message ids`;
  if (!ids.every(id => MESSAGE_ID.test(id))) return `${name} must be message ids in <id@host> form`;
  return ids;
}

export function compose(input: unknown): Compose {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return fail("body must be a JSON object");
  const body = input as Record<string, unknown>;
  if (body.dry_run !== undefined && typeof body.dry_run !== "boolean") return fail("dry_run must be true or false");
  const dryRun = body.dry_run !== false;

  const from = typeof body.from === "string" ? body.from.trim().toLowerCase() : "";
  if (from !== ALLOWED_FROM) return fail(`from must be ${ALLOWED_FROM}`);

  const to = recipients(body.to, "to", true);
  if (typeof to === "string") return fail(to);
  const cc = recipients(body.cc, "cc", false);
  if (typeof cc === "string") return fail(cc);
  const bcc = recipients(body.bcc, "bcc", false);
  if (typeof bcc === "string") return fail(bcc);

  const subject = typeof body.subject === "string" ? body.subject.trim() : "";
  if (!subject || subject.length > MAX_SUBJECT_CHARS || CONTROL.test(subject)) {
    return fail(`subject must be 1 to ${MAX_SUBJECT_CHARS} characters on one line`);
  }

  const text = typeof body.text === "string" ? body.text : "";
  if (!text.trim() || new TextEncoder().encode(text).length > MAX_TEXT_BYTES) {
    return fail(`text must be non-empty and at most ${MAX_TEXT_BYTES} bytes`);
  }

  const message: Composed = { from, to, subject, text };
  const html = body.html;
  if (html !== undefined) {
    if (typeof html !== "string") return fail("html must be a string");
    if (!html.trim() || new TextEncoder().encode(html).length > MAX_HTML_BYTES) {
      return fail(`html must be non-empty and at most ${MAX_HTML_BYTES} bytes`);
    }
    if (/<blockquote\s+type\s*=\s*(["'])cite\1/i.test(html)) {
      return fail("html may not contain a cite blockquote");
    }
    message.html = html;
  }
  if (cc.length) message.cc = cc;
  if (bcc.length) message.bcc = bcc;
  if (body.in_reply_to === undefined) {
    if (body.references !== undefined) return fail("references needs in_reply_to");
    return { ok: true, dryRun, message };
  }
  const reply = messageIds(body.in_reply_to, "in_reply_to");
  if (typeof reply === "string") return fail(reply);
  if (reply.length !== 1) return fail("in_reply_to must hold exactly one message id");
  let chain: string[] = [];
  if (body.references !== undefined) {
    const refs = messageIds(body.references, "references");
    if (typeof refs === "string") return fail(refs);
    chain = refs;
  }
  const references = [...new Set([...chain, reply[0]!])].join(" ");
  if (references.length > MAX_REFERENCES_CHARS) return fail("references is too long");
  message.headers = { "In-Reply-To": reply[0]!, References: references };
  return { ok: true, dryRun, message };
}
