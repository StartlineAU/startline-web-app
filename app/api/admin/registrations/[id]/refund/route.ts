import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getAdminSession } from "@/lib/amplify-server";
import { writeAuditLog } from "@/lib/audit";
import { idParams } from "@/lib/schemas";
import { RefundError, issueEntryRefund, refundEntrySelect } from "@/lib/issue-entry-refund";
import { refundTeammates } from "@/lib/team-refund";
import { TEAM_HELD_STATUSES } from "@/lib/team-tickets";

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getAdminSession();
  if (!session) return NextResponse.json({ error: "Unauthorised." }, { status: 401 });

  const parsedParams = idParams.safeParse(await params);
  if (!parsedParams.success) return NextResponse.json({ error: "Invalid id." }, { status: 400 });
  const { id } = parsedParams.data;

  try {
    const registration = await prisma.registration.findUnique({
      where: { id },
      select: {
        ...refundEntrySelect,
        teamId: true,
        event: { select: { id: true, title: true, startsAtUtc: true } },
      },
    });

    if (!registration) {
      return NextResponse.json({ error: "Registration not found." }, { status: 404 });
    }


    const resumingTeam =
      registration.status === "REFUNDED" &&
      !!registration.teamId &&
      (await prisma.registration.count({
        where: { teamId: registration.teamId, id: { not: id }, status: { in: TEAM_HELD_STATUSES } },
      })) > 0;

    let result: Awaited<ReturnType<typeof issueEntryRefund>> | null = null;
    if (!resumingTeam) {
      result = await issueEntryRefund(registration);
      await writeAuditLog({
        adminId: session.sub,
        action: "REFUND_REGISTRATION",
        targetType: "registration",
        targetId: id,
        meta: result.method === "free"
          ? { method: "free", athleteName: registration.athleteName }
          : {
              stripeRefundId: result.refundId,
              refundCents: result.refundCents,
              amountCents: registration.amountCents,
              athleteName: registration.athleteName,
            },
      });
    }

    const team = registration.teamId
      ? await refundTeammates(registration.teamId, registration.id, { kind: "percent", percent: registration.refundPercent })
      : { refunded: [], failed: [] };
    for (const mate of team.refunded) {
      await writeAuditLog({
        adminId: session.sub,
        action: "REFUND_REGISTRATION",
        targetType: "registration",
        targetId: mate.id,
        meta: { teamRefundOf: id, refundCents: mate.refundCents, athleteName: mate.athleteName },
      });
    }

    const body = {
      ok: true,
      ...(result?.method === "free" ? { method: "free" } : result ? { refundId: result.refundId } : {}),
      teamRefunded: team.refunded.map((m) => m.id),
      teamFailed: team.failed,
    };
    if (team.failed.length > 0) {
      return NextResponse.json(
        {
          ...body,
          ok: false,
          error: `Could not refund ${team.failed.map((f) => f.athleteName).join(", ")}: ${team.failed[0].error} Refund this entry again to retry the rest of the team.`,
        },
        { status: 502 },
      );
    }
    return NextResponse.json(body);
  } catch (err) {
    if (err instanceof RefundError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    }
    console.error("Admin refund error:", err);
    return NextResponse.json({ error: "Refund failed." }, { status: 503 });
  }
}
