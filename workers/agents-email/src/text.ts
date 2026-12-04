const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', nbsp: " ", apos: "'" };

export function htmlToText(html: string) {
  let hidden = "";
  let end = 0;
  const chunks: string[] = [];
  for (const tag of html.matchAll(/<(\/?)([a-z][\w:-]*)\b(?:[^<>"']|"[^"]*"|'[^']*')*>|<!--[\s\S]*?-->|<![^<>]*>/gi)) {
    if (!hidden) chunks.push(html.slice(end, tag.index));
    const name = tag[2]?.toLowerCase() ?? "";
    if (hidden) {
      if (tag[1] && name === hidden) hidden = "";
    } else if (!tag[1] && /^(script|style|head)$/.test(name)) {
      hidden = name;
    } else if (/^(br|p|div|li|tr|h[1-6])$/.test(name)) {
      chunks.push("\n");
    }
    end = tag.index + tag[0].length;
  }
  if (!hidden) chunks.push(html.slice(end));
  return chunks.join("").replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[\da-f]+);/gi, (_, entity: string) => {
    const key = entity.toLowerCase();
    if (key[0] !== "#") return entities[key]!;
    const code = key[1] === "x" ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "�";
  }).replace(/\r\n?/g, "\n").replace(/[^\S\n]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function capText(text: string, maxBytes: number) {
  const bytes = new Uint8Array(Math.min(Math.max(0, maxBytes), text.length * 3));
  const { read } = new TextEncoder().encodeInto(text, bytes);
  return { text: text.slice(0, read), truncated: read < text.length };
}
