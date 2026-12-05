"use client";

import { useEffect } from "react";
import { Amplify } from "aws-amplify";
import "aws-amplify/auth/enable-oauth-listener";
import { CookieStorage } from "aws-amplify/utils";
import { cognitoUserPoolsTokenProvider } from "aws-amplify/auth/cognito";
import { amplifyConfig } from "@/lib/amplify-config";
import { authCookieDomain } from "@/lib/portal-domains";

Amplify.configure(amplifyConfig, { ssr: true });

const CURRENT_CLIENT_ID = process.env.NEXT_PUBLIC_COGNITO_CLIENT_ID ?? "";
const COGNITO_PREFIX = "CognitoIdentityServiceProvider";

const COOKIE_DAYS = 30;

const cookieDomain =
  typeof window === "undefined" ? undefined : authCookieDomain(window.location.hostname);

const MIGRATION_FLAG = "startline.cognito-cookie-domain.v1";

function adoptHostOnlyCognitoCookies() {
  if (!cookieDomain) return;
  try {
    if (window.localStorage.getItem(MIGRATION_FLAG)) return;
  } catch {
  }

  const secure = window.location.protocol === "https:" ? "; secure" : "";
  for (const raw of document.cookie.split(";").slice()) {
    const eq = raw.indexOf("=");
    if (eq < 0) continue;
    const name = raw.slice(0, eq).trim();
    if (!name.startsWith(COGNITO_PREFIX)) continue;
    const value = raw.slice(eq + 1);

    document.cookie =
      `${name}=${value}; path=/; domain=${cookieDomain}; max-age=${COOKIE_DAYS * 86400}; samesite=lax${secure}`;
    document.cookie = `${name}=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
  }

  try {
    window.localStorage.setItem(MIGRATION_FLAG, "1");
  } catch {
  }
}

if (typeof window !== "undefined") {
  adoptHostOnlyCognitoCookies();
  cognitoUserPoolsTokenProvider.setKeyValueStorage(
    new CookieStorage({
      domain: cookieDomain,
      path: "/",
      expires: COOKIE_DAYS,
      secure: window.location.protocol === "https:",
      sameSite: "lax",
    }),
  );
}

function clearStaleCognitoCookies() {
  const currentPrefix = `${COGNITO_PREFIX}.${CURRENT_CLIENT_ID}`;
  const scopes = cookieDomain ? ["", `; domain=${cookieDomain}`] : [""];
  document.cookie.split(";").forEach((cookie) => {
    const name = cookie.split("=")[0].trim();
    if (name.startsWith(COGNITO_PREFIX) && !name.startsWith(currentPrefix)) {
      for (const scope of scopes) {
        document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/${scope}`;
      }
    }
  });
}

export default function AmplifyProvider({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    clearStaleCognitoCookies();
  }, []);

  return <>{children}</>;
}
