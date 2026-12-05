import { NextRequest, NextResponse } from "next/server";
import { jwtVerify, createRemoteJWKSet } from "jose";
import type { JWTPayload } from "jose";
import {
  USER_DOMAIN,
  ORGANISER_DOMAIN,
  ADMIN_DOMAIN,
  portalsAreSplit,
} from "@/lib/portal-domains";
import { isLegalPath, publicSiteMode, servesWhileWaitlisted } from "@/lib/site-mode";
import { accessTokenIsForClient } from "@/lib/native-api-auth";
import { crossSiteWriteBlocked } from "@/lib/request-origin";
import { edgeProofMissing } from "@/lib/edge-proof";

const region   = process.env.NEXT_PUBLIC_AWS_REGION          ?? "";
const userPoolId = process.env.NEXT_PUBLIC_COGNITO_USER_POOL_ID ?? "";
const clientId   = process.env.NEXT_PUBLIC_COGNITO_CLIENT_ID    ?? "";

const cognitoDomain = `https://cognito-idp.${region}.amazonaws.com/${userPoolId}`;

const JWKS = createRemoteJWKSet(
  new URL(`${cognitoDomain}/.well-known/jwks.json`)
);

const ORGANISER_PROTECTED = [
  "/organiser/dashboard",
  "/organiser/listings",
  "/organiser/profile",
  "/organiser/members",
  "/organiser/new-listing",
  "/organiser/onboarding",
  "/organiser/payments",
  "/organiser/events",
];

const ADMIN_PROTECTED = [
  "/admin/dashboard",
  "/admin/events",
  "/admin/organisers",
  "/admin/reviews",
  "/admin/users",
  "/admin/registrations",
  "/admin/analytics",
  "/admin/audit",
  "/admin/payouts",
  "/admin/security",
];

async function getVerifiedPayload(req: NextRequest): Promise<JWTPayload | null> {
  const lastAuthUser = req.cookies.get(
    `CognitoIdentityServiceProvider.${clientId}.LastAuthUser`
  )?.value;
  if (!lastAuthUser) return null;

  const accessToken = (
    req.cookies.get(`CognitoIdentityServiceProvider.${clientId}.${lastAuthUser}.accessToken`)?.value ??
    req.cookies.get(`CognitoIdentityServiceProvider.${clientId}.${encodeURIComponent(lastAuthUser)}.accessToken`)?.value
  );
  if (!accessToken) return null;

  try {
    const { payload } = await jwtVerify(accessToken, JWKS, {
      issuer: cognitoDomain,
      algorithms: ["RS256"],
    });
    return accessTokenIsForClient(payload as Record<string, unknown>, clientId) ? payload : null;
  } catch {
    return null;
  }
}

function isAdmin(payload: JWTPayload): boolean {
  const groups = (payload["cognito:groups"] as string[] | undefined) ?? [];
  return groups.includes("admins");
}

function isSitePreviewer(payload: JWTPayload): boolean {
  return isAdmin(payload);
}

function withPrivateNoStore(res: NextResponse): NextResponse {
  res.headers.set("Cache-Control", "private, no-store, max-age=0, must-revalidate");
  res.headers.set("Vary", "Cookie");
  return res;
}

function withNoIndexOnNonProduction(res: NextResponse, host: string): NextResponse {
  if (!portalsAreSplit(host)) {
    res.headers.set("X-Robots-Tag", "noindex, nofollow");
  }
  return res;
}

function waitlistResponse(req: NextRequest, pathname: string): NextResponse {
  if (isLegalPath(pathname)) {
    return NextResponse.rewrite(new URL(`/waitlist${pathname}`, req.url));
  }
  return NextResponse.rewrite(new URL("/waitlist", req.url));
}

function servesPortalInfrastructure(pathname: string): boolean {
  return (
    pathname.startsWith("/auth") ||
    pathname.startsWith("/api") ||
    pathname.startsWith("/_next") ||
    pathname.startsWith("/images") ||
    pathname.startsWith("/favicon")
  );
}

async function routeSingleHost(req: NextRequest, pathname: string): Promise<NextResponse> {
  if (pathname === "/organiser" || pathname === "/organiser-landing") {
    return NextResponse.rewrite(new URL("/organiser-landing", req.url));
  }

  if (ORGANISER_PROTECTED.some((p) => pathname.startsWith(p))) {
    const payload = await getVerifiedPayload(req);
    if (!payload) return NextResponse.redirect(new URL("/", req.url));
    return NextResponse.next();
  }

  if (ADMIN_PROTECTED.some((p) => pathname.startsWith(p))) {
    const payload = await getVerifiedPayload(req);
    if (!payload || !isAdmin(payload)) {
      return NextResponse.redirect(new URL("/admin/login", req.url));
    }
    return NextResponse.next();
  }

  return NextResponse.next();
}

async function handleRequest(req: NextRequest) {
  if (edgeProofMissing(req.nextUrl.pathname, req.headers)) {
    return new NextResponse("Forbidden", { status: 403 });
  }

  if (crossSiteWriteBlocked({
    method: req.method,
    pathname: req.nextUrl.pathname,
    host: req.headers.get("host") ?? "",
    origin: req.headers.get("origin"),
    authorization: req.headers.get("authorization"),
    protocol: req.nextUrl.protocol,
  })) {
    return NextResponse.json({ error: "Cross-site request refused." }, { status: 403 });
  }

  if (process.env.NODE_ENV === "development") {
    const bypass = req.cookies.get("__e2e_bypass")?.value;
    if (bypass) return NextResponse.next();
  }

  const { pathname } = req.nextUrl;
  const host = req.headers.get("host") ?? "";

  if (pathname === "/waitlist" || pathname.startsWith("/waitlist/")) {
    return NextResponse.next();
  }

  if (host === ORGANISER_DOMAIN) {
    if (
      publicSiteMode() === "waitlist" &&
      !servesPortalInfrastructure(pathname) &&
      pathname !== "/organiser/invite"
    ) {
      const payload = await getVerifiedPayload(req);
      if (!payload) return waitlistResponse(req, pathname);
    }

    if (pathname === "/" || pathname === "/organiser") {
      return NextResponse.rewrite(new URL("/organiser-landing", req.url));
    }

    if (ORGANISER_PROTECTED.some((p) => pathname.startsWith(p))) {
      const payload = await getVerifiedPayload(req);
      if (!payload) return NextResponse.redirect(new URL("/organiser-landing", req.url));
      return NextResponse.next();
    }

    if (
      !pathname.startsWith("/organiser") &&
      !pathname.startsWith("/auth") &&
      !pathname.startsWith("/_next") &&
      !pathname.startsWith("/api") &&
      !pathname.startsWith("/images") &&
      !pathname.startsWith("/favicon")
    ) {
      return NextResponse.redirect(new URL(`https://${USER_DOMAIN}`));
    }

    return NextResponse.next();
  }

  if (host === ADMIN_DOMAIN) {
    if (
      publicSiteMode() === "waitlist" &&
      pathname !== "/admin/login" &&
      !servesPortalInfrastructure(pathname)
    ) {
      const payload = await getVerifiedPayload(req);
      if (!payload || !isSitePreviewer(payload)) {
        return waitlistResponse(req, pathname);
      }
    }

    if (ADMIN_PROTECTED.some((p) => pathname.startsWith(p))) {
      const payload = await getVerifiedPayload(req);
      if (!payload || !isAdmin(payload)) {
        return NextResponse.redirect(new URL("/admin/login", req.url));
      }
      return NextResponse.next();
    }

    return NextResponse.next();
  }

  if (host === USER_DOMAIN || host === `www.${USER_DOMAIN}`) {
    if (servesWhileWaitlisted(pathname)) {
      return NextResponse.next();
    }

    if (publicSiteMode() === "live") {
      return routeSingleHost(req, pathname);
    }

    const payload = await getVerifiedPayload(req);
    if (payload && isSitePreviewer(payload)) {
      const res = await routeSingleHost(req, pathname);
      return res.headers.get("location") ? res : withPrivateNoStore(res);
    }

    return waitlistResponse(req, pathname);
  }

  return routeSingleHost(req, pathname);
}

export async function middleware(req: NextRequest) {
  const res = await handleRequest(req);
  return withNoIndexOnNonProduction(res, req.headers.get("host") ?? "");
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|images/|favicon.ico).*)",
  ],
};
