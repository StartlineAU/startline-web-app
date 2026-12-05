import { decodeJWT } from "aws-amplify/auth";
import { cognitoUserPoolsTokenProvider } from "aws-amplify/auth/cognito";
import type { SocialProvider } from "./social-providers";


export const NATIVE_REDIRECT_URI = "com.startlineau.app://auth/callback";

const COGNITO_PROVIDER: Record<SocialProvider, string> = {
  google: "Google",
  apple: "SignInWithApple",
};

const SCOPES = ["openid", "email", "profile", "aws.cognito.signin.user.admin"];

const VERIFIER_KEY = "startline_native_oauth_verifier";
const STATE_KEY = "startline_native_oauth_state";

function cognitoDomain(): string {
  const domain = process.env.NEXT_PUBLIC_COGNITO_DOMAIN ?? "";
  if (!domain) throw new Error("Social sign-in is not configured.");
  return domain.replace(/^https?:\/\//, "");
}

function clientId(): string {
  return process.env.NEXT_PUBLIC_COGNITO_CLIENT_ID ?? "";
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomString(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64Url(bytes);
}

export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

export function authorizeUrl(provider: SocialProvider, state: string, challenge: string): string {
  const params = new URLSearchParams({
    identity_provider: COGNITO_PROVIDER[provider],
    redirect_uri: NATIVE_REDIRECT_URI,
    response_type: "code",
    client_id: clientId(),
    scope: SCOPES.join(" "),
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  return `https://${cognitoDomain()}/oauth2/authorize?${params.toString()}`;
}

export async function startNativeSocialSignIn(provider: SocialProvider): Promise<void> {
  const verifier = randomString(48);
  const state = randomString(24);
  const challenge = await pkceChallenge(verifier);
  localStorage.setItem(VERIFIER_KEY, verifier);
  localStorage.setItem(STATE_KEY, state);

  const { Browser } = await import("@capacitor/browser");
  await Browser.open({ url: authorizeUrl(provider, state, challenge), presentationStyle: "popover" });
}

export function nativeCallbackPath(url: string): string | null {
  if (!url.startsWith(NATIVE_REDIRECT_URI)) return null;
  const query = url.slice(NATIVE_REDIRECT_URI.length).replace(/^[/?]+/, "");
  const params = new URLSearchParams(query);
  params.set("native", "1");
  return `/auth/callback?${params.toString()}`;
}

export async function completeNativeSignIn(code: string, state: string): Promise<void> {
  const expectedState = localStorage.getItem(STATE_KEY);
  const verifier = localStorage.getItem(VERIFIER_KEY);
  localStorage.removeItem(STATE_KEY);
  localStorage.removeItem(VERIFIER_KEY);
  if (!verifier || !expectedState || expectedState !== state) {
    throw new Error("Sign-in state mismatch");
  }

  const res = await fetch(`https://${cognitoDomain()}/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId(),
      code,
      redirect_uri: NATIVE_REDIRECT_URI,
      code_verifier: verifier,
    }).toString(),
  });
  const body = (await res.json().catch(() => ({}))) as {
    access_token?: string; id_token?: string; refresh_token?: string; error?: string;
  };
  if (!res.ok || !body.access_token) {
    throw new Error(body.error ?? `Token exchange failed (${res.status})`);
  }

  const accessToken = decodeJWT(body.access_token);
  const issuedAt = (accessToken.payload.iat ?? 0) * 1000;
  await cognitoUserPoolsTokenProvider.tokenOrchestrator.setTokens({
    tokens: {
      accessToken,
      idToken: body.id_token ? decodeJWT(body.id_token) : undefined,
      refreshToken: body.refresh_token,
      clockDrift: issuedAt > 0 ? issuedAt - Date.now() : 0,
      username: String(accessToken.payload.username ?? "username"),
    },
  });
}
