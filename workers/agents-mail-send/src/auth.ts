import { MIN_TOKEN_CHARS } from "./config";

export function bearerToken(request: Request) {
  return /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? null;
}

async function digest(value: string) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

export async function tokenMatches(provided: string | null, expected: string | undefined) {
  if (!provided || !expected || expected.length < MIN_TOKEN_CHARS) return false;
  const [a, b] = await Promise.all([digest(provided), digest(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}
