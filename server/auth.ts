import {
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import type { Request, Response } from "express";
import type { DatabaseSync } from "node:sqlite";
import { get, run } from "./db.js";

const COOKIE_NAME = "budgey_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export function getOrCreateSessionSecret(
  db: DatabaseSync,
  env: NodeJS.ProcessEnv,
): string {
  if (env.SESSION_SECRET?.trim()) return env.SESSION_SECRET.trim();
  const row = get<{ value: string }>(
    db,
    "SELECT value FROM app_meta WHERE key = 'session_secret'",
  );
  if (row?.value) return row.value;
  const secret = randomBytes(32).toString("hex");
  run(
    db,
    "INSERT OR IGNORE INTO app_meta(key, value) VALUES('session_secret', ?)",
    [secret],
  );
  return (
    get<{ value: string }>(
      db,
      "SELECT value FROM app_meta WHERE key = 'session_secret'",
    )?.value || secret
  );
}

export function verifyPassphrase(candidate: string, expected: string): boolean {
  if (!candidate || !expected) return false;
  const salt = "budgey-static-verify";
  const a = scryptSync(candidate, salt, 32);
  const b = scryptSync(expected, salt, 32);
  return timingSafeEqual(a, b);
}

function sign(payloadB64: string, secret: string): string {
  return createHmac("sha256", secret).update(payloadB64).digest("base64url");
}

function parseCookies(header: string | undefined): Record<string, string> {
  if (!header) return {};
  const out: Record<string, string> = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function issueSessionCookie(
  res: Response,
  email: string,
  secret: string,
  secure: boolean,
) {
  const payload = Buffer.from(
    JSON.stringify({
      email: email.toLowerCase(),
      exp: Date.now() + SESSION_TTL_MS,
    }),
    "utf8",
  ).toString("base64url");
  const token = `${payload}.${sign(payload, secret)}`;
  const flags = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (secure) flags.push("Secure");
  res.setHeader("Set-Cookie", flags.join("; "));
}

export function clearSessionCookie(res: Response, secure: boolean) {
  const flags = [
    `${COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (secure) flags.push("Secure");
  res.setHeader("Set-Cookie", flags.join("; "));
}

export function readSessionEmail(
  req: Request,
  secret: string,
  expectedEmail: string,
): string | null {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[COOKIE_NAME];
  if (!token) return null;
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const payloadB64 = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expectedSig = sign(payloadB64, secret);
  if (sig.length !== expectedSig.length) return null;
  if (!timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8"),
    ) as { email?: string; exp?: number };
    if (!parsed.exp || parsed.exp < Date.now()) return null;
    if (
      !parsed.email ||
      parsed.email.toLowerCase() !== expectedEmail.toLowerCase()
    ) {
      return null;
    }
    return parsed.email.toLowerCase();
  } catch {
    return null;
  }
}

export function isAllowedOrigin(req: Request, env: NodeJS.ProcessEnv): boolean {
  const origin = req.headers.origin;
  if (!origin || typeof origin !== "string") return false;
  if (env.PUBLIC_ORIGIN) return origin === env.PUBLIC_ORIGIN;
  const host = req.headers.host;
  if (!host) return false;
  return origin === `http://${host}` || origin === `https://${host}`;
}
