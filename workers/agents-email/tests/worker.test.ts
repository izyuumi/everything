import { createHmac } from "node:crypto";
import PostalMime from "postal-mime";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import worker from "../src/index";
import { MAX_RAW_BYTES, MAX_TEXT_BYTES, SIGNATURE_HEADER, SIGNATURE_PREFIX } from "../src/config";

const TEST_SECRET = "test-secret-not-real";
const env: Env = {
  ALLOWLIST: "Owner@Example.com, other@example.org",
  WEBHOOK_URL: "https://hooks.example.test/in",
  WEBHOOK_SECRET: TEST_SECRET,
};
const to = "agents@yumi.to";
const from = "From: Owner <owner@example.com>";
const subject = "Private subject";
const bodyText = "Private message body";
const auth = (result: string, host = "mx.cloudflare.net") => `Authentication-Results: ${host}; ${result}`;
const pass = auth("dkim=pass header.d=example.com; spf=pass smtp.mailfrom=owner@example.com; dmarc=pass header.from=example.com");
const fail = auth("dmarc=fail header.from=example.com");
const fetchMock = vi.fn<typeof fetch>();
const logSpy = () => vi.spyOn(console, "log").mockImplementation(() => {});
let logs: ReturnType<typeof logSpy>;

beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue(new Response(null, { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  logs = logSpy();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function message(headers: string[], body = bodyText, envelopeFrom = "envelope@elsewhere.test") {
  const raw = [...headers, "To: different@example.test", `Subject: ${subject}`,
    "Date: Sat, 5 Dec 2026 10:00:00 +0900", "Message-ID: <msg@example.com>", "", body].join("\r\n");
  const bytes = new TextEncoder().encode(raw);
  return {
    from: envelopeFrom, to, headers: new Headers(), rawSize: bytes.length,
    raw: new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close(); } }),
    setReject: vi.fn(), forward: vi.fn(), reply: vi.fn(),
  };
}

async function deliver(mail: ReturnType<typeof message>, calls: number, allowlist = env.ALLOWLIST) {
  await worker.email(mail, { ...env, ALLOWLIST: allowlist });
  expect(fetchMock).toHaveBeenCalledTimes(calls);
  expect(mail.setReject).not.toHaveBeenCalled();
  expect(mail.forward).not.toHaveBeenCalled();
  expect(mail.reply).not.toHaveBeenCalled();
}

function logged(fields: Record<string, string | number>) {
  expect(logs).toHaveBeenCalledTimes(1);
  const [line] = logs.mock.calls[0]!;
  expect(logs.mock.calls[0]).toHaveLength(1);
  expect(typeof line).toBe("string");
  const record = JSON.parse(line);
  expect(record).toEqual({ ...fields, ts: new Date(record.ts).toISOString() });
  for (const privateValue of ["@", subject, bodyText, TEST_SECRET, env.WEBHOOK_URL]) {
    expect(line).not.toContain(privateValue);
  }
}

function posted() {
  const [url, init] = fetchMock.mock.calls[0]!;
  expect(url).toBe(env.WEBHOOK_URL);
  expect(init?.method).toBe("POST");
  expect(init?.signal).toBeInstanceOf(AbortSignal);
  const body = init?.body;
  if (typeof body !== "string") throw new Error("Expected serialized JSON");
  return { body, payload: JSON.parse(body), headers: new Headers(init?.headers) };
}

it("posts the verified header sender and envelope recipient, signing the exact JSON", async () => {
  await deliver(message([pass, from]), 1);
  const { body, payload, headers } = posted();
  expect(payload).toEqual({
    from: "owner@example.com", to, subject, date: "2026-12-05T01:00:00.000Z",
    message_id: "<msg@example.com>", text: bodyText + "\n", attachments: [], text_truncated: false,
  });
  expect(headers.get("Content-Type")).toBe("application/json");
  expect(SIGNATURE_HEADER).toBe("X-Hub-Signature-256");
  expect(SIGNATURE_PREFIX).toBe("sha256=");
  const signature = (value: string) => SIGNATURE_PREFIX + createHmac("sha256", TEST_SECRET).update(value).digest("hex");
  expect(headers.get(SIGNATURE_HEADER)).toBe(signature(body));
  expect(headers.get(SIGNATURE_HEADER)).not.toBe(signature(body + " "));
  logged({ event: "accept", domain: "example.com", status: 200, attempts: 1 });
});

it.each([
  ["failed DMARC", [fail, from], "dmarc_not_pass", "example.com"],
  ["missing header.from", [auth("dmarc=pass"), from], "dmarc_not_pass", "example.com"],
  ["duplicate DMARC", [pass + "; dmarc=pass header.from=example.com", from], "dmarc_not_pass", "example.com"],
  ["misalignment", [auth("dmarc=pass header.from=other.org"), from], "dmarc_misaligned", "example.com"],
  ["untrusted above real failure", [pass.replace("mx.cloudflare.net", "evil.example"), fail, from], "dmarc_not_pass", "example.com"],
  ["same-host copy below failure", [fail, pass, from], "dmarc_not_pass", "example.com"],
  ["only untrusted", [pass.replace("mx.cloudflare.net", "evil.example"), from], "no_trusted_auth_results", "example.com"],
  ["no results", [from], "no_trusted_auth_results", "example.com"],
  ["allowlisted envelope only", [pass, "From: someone@example.com"], "not_allowlisted", "example.com"],
  ["substring lookalike", [pass, "From: xowner@example.com"], "not_allowlisted", "example.com"],
  ["domain lookalike", [auth("dmarc=pass header.from=sub.example.com"), "From: owner@sub.example.com"], "not_allowlisted", "sub.example.com"],
  ["two From fields", [pass, from, from], "bad_from", "unknown"],
  ["two addresses", [pass, from + ", other@example.org"], "bad_from", "unknown"],
  ["group", [pass, "From: Team: owner@example.com;"], "bad_from", "unknown"],
  ["no From", [pass], "bad_from", "unknown"],
] satisfies [string, string[], string, string][])("silently drops %s", async (_, headers, reason, domain) => {
  await deliver(message(headers, bodyText, "owner@example.com"), 0);
  logged({ event: "drop", reason, domain });
});

it("reads comments, version and quoted properties, and normalizes allowlist case and padding", async () => {
  const result = auth('dkim=pass reason="semi; header.from=other"; (nested (ignore;)) DMARC=PASS header.from="OWNER@EXAMPLE.COM"', "(edge) MX.Cloudflare.Net 1");
  await deliver(message([result, "fRoM: OWNER@Example.COM"]), 1, "  OwNeR@example.com , other@example.org, ");
  expect(posted().payload.from).toBe("owner@example.com");
});

it.each(["", "   ,  "])("drops empty allowlist %j", async list => {
  await deliver(message([pass, from]), 0, list);
  logged({ event: "drop", reason: "not_allowlisted", domain: "example.com" });
});

it.each([
  [[500, 200], "accept", 200],
  [[500, 500], "webhook_failed", 500],
  [[400], "webhook_failed", 400],
  [[302], "webhook_failed", 302],
  [[0, 200], "accept", 200],
  [[0, 0], "webhook_failed", 0],
] satisfies [number[], string, number][])("handles webhook outcomes %j", async (outcomes, event, status) => {
  for (const code of outcomes) {
    if (code) fetchMock.mockResolvedValueOnce(new Response(null, { status: code }));
    else fetchMock.mockRejectedValueOnce(new Error(env.WEBHOOK_URL));
  }
  await deliver(message([pass, from]), outcomes.length);
  logged({ event, domain: "example.com", status, attempts: outcomes.length });
});

it("converts HTML-only mail", async () => {
  await deliver(message([pass, from, "Content-Type: text/html; charset=utf-8"], "<head>ignore</head><p>A&amp;B<br>C</p>"), 1);
  expect(posted().payload.text).toBe("A&B\nC");
});

it("caps multibyte text without splitting its last character", async () => {
  const prefix = "a".repeat(MAX_TEXT_BYTES - 2);
  await deliver(message([pass, from, "Content-Type: text/plain; charset=utf-8"], prefix + "🙂tail"), 1);
  const { payload } = posted();
  expect(payload.text).toBe(prefix);
  expect(payload.text_truncated).toBe(true);
  expect(new TextEncoder().encode(payload.text).length).toBeLessThanOrEqual(51200);
});

it("includes only attachment names and decoded byte counts", async () => {
  const marker = "private-attachment-marker";
  const longName = "x".repeat(260);
  const parts = [longName, ""].map(name => [
    "--part", "Content-Type: application/octet-stream",
    "Content-Disposition: attachment" + (name ? `; filename="${name}"` : ""),
    "Content-Transfer-Encoding: base64", "", btoa(marker),
  ].join("\r\n"));
  await deliver(message([pass, from, "Content-Type: multipart/mixed; boundary=part"],
    ["--part", "Content-Type: text/plain", "", bodyText, ...parts, "--part--"].join("\r\n")), 1);
  const { body, payload } = posted();
  expect(payload.attachments).toEqual([
    { name: "x".repeat(255), size: marker.length }, { name: "unnamed", size: marker.length },
  ]);
  expect(body).not.toContain(marker);
  expect(body).not.toContain(btoa(marker));
});

it("drops oversized mail before reading raw or parsing", async () => {
  const mail = message([pass, from]);
  mail.rawSize = MAX_RAW_BYTES + 1;
  const parse = vi.spyOn(PostalMime, "parse");
  await deliver(mail, 0);
  expect(mail.raw.locked).toBe(false);
  expect(parse).not.toHaveBeenCalled();
  logged({ event: "drop", reason: "too_large", domain: "unknown" });
});


const FRIEND_ALLOWLIST = "mail@yumi.to, izyumi@icloud.com, me@yumiizumi.com, agent@ext.kaiwatanabe.com, yumi@aikayumi.com";
const friendFrom = "From: agent@ext.kaiwatanabe.com";
const friendPass = auth("dkim=pass header.d=ext.kaiwatanabe.com; spf=pass smtp.mailfrom=agent@ext.kaiwatanabe.com; dmarc=pass header.from=ext.kaiwatanabe.com");
const friendMisaligned = auth("dmarc=pass header.from=other.org");
const otherSameDomainPass = auth("dkim=pass header.d=ext.kaiwatanabe.com; spf=pass smtp.mailfrom=other@ext.kaiwatanabe.com; dmarc=pass header.from=ext.kaiwatanabe.com");

it("accepts the exact friend-agent address when DMARC is aligned", async () => {
  await deliver(message([friendPass, friendFrom]), 1, FRIEND_ALLOWLIST);
  expect(posted().payload.from).toBe("agent@ext.kaiwatanabe.com");
  logged({ event: "accept", domain: "ext.kaiwatanabe.com", status: 200, attempts: 1 });
});

it("drops the exact friend-agent address when DMARC is not aligned", async () => {
  await deliver(message([friendMisaligned, friendFrom]), 0, FRIEND_ALLOWLIST);
  logged({ event: "drop", reason: "dmarc_misaligned", domain: "ext.kaiwatanabe.com" });
});

it("drops another address at ext.kaiwatanabe.com even when DMARC is aligned", async () => {
  await deliver(message([otherSameDomainPass, "From: other@ext.kaiwatanabe.com"]), 0, FRIEND_ALLOWLIST);
  logged({ event: "drop", reason: "not_allowlisted", domain: "ext.kaiwatanabe.com" });
});


const aikayumiFrom = "From: yumi@aikayumi.com";
const aikayumiPass = auth("dkim=pass header.d=aikayumi.com; spf=pass smtp.mailfrom=yumi@aikayumi.com; dmarc=pass header.from=aikayumi.com");
const aikayumiMisaligned = auth("dmarc=pass header.from=other.org");
const otherAikayumiPass = auth("dkim=pass header.d=aikayumi.com; spf=pass smtp.mailfrom=other@aikayumi.com; dmarc=pass header.from=aikayumi.com");

it("accepts yumi@aikayumi.com when DMARC is aligned", async () => {
  await deliver(message([aikayumiPass, aikayumiFrom]), 1, FRIEND_ALLOWLIST);
  expect(posted().payload.from).toBe("yumi@aikayumi.com");
  logged({ event: "accept", domain: "aikayumi.com", status: 200, attempts: 1 });
});

it("drops yumi@aikayumi.com when DMARC is not aligned", async () => {
  await deliver(message([aikayumiMisaligned, aikayumiFrom]), 0, FRIEND_ALLOWLIST);
  logged({ event: "drop", reason: "dmarc_misaligned", domain: "aikayumi.com" });
});

it("drops another address at aikayumi.com even when DMARC is aligned", async () => {
  await deliver(message([otherAikayumiPass, "From: other@aikayumi.com"]), 0, FRIEND_ALLOWLIST);
  logged({ event: "drop", reason: "not_allowlisted", domain: "aikayumi.com" });
});

it("silently drops parse errors", async () => {
  vi.spyOn(PostalMime, "parse").mockRejectedValueOnce(new Error(bodyText));
  await deliver(message([pass, from]), 0);
  logged({ event: "drop", reason: "parse_error", domain: "unknown" });
});
