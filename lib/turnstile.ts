import { getClientIp } from "@/lib/client-ip";
import { recordSecurityEvent } from "@/lib/security-event";
import { botCheckAppliesTo } from "@/lib/bot-check-hosts";
import { NextRequest, NextResponse } from "next/server";

function botCheckApplicable(req?: NextRequest): boolean {
  if (!req) return true;
  const host = (req.headers.get("host") ?? "").replace(/:\d+$/, "");
  return botCheckAppliesTo(host);
}

type VerifyResult = { success: boolean };

export async function verifyTurnstileToken(
  token: string | null | undefined,
  req?: NextRequest,
): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) return true;

  if (!token) return false;

  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        secret,
        response: token,
        ...(req ? { remoteip: getClientIp(req) } : {}),
      }),
      signal: AbortSignal.timeout(5_000),
    });
    const data = (await res.json()) as VerifyResult;
    return data.success === true;
  } catch {
    return false;
  }
}

export async function assertTurnstile(
  req: NextRequest,
  body: { turnstileToken?: string | null } | null | undefined,
  action: string,
): Promise<NextResponse | null> {
  if (!botCheckApplicable(req)) return null;
  if (await verifyTurnstileToken(body?.turnstileToken, req)) return null;
  await recordSecurityEvent({
    type: "bot_check_failed",
    action,
    ip: getClientIp(req),
  });
  const tokenWasSupplied = Boolean(body?.turnstileToken);
  return NextResponse.json(
    {
      error: "Could not verify you're human. Please try again.",
      code: tokenWasSupplied ? "BOT_CHECK_FAILED" : "BOT_CHECK_REQUIRED",
    },
    { status: 400 },
  );
}
