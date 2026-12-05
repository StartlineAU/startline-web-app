import { getCognitoUserSnapshot } from "@/lib/cognito-sign-in-methods";

const CACHE_MS = 5 * 60 * 1000;
const cache = new Map<string, { ok: boolean; expires: number }>();

export async function adminHasAuthenticator(session: {
  sub: string;
  username?: string;
  bypass?: string;
}): Promise<boolean> {
  if (session.bypass) return true;
  if (!process.env.NEXT_PUBLIC_COGNITO_USER_POOL_ID) return process.env.NODE_ENV !== "production";
  if (!session.username) return false;

  const cached = cache.get(session.sub);
  if (cached && cached.expires > Date.now()) return cached.ok;

  try {
    const snapshot = await getCognitoUserSnapshot(session.username);
    const ok = snapshot.mfaEnabled;
    if (ok) cache.set(session.sub, { ok, expires: Date.now() + CACHE_MS });
    return ok;
  } catch (err) {
    console.error("Admin MFA lookup failed:", err);
    return false;
  }
}

export function forgetAdminAuthenticator(sub: string): void {
  cache.delete(sub);
}
