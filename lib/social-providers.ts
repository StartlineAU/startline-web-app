
export type SocialProvider = "google" | "apple";

export const SOCIAL_PROVIDERS: SocialProvider[] = ["google", "apple"];

const LABELS: Record<SocialProvider, string> = {
  google: "Google",
  apple: "Apple",
};

const COGNITO_NAMES: Record<SocialProvider, string> = {
  google: "Google",
  apple: "SignInWithApple",
};

export function socialProviderLabel(provider: SocialProvider): string {
  return LABELS[provider];
}

export function cognitoProviderName(provider: SocialProvider): string {
  return COGNITO_NAMES[provider];
}

export function socialProviderFromCognitoName(name: string): SocialProvider | null {
  return SOCIAL_PROVIDERS.find((provider) => COGNITO_NAMES[provider] === name) ?? null;
}

export function enabledSocialProviders(): SocialProvider[] {
  if (!process.env.NEXT_PUBLIC_COGNITO_DOMAIN) return [];
  return (process.env.NEXT_PUBLIC_SOCIAL_SIGN_IN ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter((p): p is SocialProvider => p === "google" || p === "apple");
}
