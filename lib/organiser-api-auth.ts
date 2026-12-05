import { NextResponse } from "next/server";
import { getServerSession, resolveOrganiserSession, type OrganiserSession } from "./amplify-server";


export type OrganiserGuard =
  | { error: null; session: OrganiserSession; actorEmail?: string }
  | { error: NextResponse; session: null; actorEmail?: undefined };

const SIGNED_OUT =
  "Your session has expired. Please sign in again.";
const NOT_AN_ORGANISER =
  "This account isn't linked to an organiser profile. Set one up before managing events.";
const SUSPENDED =
  "This organisation has been suspended. Contact Startline support to restore access.";
const UNAVAILABLE =
  "We couldn't reach the database. Nothing was changed. Please try again in a moment.";

export async function requireOrganiser(): Promise<OrganiserGuard> {
  const cognitoSession = await getServerSession();
  if (!cognitoSession) {
    return {
      error: NextResponse.json({ error: SIGNED_OUT, code: "UNAUTHENTICATED" }, { status: 401 }),
      session: null,
    };
  }

  let session: OrganiserSession | null;
  try {
    session = await resolveOrganiserSession(cognitoSession);
  } catch (err) {
    console.error("Organiser session lookup failed:", err);
    return {
      error: NextResponse.json({ error: UNAVAILABLE, code: "UNAVAILABLE" }, { status: 503 }),
      session: null,
    };
  }

  if (!session) {
    return {
      error: NextResponse.json({ error: NOT_AN_ORGANISER, code: "NO_ORGANISER" }, { status: 403 }),
      session: null,
    };
  }

  if (session.status === "SUSPENDED") {
    return {
      error: NextResponse.json({ error: SUSPENDED, code: "SUSPENDED" }, { status: 403 }),
      session: null,
    };
  }

  return { error: null, session, actorEmail: cognitoSession.email };
}
