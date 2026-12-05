import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getUserSession } from "@/lib/amplify-server";
import { rateLimit } from "@/lib/rate-limit";
import { hashInviteToken, inviteIsFor, inviteState } from "@/lib/organiser-invites";

export async function GET(req: NextRequest) {
  const blocked = await rateLimit(req, { prefix: "organiser-invite-view", limit: 30, windowSeconds: 600 });
  if (blocked) return blocked;

  const token = req.nextUrl.searchParams.get("token") ?? "";
  if (!token || token.length > 200) {
    return NextResponse.json({ error: "This invitation link is not valid." }, { status: 404 });
  }

  const invite = await prisma.organiserInvite.findUnique({
    where: { tokenHash: hashInviteToken(token) },
    select: {
      email: true, role: true, acceptedAt: true, expiresAt: true,
      organiser: { select: { orgName: true } },
    },
  });
  if (!invite) {
    return NextResponse.json({ error: "This invitation link is not valid." }, { status: 404 });
  }

  const session = await getUserSession();
  return NextResponse.json({
    organisationName: invite.organiser.orgName ?? "An organisation",
    email: invite.email,
    role: invite.role,
    state: inviteState(invite),
    signedIn: Boolean(session),
    signedInAsInvitee: session ? inviteIsFor(invite, session.email) : false,
  });
}
