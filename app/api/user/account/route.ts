import { NextResponse } from "next/server";
import { DeleteUserCommand } from "@aws-sdk/client-cognito-identity-provider";
import prisma from "@/lib/prisma";
import { getServerSession, getUserSession } from "@/lib/amplify-server";
import { accountProofKind, requireAccountProof } from "@/lib/account-proof";
import { getSessionSignInMethods } from "@/lib/session-sign-in-methods";
import { SignInMethodError } from "@/lib/cognito-sign-in-methods";
import { cognito, describeCognitoError, getAccessToken } from "@/lib/cognito-user";
import { accountDeletionStatus } from "@/lib/account-deletion";
import { z } from "zod";

const deleteSchema = z.object({
  confirm: z.literal("DELETE"),
  password: z.string().min(1).max(256).optional(),
  code: z.string().regex(/^\d{6}$/).optional(),
});

export async function GET() {
  const session = await getUserSession();
  if (!session) return NextResponse.json({ error: "Unauthorised." }, { status: 401 });

  try {
    const cognitoSession = await getServerSession();
    const methods = cognitoSession ? await getSessionSignInMethods(cognitoSession) : null;
    return NextResponse.json({
      email: session.email,
      proof: methods ? accountProofKind(methods) : "password",
      ...(await accountDeletionStatus(session.sub)),
    });
  } catch {
    return NextResponse.json({ error: "Service unavailable." }, { status: 503 });
  }
}

export async function DELETE(req: Request) {
  const session = await getUserSession();
  if (!session) return NextResponse.json({ error: "Unauthorised." }, { status: 401 });

  const parsed = deleteSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Type DELETE to confirm." }, { status: 400 });
  }

  let status;
  try {
    status = await accountDeletionStatus(session.sub);
  } catch {
    return NextResponse.json({ error: "Service unavailable." }, { status: 503 });
  }
  if (status.blockers.length > 0) {
    return NextResponse.json(
      {
        error: "You are the only owner of an organisation. Transfer ownership or delete it first.",
        code: "OWNS_ORGANISATION",
        blockers: status.blockers,
      },
      { status: 409 },
    );
  }

  const cognitoSession = await getServerSession();
  const methods = cognitoSession ? await getSessionSignInMethods(cognitoSession) : null;
  if (!cognitoSession || !methods) {
    return NextResponse.json({ error: "Could not read your sign-in methods." }, { status: 503 });
  }
  try {
    await requireAccountProof(cognitoSession, methods, parsed.data);
  } catch (err) {
    if (err instanceof SignInMethodError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    }
    console.error("Account deletion proof failed:", err);
    return NextResponse.json({ error: "Could not check your password." }, { status: 500 });
  }

  const accessToken = await getAccessToken();
  if (!accessToken) return NextResponse.json({ error: "No session." }, { status: 401 });
  try {
    await cognito.send(new DeleteUserCommand({ AccessToken: accessToken }));
  } catch (err) {
    const { status: code, error } = describeCognitoError(err);
    return NextResponse.json({ error }, { status: code });
  }

  try {
    await prisma.$transaction(async (tx) => {
      const organisations = await tx.organiser.findMany({
        where: { email: session.email },
        select: {
          id: true,
          members: { where: { role: "OWNER", userId: { not: session.sub } }, select: { user: { select: { email: true } } }, take: 1 },
        },
      });
      for (const organisation of organisations) {
        const owner = organisation.members[0]?.user.email;
        if (!owner) continue;
        const clash = await tx.organiser.findUnique({ where: { email: owner }, select: { id: true } });
        if (!clash) await tx.organiser.update({ where: { id: organisation.id }, data: { email: owner } });
      }
      await tx.user.delete({ where: { id: session.sub } });
    });
  } catch (err) {
    console.error("Account record survived a deleted login:", session.sub, err);
    return NextResponse.json({ ok: true, partial: true });
  }

  return NextResponse.json({ ok: true });
}
