import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { findCognitoUserByEmail } from "@/lib/athlete-accounts";
import { rateLimit } from "@/lib/rate-limit";

const schema = z.object({ email: z.string().max(255) });

export async function POST(req: NextRequest) {
  const blocked = await rateLimit(req, { prefix: "signin-username", limit: 10, windowSeconds: 60 });
  if (blocked) return blocked;

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid email." }, { status: 400 });
  }

  const email = parsed.data.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json({ error: "Invalid email." }, { status: 400 });
  }

  try {
    const user = await findCognitoUserByEmail(email);
    return NextResponse.json({ username: user?.username ?? email });
  } catch (err) {
    console.error("Could not resolve a sign-in username:", err);
    return NextResponse.json({ error: "Failed to look up account." }, { status: 503 });
  }
}
