"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { fetchAuthSession } from "aws-amplify/auth";
import { useAuthContext } from "@/context/AuthContext";
import {
  planSocialCallback,
  socialSignInErrorMessage,
  startSocialSignIn,
} from "@/lib/social-sign-in";

let started = false;

export default function SocialCallback({
  failure,
  nativeCode = null,
}: {
  failure: string | null;
  nativeCode?: { code: string; state: string } | null;
}) {
  const { refresh } = useAuthContext();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (started) return;
    started = true;

    (async () => {
      const plan = planSocialCallback(failure);

      if (plan.kind === "retry") {
        await startSocialSignIn(plan.provider, plan.returnTo);
        return;
      }
      if (plan.kind === "error") {
        setError(plan.message);
        return;
      }

      try {
        if (nativeCode) {
          const { completeNativeSignIn } = await import("@/lib/native-oauth");
          await completeNativeSignIn(nativeCode.code, nativeCode.state);
        }
        const session = await fetchAuthSession();
        if (!session.tokens?.accessToken) throw new Error("No session");

        const res = await fetch("/api/user/auth/session", { method: "POST" });
        if (!res.ok) {
          setError(
            res.status === 403
              ? "This sign-in isn't linked to a Startline account. Sign in with your email and password, or contact support."
              : "We couldn't finish signing you in. Please try again.",
          );
          return;
        }

        const { needsOnboarding } = (await res.json().catch(() => ({}))) as { needsOnboarding?: boolean };
        await refresh();

        if (needsOnboarding) {
          window.location.replace(`/auth/onboarding?returnTo=${encodeURIComponent(plan.returnTo)}`);
          return;
        }

        window.location.replace(plan.returnTo);
      } catch {
        setError(socialSignInErrorMessage(""));
      }
    })();
  }, [failure, nativeCode, refresh]);

  return (
    <div className="min-h-[60vh] flex items-center justify-center px-4">
      <div className="w-full max-w-[440px] text-center">
        {error ? (
          <>
            <span className="font-headline text-[11px] font-bold uppercase tracking-[0.25em] text-primary block mb-2">Sign In</span>
            <h1 className="font-headline text-4xl font-black italic tracking-tighter leading-[0.9] mb-4">
              Sign-in <span className="text-primary">failed.</span>
            </h1>
            <p role="alert" className="text-muted text-[14px] leading-relaxed mb-6">{error}</p>
            <Link
              href="/"
              className="inline-block font-headline text-[12px] font-bold uppercase tracking-widest text-muted hover:text-primary transition-colors"
            >
              Back to Startline
            </Link>
          </>
        ) : (
          <p className="font-headline text-[13px] font-bold uppercase tracking-widest text-muted flex items-center justify-center gap-2">
            <span className="w-2 h-2 bg-primary rounded-full animate-pulse-dot" /> Signing you in…
          </p>
        )}
      </div>
    </div>
  );
}
