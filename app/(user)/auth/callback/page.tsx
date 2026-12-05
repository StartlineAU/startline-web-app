import type { Metadata } from "next";
import SocialCallback from "./SocialCallback";

export const metadata: Metadata = {
  title: "Signing in | Startline",
  robots: { index: false },
};

export default async function AuthCallbackPage({
  searchParams,
}: {
  searchParams: Promise<{
    error?: string; error_description?: string;
    native?: string; code?: string; state?: string;
  }>;
}) {
  const { error, error_description, native, code, state } = await searchParams;
  const failure = error ? `${error} ${error_description ?? ""}`.trim() : null;
  const nativeCode = native === "1" && code && state ? { code, state } : null;
  return <SocialCallback failure={failure} nativeCode={nativeCode} />;
}
