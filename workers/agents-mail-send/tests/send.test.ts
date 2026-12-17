import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import worker from "../src/index";

const TOKEN = "t".repeat(48);
const ALLOWLIST = "mail@yumi.to, izyumi@icloud.com, me@yumiizumi.com, yumi@aikayumi.com, agent@ext.kaiwatanabe.com";
const send = vi.fn();
const env = { EMAIL: { send }, SEND_TOKEN: TOKEN, RECIPIENT_ALLOWLIST: ALLOWLIST } as unknown as Env;
const valid = {
  from: "agents@mail.yumi.to",
  to: "izyumi@icloud.com",
  subject: "Hello",
  text: "Plain body",
};
let logs: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  send.mockReset().mockResolvedValue({ messageId: "<abc@mail.yumi.to>" });
  logs = vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

function call(body: unknown, init: { token?: string | null; method?: string; path?: string } = {}) {
  const token = init.token === undefined ? TOKEN : init.token;
  return worker.fetch(
    new Request(`https://send.test${init.path ?? "/send"}`, {
      method: init.method ?? "POST",
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" },
      body: init.method === "GET" ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    }),
    env,
  );
}

async function rejected(body: unknown, status = 400) {
  const response = await call(body);
  expect(response.status).toBe(status);
  expect((await response.json() as { ok: boolean }).ok).toBe(false);
  expect(send).not.toHaveBeenCalled();
}

it("requires the bearer token and never sends without it", async () => {
  for (const token of [null, "wrong", "t".repeat(47), `${TOKEN}x`]) {
    const response = await call({ ...valid, dry_run: false }, { token });
    expect(response.status).toBe(401);
  }
  expect(send).not.toHaveBeenCalled();
});

it("refuses every request when the server token is missing or short", async () => {
  for (const SEND_TOKEN of [undefined, "", "short"]) {
    const response = await worker.fetch(
      new Request("https://send.test/send", {
        method: "POST",
        headers: { authorization: `Bearer ${SEND_TOKEN ?? ""}` },
        body: JSON.stringify({ ...valid, dry_run: false }),
      }),
      { EMAIL: { send }, SEND_TOKEN } as unknown as Env,
    );
    expect(response.status).toBe(401);
  }
  expect(send).not.toHaveBeenCalled();
});

it("answers only POST /send", async () => {
  expect((await call({}, { method: "GET" })).status).toBe(405);
  expect((await call({}, { path: "/other" })).status).toBe(404);
  expect(send).not.toHaveBeenCalled();
});

it("dry-runs by default and returns the composed message without sending", async () => {
  const response = await call(valid);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true, dry_run: true, message: { ...valid, to: [valid.to] } });
  expect((await call({ ...valid, dry_run: true })).status).toBe(200);
  expect(send).not.toHaveBeenCalled();
});

it("sends only when dry_run is exactly false", async () => {
  const response = await call({ ...valid, dry_run: false });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true, dry_run: false, message_id: "<abc@mail.yumi.to>" });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith({ ...valid, to: [valid.to] });
  expect(send.mock.calls[0]![0]).not.toHaveProperty("html");
});

it("includes optional HTML alongside text in dry runs and sends", async () => {
  const html = " <p>Rich body</p> ";
  const message = { ...valid, to: [valid.to], html };
  const dry = await call({ ...valid, html });
  expect(dry.status).toBe(200);
  expect(await dry.json()).toEqual({ ok: true, dry_run: true, message });
  expect(send).not.toHaveBeenCalled();

  const live = await call({ ...valid, html, dry_run: false });
  expect(live.status).toBe(200);
  expect(send).toHaveBeenCalledExactlyOnceWith(message);
});

it.each([
  ["non-string", null, "html must be a string"],
  ["blank", " \t\n", "html must be non-empty and at most 153600 bytes"],
  ["oversize", "é".repeat(75 * 1024 + 1), "html must be non-empty and at most 153600 bytes"],
  ["double-quoted cite", '<blockquote type="cite">Quoted</blockquote>', "html may not contain a cite blockquote"],
  ["single-quoted uppercase cite", "<BLOCKQUOTE TYPE='CITE'>Quoted</BLOCKQUOTE>", "html may not contain a cite blockquote"],
])("rejects %s HTML", async (_case, html, error) => {
  const response = await call({ ...valid, html, dry_run: false });
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ ok: false, error });
  expect(send).not.toHaveBeenCalled();
});

it.each(["false", 0, null, "no"])("treats dry_run=%j as invalid and does not send", async value => {
  await rejected({ ...valid, dry_run: value });
});

it("sets In-Reply-To and References, chaining earlier references once", async () => {
  const dry = await call({ ...valid, in_reply_to: "<b@x.test>", references: "<a@x.test> <b@x.test>" });
  const { message } = await dry.json() as { message: { headers: Record<string, string> } };
  expect(message.headers).toEqual({ "In-Reply-To": "<b@x.test>", References: "<a@x.test> <b@x.test>" });
  await call({ ...valid, dry_run: false, in_reply_to: "<b@x.test>" });
  expect(send.mock.calls[0]![0].headers).toEqual({ "In-Reply-To": "<b@x.test>", References: "<b@x.test>" });
});

it("rejects any from other than agents@mail.yumi.to", async () => {
  for (const from of [
    "mail@yumi.to", "agents@yumi.to", "evil@mail.yumi.to", "Agents <agents@mail.yumi.to>",
    "agents@mail.yumi.to, mail@yumi.to", "agents@mail.yumi.to\r\nBcc: x@example.test", "", undefined, 7,
  ]) {
    await rejected({ ...valid, from, dry_run: false });
  }
  const upper = await call({ ...valid, from: " Agents@Mail.Yumi.To ", dry_run: false });
  expect(upper.status).toBe(200);
  expect(send.mock.calls[0]![0].from).toBe("agents@mail.yumi.to");
});

it("rejects bad recipients, header injection and oversize input", async () => {
  await rejected({ ...valid, to: [] });
  await rejected({ ...valid, to: "not-an-address" });
  await rejected({ ...valid, to: "a@example.test\r\nBcc: b@example.test" });
  await rejected({ ...valid, to: "Name <a@example.test>" });
  await rejected({ ...valid, to: "loop@mail.yumi.to" });
  await rejected({ ...valid, to: "loop@x.mail.yumi.to" });
  await rejected({ ...valid, to: Array.from({ length: 6 }, (_, i) => `a${i}@example.test`) });
  await rejected({ ...valid, subject: "Hi\r\nBcc: x@example.test" });
  await rejected({ ...valid, subject: "" });
  await rejected({ ...valid, subject: "s".repeat(201) });
  await rejected({ ...valid, text: "   " });
  await rejected({ ...valid, text: "x".repeat(100 * 1024 + 1) });
  await rejected({ ...valid, in_reply_to: "<a@x.test>\r\nBcc: x@example.test" });
  await rejected({ ...valid, in_reply_to: "not-an-id" });
  await rejected({ ...valid, in_reply_to: "<a@x.test> <b@x.test>" });
  await rejected({ ...valid, references: "<a@x.test>" });
  await rejected({ ...valid, in_reply_to: "<a@x.test>", references: "junk" });
  await rejected("not json");
  await rejected([valid]);
  await rejected("x".repeat(300 * 1024), 413);
});

it("deduplicates recipients and lowercases them", async () => {
  await call({ ...valid, to: ["Mail@Yumi.To", "mail@yumi.to", "izyumi@icloud.com"], dry_run: false });
  expect(send.mock.calls[0]![0].to).toEqual(["mail@yumi.to", "izyumi@icloud.com"]);
});


function envWith(allowlist: string | undefined) {
  return { EMAIL: { send }, SEND_TOKEN: TOKEN, RECIPIENT_ALLOWLIST: allowlist } as unknown as Env;
}

async function allowlistRejected(body: unknown, allowlist?: string) {
  const response = await worker.fetch(
    new Request("https://send.test/send", {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    envWith(allowlist),
  );
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({
    ok: false,
    error: "E_RECIPIENT_NOT_ALLOWED",
    message: "every to, cc and bcc address must be on the recipient allowlist",
  });
  expect(send).not.toHaveBeenCalled();
  const output = JSON.stringify(logs.mock.calls);
  expect(output).not.toContain("@");
}

it("sends to an allowlisted address", async () => {
  const response = await call({ ...valid, dry_run: false });
  expect(response.status).toBe(200);
  expect(send).toHaveBeenCalledTimes(1);
});

it("rejects a to address that is not on the allowlist and does not send", async () => {
  await allowlistRejected({ ...valid, to: "blocked-test@example.com", dry_run: false }, ALLOWLIST);
});

it("rejects a mixed allowlisted to and blocked cc and does not send", async () => {
  await allowlistRejected({ ...valid, to: "mail@yumi.to", cc: "blocked-test@example.com", dry_run: false }, ALLOWLIST);
});

it("rejects a blocked bcc and does not send", async () => {
  await allowlistRejected({ ...valid, bcc: "blocked-test@example.com", dry_run: false }, ALLOWLIST);
});

it("matches allowlisted recipients case-insensitively", async () => {
  const response = await call({ ...valid, to: "Mail@Yumi.To", dry_run: false });
  expect(response.status).toBe(200);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]![0].to).toEqual(["mail@yumi.to"]);
});

it.each(["", "   ,  "])("rejects every recipient when the allowlist is empty %j", async list => {
  await allowlistRejected({ ...valid, dry_run: false }, list);
});

it("rejects every recipient when the allowlist var is missing", async () => {
  await allowlistRejected({ ...valid, dry_run: false }, undefined);
});

it("reports a send failure by code without logging addresses or text", async () => {
  send.mockRejectedValue(Object.assign(new Error("recipient izyumi@icloud.com blocked"), { code: "E_RECIPIENT_NOT_ALLOWED" }));
  const response = await call({ ...valid, dry_run: false });
  expect(response.status).toBe(502);
  expect(await response.json()).toEqual({ ok: false, error: "send_failed", code: "E_RECIPIENT_NOT_ALLOWED" });
  const output = JSON.stringify(logs.mock.calls);
  expect(output).not.toContain("izyumi");
  expect(output).not.toContain("Plain body");
  expect(output).not.toContain(TOKEN);
});

it("does not answer inbound mail and leaves the intake worker without any send path", () => {
  expect("email" in worker).toBe(false);
  const intake = readFileSync(resolve(import.meta.dirname, "../../agents-email/src/index.ts"), "utf8");
  expect(intake).not.toMatch(/\.send\(|\.reply\(|\.forward\(|EMAIL|cloudflare:email/);
  const config = readFileSync(resolve(import.meta.dirname, "../../agents-email/wrangler.jsonc"), "utf8");
  expect(config).not.toContain("send_email");
  const own = readFileSync(resolve(import.meta.dirname, "../wrangler.jsonc"), "utf8");
  expect(own).toContain('"allowed_sender_addresses": ["agents@mail.yumi.to"]');
});
