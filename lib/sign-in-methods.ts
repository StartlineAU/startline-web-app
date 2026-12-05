import { safeReturnPath } from "./safe-return-path";
import {
  SOCIAL_PROVIDERS,
  socialProviderFromCognitoName,
  socialProviderLabel,
  type SocialProvider,
} from "./social-providers";

export type CognitoAttribute = { Name?: string; Value?: string };

export type LinkedIdentity = {
  provider: SocialProvider;
  providerName: string;
  subject: string;
};

export type SignInMethod = {
  provider: SocialProvider;
  label: string;
  linked: boolean;
  enabled: boolean;
  canRemove: boolean;
};

export type SignInMethods = {
  hasPassword: boolean;
  mfaRequired: boolean;
  providers: SignInMethod[];
};

export type CognitoUserSnapshot = {
  userStatus: string | null;
  attributes: CognitoAttribute[];
  mfaEnabled?: boolean;
};

export function parseIdentities(value: string | undefined | null): LinkedIdentity[] {
  if (!value) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return [];
  }
  return parseIdentityEntries(parsed);
}

export function parseIdentityEntries(parsed: unknown): LinkedIdentity[] {
  if (!Array.isArray(parsed)) return [];

  const seen = new Set<SocialProvider>();
  const identities: LinkedIdentity[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const providerName = typeof record.providerName === "string" ? record.providerName : "";
    const subject = typeof record.userId === "string" ? record.userId : "";
    const provider = socialProviderFromCognitoName(providerName);
    if (!provider || !subject || seen.has(provider)) continue;
    seen.add(provider);
    identities.push({ provider, providerName, subject });
  }
  return identities;
}

export function identitiesFromSnapshot(snapshot: CognitoUserSnapshot): LinkedIdentity[] {
  const value = snapshot.attributes.find((attribute) => attribute.Name === "identities")?.Value;
  return parseIdentities(value);
}

export function identityFor(
  identities: LinkedIdentity[],
  provider: SocialProvider,
): LinkedIdentity | null {
  return identities.find((identity) => identity.provider === provider) ?? null;
}

export function hasPassword(userStatus: string | null): boolean {
  return userStatus !== "EXTERNAL_PROVIDER";
}

export function signInMethodsFromCognito(
  snapshot: CognitoUserSnapshot,
  enabledProviders: SocialProvider[] = [],
): SignInMethods {
  const identities = identitiesFromSnapshot(snapshot);
  const enabled = new Set(enabledProviders);
  const password = hasPassword(snapshot.userStatus);

  const usable = (password ? 1 : 0) + identities.length;
  const mayRemove = identities.length > 0 && usable > 1;

  return {
    hasPassword: password,
    mfaRequired: snapshot.mfaEnabled === true,
    providers: SOCIAL_PROVIDERS.map((provider) => {
      const linked = Boolean(identityFor(identities, provider));
      return {
        provider,
        label: socialProviderLabel(provider),
        linked,
        enabled: enabled.has(provider),
        canRemove: linked && mayRemove,
      };
    }),
  };
}

export function mayRemoveProvider(methods: SignInMethods, provider: SocialProvider): boolean {
  return methods.providers.find((method) => method.provider === provider)?.canRemove ?? false;
}

export function linkedProviders(methods: SignInMethods): SocialProvider[] {
  return methods.providers.filter((method) => method.linked).map((method) => method.provider);
}

export function canChangeEmail(methods: SignInMethods): boolean {
  return methods.hasPassword && linkedProviders(methods).length === 0;
}

export function canUseMfa(methods: SignInMethods): boolean {
  return methods.hasPassword;
}

export function linkErrorMessage(code: string | null): string | null {
  if (!code) return null;
  switch (code) {
    case "already-linked":
      return "That account is already connected to a different Startline account.";
    case "last-method":
      return "Connect another way to sign in before disconnecting this one.";
    case "cancelled":
      return "Connecting that account was cancelled.";
    case "rate-limited":
      return "Too many attempts. Please wait a few minutes and try again.";
    case "not-enabled":
      return "That sign-in provider is not available on this deployment.";
    case "unavailable":
      return "Sign-in methods cannot be managed in this environment.";
    case "step-up-required":
      return "Enter your password and a code from your authenticator app to connect this account.";
    default:
      return "We couldn't connect that account. Please try again.";
  }
}

export function safeReturnTo(value: unknown): string {
  return safeReturnPath(value, { blockedPrefixes: ["/auth/"] });
}
