import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAdminSession } from "@/lib/amplify-server";
import { writeAuditLog } from "@/lib/audit";
import { markRecovered } from "@/lib/organiser-recovery";
import { reportCaught } from "@/lib/error-reporting";

const schema = z.object({ adjustmentId: z.string().min(1).max(255) });

/**
 * Record that a refund or lost dispute owed after payout has been recovered
 * from the organiser (#636). It then stops counting as owed on /admin/payouts.
 */
export async function POST(req: NextRequest) {
  const session = await getAdminSession();
  if (!session) return NextResponse.json({ error: "Unauthorised." }, { status: 401 });

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "adjustmentId is required." }, { status: 400 });

  try {
    const recovered = await markRecovered(parsed.data.adjustmentId);
    if (!recovered) {
      return NextResponse.json(
        { error: "Nothing is owed on that record, or it is already marked recovered." },
        { status: 409 },
      );
    }
    await writeAuditLog({
      adminId: session.sub,
      action: "ORGANISER_RECOVERY_RECORDED",
      targetType: "event",
      targetId: recovered.eventId,
      meta: { adjustmentId: parsed.data.adjustmentId, cents: recovered.cents },
    });
    return NextResponse.json({ ok: true, ...recovered });
  } catch (err) {
    console.error("Recording organiser recovery failed:", err);
    reportCaught(err, "payout:recovery");
    return NextResponse.json({ error: "Service unavailable." }, { status: 503 });
  }
}
