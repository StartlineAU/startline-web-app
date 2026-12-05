import { createHash, randomBytes } from "crypto";

export const INVITE_TTL_DAYS = 7;

export function newInviteToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, tokenHash: hashInviteToken(token) };
}

export function hashInviteToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function inviteExpiry(now: Date = new Date()): Date {
  return new Date(now.getTime() + INVITE_TTL_DAYS * 24 * 60 * 60 * 1000);
}

export function normaliseInviteEmail(email: string): string {
  return email.trim().toLowerCase();
}

export type InviteState = "pending" | "accepted" | "expired";

export function inviteState(
  invite: { acceptedAt: Date | null; expiresAt: Date },
  now: Date = new Date(),
): InviteState {
  if (invite.acceptedAt) return "accepted";
  if (invite.expiresAt.getTime() <= now.getTime()) return "expired";
  return "pending";
}

export function inviteIsFor(invite: { email: string }, sessionEmail: string | null | undefined): boolean {
  return Boolean(sessionEmail) && normaliseInviteEmail(sessionEmail!) === normaliseInviteEmail(invite.email);
}
