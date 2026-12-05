import { createHash, createHmac, timingSafeEqual } from "crypto";


const PURPOSE = "entry-claim:v1";
const REFUND_PURPOSE = "entry-refund:v1";
let warnedMissingKey = false;

function key(): string | null {
  const value = process.env.ENTRY_CLAIM_SECRET?.trim();
  if (value) return value;
  if (!warnedMissingKey) {
    warnedMissingKey = true;
    console.warn("ENTRY_CLAIM_SECRET is not set: confirmation emails go out without an \"Add to my profile\" link.");
  }
  return null;
}

function emailHash(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("base64url").slice(0, 22);
}

function mac(secret: string, purpose: string, payload: string): string {
  return createHmac("sha256", secret).update(`${purpose}.${payload}`).digest("base64url");
}

function sign(purpose: string, entry: { registrationId: string; athleteEmail: string }): string | null {
  const secret = key();
  if (!secret || !entry.registrationId || !entry.athleteEmail.trim()) return null;
  const payload = Buffer.from(JSON.stringify({ r: entry.registrationId, h: emailHash(entry.athleteEmail) })).toString("base64url");
  return `${payload}.${mac(secret, purpose, payload)}`;
}

export function signEntryClaim(entry: { registrationId: string; athleteEmail: string }): string | null {
  return sign(PURPOSE, entry);
}

export function signEntryRefund(entry: { registrationId: string; athleteEmail: string }): string | null {
  return sign(REFUND_PURPOSE, entry);
}

export function readEntryClaim(token: string | null | undefined): { registrationId: string; emailHash: string } | null {
  return read(PURPOSE, token);
}

export function readEntryRefund(token: string | null | undefined): { registrationId: string; emailHash: string } | null {
  return read(REFUND_PURPOSE, token);
}

function read(purpose: string, token: string | null | undefined): { registrationId: string; emailHash: string } | null {
  const secret = key();
  if (!secret || !token || token.length > 512) return null;
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) return null;

  const expected = Buffer.from(mac(secret, purpose, payload));
  const actual = Buffer.from(signature);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;

  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
    if (typeof claims.r !== "string" || typeof claims.h !== "string") return null;
    return { registrationId: claims.r, emailHash: claims.h };
  } catch {
    return null;
  }
}

export function entryClaimMatches(
  claim: { registrationId: string; emailHash: string },
  row: { id: string; athleteEmail: string },
): boolean {
  return claim.registrationId === row.id && claim.emailHash === emailHash(row.athleteEmail);
}
