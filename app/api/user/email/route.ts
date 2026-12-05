import { NextRequest, NextResponse } from "next/server";
import { rateLimit } from "@/lib/rate-limit";
import {
  GetUserCommand,
  UpdateUserAttributesCommand,
  VerifyUserAttributeCommand,
} from "@aws-sdk/client-cognito-identity-provider";
import prisma from "@/lib/prisma";
import { getServerSession, getUserSession } from "@/lib/amplify-server";
import { canChangeEmail } from "@/lib/sign-in-methods";
import { sendAccountSecurityNotice } from "@/lib/email";
import { getSessionSignInMethods } from "@/lib/session-sign-in-methods";
import { cognito, describeCognitoError, getAccessToken } from "@/lib/cognito-user";
import { z } from "zod";

const emailActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("request"), email: z.string().max(255) }),
  z.object({ action: z.literal("confirm"), code: z.string().min(1).max(10) }),
]);

export async function POST(req: NextRequest) {
  const session = await getUserSession();
  if (!session) return NextResponse.json({ error: "Unauthorised." }, { status: 401 });
  const limited = await rateLimit(req, { prefix: "user-email-change", limit: 5, windowSeconds: 900, identifier: session.sub });
  if (limited) return limited;

  const cognitoSession = await getServerSession();
  if (!cognitoSession) return NextResponse.json({ error: "Unauthorised." }, { status: 401 });
  const methods = await getSessionSignInMethods(cognitoSession);
  if (!methods) {
    return NextResponse.json({ error: "Could not read your sign-in methods." }, { status: 503 });
  }
  if (!canChangeEmail(methods)) {
    const names = methods.providers
      .filter((method) => method.linked)
      .map((method) => method.label)
      .join(" and ");
    return NextResponse.json(
      {
        error: !methods.hasPassword
          ? "Set a password before changing your email."
          : `Unlink ${names} before changing your email. The provider controls that address.`,
      },
      { status: 409 },
    );
  }

  const parsed = emailActionSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid input." }, { status: 400 });
  const body = parsed.data;

  try {
    if (body.action === "request") {
      const email = body.email.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
      }
      if (email === session.email.toLowerCase()) {
        return NextResponse.json({ error: "That is already your email address." }, { status: 400 });
      }
      const taken = await prisma.user.findUnique({ where: { email }, select: { id: true } });
      if (taken && taken.id !== session.sub) {
        return NextResponse.json({ error: "That email address is already used by another account." }, { status: 409 });
      }

      const accessToken = await getAccessToken();
      if (!accessToken) return NextResponse.json({ error: "No session." }, { status: 401 });
      await cognito.send(new UpdateUserAttributesCommand({
        AccessToken: accessToken,
        UserAttributes: [{ Name: "email", Value: email }],
      }));
      return NextResponse.json({ ok: true, email });
    }

    const accessToken = await getAccessToken();
    if (!accessToken) return NextResponse.json({ error: "No session." }, { status: 401 });
    await cognito.send(new VerifyUserAttributeCommand({
      AccessToken: accessToken,
      AttributeName: "email",
      Code: body.code.trim(),
    }));

    const current = await cognito.send(new GetUserCommand({ AccessToken: accessToken }));
    const email = current.UserAttributes?.find(a => a.Name === "email")?.Value?.toLowerCase();
    if (!email) return NextResponse.json({ error: "Could not read your new email address." }, { status: 500 });

    const previous = session.email;
    await prisma.user.update({ where: { id: session.sub }, data: { email } });
    await sendAccountSecurityNotice(previous, `Your sign-in email was changed to ${email}.`);
    await prisma.organiser
      .updateMany({ where: { email: previous, createdBy: session.sub }, data: { email } })
      .catch((err: unknown) => console.error("Could not move organiser account email:", err));

    return NextResponse.json({ ok: true, email });
  } catch (err) {
    const { status, error } = describeCognitoError(err);
    return NextResponse.json({ error }, { status });
  }
}
