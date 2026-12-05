import { NextResponse } from "next/server";
import { getAdminSession, getServerSession } from "@/lib/amplify-server";
import { adminHasAuthenticator } from "@/lib/admin-mfa";

export async function POST() {
  const session = await getServerSession();
  if (!session || !session.groups.includes("admins")) {
    return NextResponse.json({ error: "Unauthorised." }, { status: 401 });
  }
  if (!(await adminHasAuthenticator(session))) {
    return NextResponse.json(
      { error: "Admin accounts need an authenticator app.", code: "MFA_REQUIRED" },
      { status: 403 },
    );
  }

  const admin = await getAdminSession();
  if (!admin) return NextResponse.json({ error: "Service unavailable." }, { status: 503 });
  return NextResponse.json({ ok: true });
}
