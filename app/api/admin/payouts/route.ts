import { NextRequest, NextResponse } from "next/server";
import { getAdminSession } from "@/lib/amplify-server";
import {
  getPayoutAttention,
  getPayoutEligibleEvents,
  PayoutError,
  runPayoutForEvent,
} from "@/lib/payout";
import { getOutstandingRecoveries } from "@/lib/organiser-recovery";
import { getUnresolvedFailedRefunds } from "@/lib/refund-failures";
import { z } from "zod";
import { reportCaught } from "@/lib/error-reporting";

const payoutSchema = z.object({ eventId: z.string().min(1).max(255) });

export async function GET() {
  const session = await getAdminSession();
  if (!session) return NextResponse.json({ error: "Unauthorised." }, { status: 401 });

  try {
    const [events, attention, owed, failedRefunds] = await Promise.all([
      getPayoutEligibleEvents(),
      getPayoutAttention(),
      getOutstandingRecoveries(),
      getUnresolvedFailedRefunds(),
    ]);
    return NextResponse.json({ events, attention, owed, failedRefunds });
  } catch (err) {
    console.error("Admin payout list error:", err);
    reportCaught(err, "payout:admin-list");
    return NextResponse.json({ error: "Service unavailable." }, { status: 503 });
  }
}

export async function POST(req: NextRequest) {
  const session = await getAdminSession();
  if (!session) return NextResponse.json({ error: "Unauthorised." }, { status: 401 });

  const parsed = payoutSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "eventId is required." }, { status: 400 });
  }
  const eventId = parsed.data.eventId;

  try {
    const result = await runPayoutForEvent(eventId);
    return NextResponse.json({
      ok: true,
      eventId,
      netCents: result.netCents,
      stripePayoutId: result.stripePayoutId,
      alreadyProcessed: result.alreadyProcessed,
    });
  } catch (err) {
    if (err instanceof PayoutError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    console.error("Admin payout error:", err);
    reportCaught(err, "payout:admin-trigger");
    return NextResponse.json({ error: "Payout failed." }, { status: 503 });
  }
}
