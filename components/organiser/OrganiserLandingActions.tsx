"use client";

import { useState, useEffect, startTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight } from "lucide-react";
import AmplifyProvider from "@/components/AmplifyProvider";
import { AuthProvider } from "@/context/AuthContext";
import SignInModal from "@/components/SignInModal";
import { readSignInRequest, PASSWORD_RESET_NOTICE } from "@/lib/password-reset-return";

function Actions({ setupHref }: { setupHref: string }) {
  const router = useRouter();
  const [signInOpen, setSignInOpen] = useState(false);
  const [signInEmail, setSignInEmail] = useState("");
  const [signInNotice, setSignInNotice] = useState<string | undefined>(undefined);

  useEffect(() => {
    const request = readSignInRequest(window.location.search);
    if (!request) return;
    startTransition(() => {
      setSignInEmail(request.email);
      setSignInNotice(request.afterReset ? PASSWORD_RESET_NOTICE : undefined);
      setSignInOpen(true);
    });
    router.replace(window.location.pathname, { scroll: false });
  }, [router]);

  return (
    <>
      <Link
        href={setupHref}
        className="bg-machined shadow-machined inline-flex items-center gap-2 text-dark font-headline text-sm font-bold uppercase tracking-widest py-4 px-8 rounded-md hover:-translate-x-0.5 hover:-translate-y-0.5 active:translate-x-0 active:translate-y-0 active:shadow-none transition-transform"
      >
        Get started <ArrowRight className="w-4 h-4" />
      </Link>
      <p className="mt-6 font-headline text-[11px] uppercase tracking-widest text-muted">
        Already have an organiser profile?{" "}
        <button
          type="button"
          onClick={() => {
            setSignInEmail("");
            setSignInNotice(undefined);
            setSignInOpen(true);
          }}
          className="text-primary hover:underline uppercase tracking-widest"
        >
          Sign in
        </button>
      </p>
      <SignInModal
        isOpen={signInOpen}
        onClose={() => setSignInOpen(false)}
        initialEmail={signInEmail}
        notice={signInNotice}
        onSuccess={() => router.refresh()}
      />
    </>
  );
}

export default function OrganiserLandingActions({ setupHref }: { setupHref: string }) {
  return (
    <AmplifyProvider>
      <AuthProvider>
        <Actions setupHref={setupHref} />
      </AuthProvider>
    </AmplifyProvider>
  );
}
