import { safeReturnPath } from "./safe-return-path";
import { signInWithRedirect } from "aws-amplify/auth";
import { isNative } from "./capacitor";
import type { SocialProvider } from "./social-providers";

export type { SocialProvider } from "./social-providers";
export { enabledSocialProviders } from "./social-providers";

const AMPLIFY_PROVIDER = { google: "Google", apple: "Apple" } as const;

const RETURN_TO_KEY = "startline_social_return_to";
const PROVIDER_KEY  = "startline_social_provider";
const RETRIED_KEY   = "startline_social_retried";

export async function startSocialSignIn(provider: SocialProvider, returnTo?: string) {
  try {
    sessionStorage.setItem(RETURN_TO_KEY, returnTo ?? window.location.pathname + window.location.search);
    sessionStorage.setItem(PROVIDER_KEY, provider);
  } catch {
  }
  if (isNative()) {
    const { startNativeSocialSignIn } = await import("./native-oauth");
    await startNativeSocialSignIn(provider);
    return;
  }
  await signInWithRedirect({ provider: AMPLIFY_PROVIDER[provider] });
}

function sanitiseReturnTo(value: string | null): string {
  return safeReturnPath(value, { blockedPrefixes: ["/auth/callback"] });
}

export function peekSocialReturnTo(): string {
  try {
    return sanitiseReturnTo(sessionStorage.getItem(RETURN_TO_KEY));
  } catch {
    return "/";
  }
}

export function takeSocialReturnTo(): string {
  let value: string | null = null;
  try {
    value = sessionStorage.getItem(RETURN_TO_KEY);
    sessionStorage.removeItem(RETURN_TO_KEY);
    sessionStorage.removeItem(PROVIDER_KEY);
    sessionStorage.removeItem(RETRIED_KEY);
  } catch {}
  return sanitiseReturnTo(value);
}

export function claimSocialRetry(): SocialProvider | null {
  try {
    if (sessionStorage.getItem(RETRIED_KEY)) return null;
    const provider = sessionStorage.getItem(PROVIDER_KEY);
    if (provider !== "google" && provider !== "apple") return null;
    sessionStorage.setItem(RETRIED_KEY, "1");
    return provider;
  } catch {
    return null;
  }
}

export type SocialCallbackPlan =
  | { kind: "retry"; provider: SocialProvider; returnTo: string }
  | { kind: "signed-in"; returnTo: string }
  | { kind: "error"; message: string };

export function planSocialCallback(failure: string | null): SocialCallbackPlan {
  if (!failure) {
    return { kind: "signed-in", returnTo: takeSocialReturnTo() };
  }
  if (isLinkedAccountRetry(failure)) {
    const provider = claimSocialRetry();
    if (provider) return { kind: "retry", provider, returnTo: peekSocialReturnTo() };
  }
  takeSocialReturnTo();
  return { kind: "error", message: socialSignInErrorMessage(failure) };
}

export function socialSignInErrorMessage(description: string): string {
  if (description.includes("STARTLINE_MFA_ACCOUNT")) {
    return "This account uses an authenticator app, so Google and Apple can't sign you in here. Sign in with your email and password, then connect Google or Apple under Login & security.";
  }
  if (description.includes("STARTLINE_FEDERATED_ACCOUNT")) {
    return "This email already signs in with Google or Apple. Use that button instead.";
  }
  if (description.includes("STARTLINE_LOOKUP_FAILED")) {
    return "We couldn't check your account just now. Please try again in a moment.";
  }
  if (/access_denied|cancel/i.test(description)) {
    return "Sign-in was cancelled.";
  }
  return "We couldn't sign you in. Please try again.";
}

export function isLinkedAccountRetry(description: string): boolean {
  return description.includes("Already found an entry for username");
}
