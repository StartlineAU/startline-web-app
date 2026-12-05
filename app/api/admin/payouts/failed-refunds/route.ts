import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAdminSession } from "@/lib/amplify-server";
import { writeAuditLog } from "@/lib/audit";
import { resolveFailedRefund } from "@/lib/refund-failures";
import { reportCaught } from "@/lib/error-reporting";

const schema = z.object({
  registrationId: z.string().min(1).max(255),
  /** How the athlete was paid instead. Kept in the audit log. */
  note: z.string().trim().min(1).max(500),
});

/**
 * Mark a refund that failed after Stripe accepted it as dealt with (#636): an
 * admin has returned the money some other way. The flag stays on the entry for
 * the record; it only leaves the Failed refunds list.
 */
export async function POST(req: NextRequest) {
  const session = await getAdminSession();
  if (!session) return NextResponse.json({ error: "Unauthorised." }, { status: 401 });

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Say how the athlete was paid back." }, { status: 400 });
  }

  try {
    const resolved = await resolveFailedRefund(parsed.data.registrationId);
    if (!resolved) {
      return NextResponse.json({ error: "That refund is not waiting to be resolved." }, { status: 409 });
    }
    await writeAuditLog({
      adminId: session.sub,
      action: "REFUND_FAILURE_RESOLVED",
      targetType: "registration",
      targetId: parsed.data.registrationId,
      meta: { note: parsed.data.note },
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("Resolving a failed refund failed:", err);
    reportCaught(err, "payout:failed-refund");
    return NextResponse.json({ error: "Service unavailable." }, { status: 503 });
  }
}
