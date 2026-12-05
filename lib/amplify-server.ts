import { cookies, headers } from "next/headers";
import { jwtVerify, createRemoteJWKSet } from "jose";
import type { OrganiserRole } from "@prisma/client";
import prisma from "./prisma";
import { pickActiveMembership } from "./active-organiser";
import { nativeSessionFromClaims } from "./native-api-auth";
import { resolveUserRow } from "./user-session";
import { adminHasAuthenticator } from "./admin-mfa";

export type ServerSession = {
  sub:          string;
  username?:    string;
  email:        string;
  groups:       string[];
  phoneNumber?: string;
  birthdate?:   string;
  name?:         string;
  emailTrusted?: boolean;
  authTime?:     number;
  bypass?: string;
};

export type UserSession = {
  sub:          string;
  email:        string;
  name:         string | null;
  phoneNumber?: string;
  birthdate?:   string;
};

export type OrganiserSession = {
  sub:      string;
  email:    string;
  status:   string;
  verified: boolean;
  role:     OrganiserRole;
};

export type OrganiserMembership = {
  organiserId:   string;
  organiserName: string | null;
  role:          OrganiserRole;
};

export type AdminSession = {
  sub:   string;
  email: string;
  name:  string | null;
};

const region   = process.env.NEXT_PUBLIC_AWS_REGION          ?? "";
const userPoolId = process.env.NEXT_PUBLIC_COGNITO_USER_POOL_ID ?? "";
const clientId   = process.env.NEXT_PUBLIC_COGNITO_CLIENT_ID    ?? "";

const cognitoDomain = `https://cognito-idp.${region}.amazonaws.com/${userPoolId}`;

const JWKS = createRemoteJWKSet(
  new URL(`${cognitoDomain}/.well-known/jwks.json`)
);

async function verifyToken(token: string) {
  const { payload } = await jwtVerify(token, JWKS, {
    issuer: cognitoDomain,
    algorithms: ["RS256"],
  });
  return payload;
}

type BearerCredentials = {
  present: boolean;
  accessToken?: string;
  idToken?: string;
};

async function readBearerCredentials(): Promise<BearerCredentials> {
  try {
    const requestHeaders = await headers();
    const authorization = requestHeaders.get("authorization");
    if (!authorization) return { present: false };

    const match = /^Bearer\s+(.+)$/i.exec(authorization);
    if (!match) return { present: true };

    return {
      present: true,
      accessToken: match[1],
      idToken: requestHeaders.get("x-id-token") ?? undefined,
    };
  } catch {
    return { present: false };
  }
}

async function getBearerSession(): Promise<{
  present: boolean;
  session: ServerSession | null;
}> {
  const credentials = await readBearerCredentials();
  if (!credentials.present) return { present: false, session: null };
  if (!credentials.accessToken) return { present: true, session: null };

  try {
    const accessPayload = await verifyToken(credentials.accessToken);
    let idPayload = null;
    if (credentials.idToken) {
      idPayload = await verifyToken(credentials.idToken);
    }

    const native = nativeSessionFromClaims(
      accessPayload as Record<string, unknown>,
      idPayload as Record<string, unknown> | null,
      clientId,
    );
    if (!native) return { present: true, session: null };

    return {
      present: true,
      session: {
        ...native,
        bypass: undefined,
      },
    };
  } catch {
    return { present: true, session: null };
  }
}

export async function getRequestAccessToken(): Promise<string | null> {
  const credentials = await readBearerCredentials();
  if (credentials.present) return credentials.accessToken ?? null;

  const cookieStore = await cookies();
  const lastAuthUser = cookieStore.get(
    `CognitoIdentityServiceProvider.${clientId}.LastAuthUser`
  )?.value;
  if (!lastAuthUser) return null;
  return (
    cookieStore.get(`CognitoIdentityServiceProvider.${clientId}.${lastAuthUser}.accessToken`)?.value ??
    cookieStore.get(`CognitoIdentityServiceProvider.${clientId}.${encodeURIComponent(lastAuthUser)}.accessToken`)?.value ??
    null
  );
}

export async function getServerSession(): Promise<ServerSession | null> {
  if (process.env.NODE_ENV === "development") {
    const cookieStore = await cookies().catch(() => null);
    const bypass = cookieStore?.get("__e2e_bypass")?.value;
    if (bypass) {
      const identities: Record<string, ServerSession> = {
        "1":        { sub: "dev-bypass-organiser", email: "sarah.mitchell@startline.test",  groups: ["admins"] },
        "organiser": { sub: "dev-bypass-organiser", email: "sarah.mitchell@startline.test",  groups: [] },
        "member":   { sub: "dev-bypass-member",    email: "tom.whitfield@startline.test",   groups: [] },
        "admin":    { sub: "dev-bypass-admin",     email: "marcus.stirling@startline.test", groups: ["admins"] },
        "user":     { sub: "dev-bypass-user",      email: "jade.nguyen@startline.test",      groups: [] },
        "avery":    { sub: "dev-bypass-avery-quinn", email: "avery.quinn@startline.test",    groups: [] },
        "athlete":  { sub: "dev-bypass-harper-jones", email: "harper.jones@startline.test", groups: [] },
        "profile":  { sub: "dev-bypass-profile-test", email: "profile.test@startline.test", groups: [] },
        "teammate": { sub: "dev-bypass-teammate-test", email: "teammate.test@startline.test", groups: [] },
        "noabn":    { sub: "dev-bypass-noabn-test",   email: "noabn.organiser@startline.test", groups: [] },
        "suspended": { sub: "dev-bypass-suspended-test", email: "suspended.organiser@startline.test", groups: [] },
        "social":   { sub: "dev-bypass-social-test",  email: "social.test@startline.test", groups: [] },
        "apple":    { sub: "dev-bypass-apple-test",   email: "apple.test@startline.test",  groups: [] },
        "linked":   { sub: "dev-bypass-linked-test",  email: "linked.test@startline.test", groups: [] },
      };
      const identity = identities[bypass];
      if (identity) return { ...identity, bypass };
    }
  }

  const bearer = await getBearerSession();
  if (bearer.present) return bearer.session;

  try {
    const cookieStore = await cookies();

    const lastAuthUser = cookieStore.get(
      `CognitoIdentityServiceProvider.${clientId}.LastAuthUser`
    )?.value;
    if (!lastAuthUser) return null;

    const accessToken = (
      cookieStore.get(`CognitoIdentityServiceProvider.${clientId}.${lastAuthUser}.accessToken`)?.value ??
      cookieStore.get(`CognitoIdentityServiceProvider.${clientId}.${encodeURIComponent(lastAuthUser)}.accessToken`)?.value
    );
    if (!accessToken) return null;

    const idToken = (
      cookieStore.get(`CognitoIdentityServiceProvider.${clientId}.${lastAuthUser}.idToken`)?.value ??
      cookieStore.get(`CognitoIdentityServiceProvider.${clientId}.${encodeURIComponent(lastAuthUser)}.idToken`)?.value
    );
    if (!idToken) return null;

    const accessPayload = await verifyToken(accessToken);
    const idPayload = await verifyToken(idToken);

    const session = nativeSessionFromClaims(
      accessPayload as Record<string, unknown>,
      idPayload as Record<string, unknown>,
      clientId,
    );
    if (!session) return null;

    return { ...session, bypass: undefined };
  } catch {
    return null;
  }
}

export async function getUserSession(): Promise<UserSession | null> {
  const cognitoSession = await getServerSession();
  if (!cognitoSession) return null;

  try {
    const user = await resolveUserRow(cognitoSession);
    if (!user) return null;
    return {
      sub: user.id,
      email: user.email,
      name: user.name,
      phoneNumber: cognitoSession.phoneNumber,
      birthdate: cognitoSession.birthdate,
    };
  } catch {
    return null;
  }
}

const ACTIVE_ORG_COOKIE = "startline_active_org";

export async function getOrganiserSession(
  cognitoSession?: ServerSession | null,
): Promise<OrganiserSession | null> {
  try {
    return await resolveOrganiserSession(cognitoSession);
  } catch {
    return null;
  }
}

export async function resolveOrganiserSession(
  cognitoSession?: ServerSession | null,
): Promise<OrganiserSession | null> {
  cognitoSession ??= await getServerSession();
  if (!cognitoSession) return null;

  const user = await prisma.user.findUnique({
    where: { cognitoSub: cognitoSession.sub, isBanned: false },
    include: {
      memberships: {
        include: {
          organiser: {
            select: { id: true, email: true, status: true, verified: true },
          },
        },
        orderBy: { createdAt: "asc" },
      },
    },
  });
  if (!user || user.memberships.length === 0) return null;

  const activeId = (await cookies()).get(ACTIVE_ORG_COOKIE)?.value;
  const picked = pickActiveMembership(
    user.memberships.map((m) => ({ organiserId: m.organiser.id, role: m.role })),
    activeId,
  );
  const membership =
    user.memberships.find((m) => m.organiser.id === picked?.organiserId) ??
    user.memberships[0];

  const organiser = membership.organiser;
  return {
    sub:      organiser.id,
    email:    organiser.email,
    status:   String(organiser.status),
    verified: organiser.verified,
    role:     membership.role,
  };
}

export async function getOrganiserMemberships(): Promise<OrganiserMembership[] | null> {
  const cognitoSession = await getServerSession();
  if (!cognitoSession) return null;

  try {
    const user = await prisma.user.findUnique({
      where: { cognitoSub: cognitoSession.sub, isBanned: false },
      select: {
        memberships: {
          select: {
            role:       true,
            organiser:  { select: { id: true, orgName: true } },
          },
          orderBy: { createdAt: "asc" },
        },
      },
    });
    if (!user) return null;

    return user.memberships.map((m) => ({
      organiserId:   m.organiser.id,
      organiserName: m.organiser.orgName,
      role:          m.role,
    }));
  } catch {
    return null;
  }
}

export async function getOrganiserRole(organiserId: string): Promise<OrganiserRole | null> {
  const cognitoSession = await getServerSession();
  if (!cognitoSession) return null;

  try {
    const membership = await prisma.organiserMember.findFirst({
      where: {
        organiserId,
        user: { cognitoSub: cognitoSession.sub, isBanned: false },
      },
      select: { role: true },
    });
    return membership?.role ?? null;
  } catch {
    return null;
  }
}

export async function getAdminSession(): Promise<AdminSession | null> {
  const cognitoSession = await getServerSession();
  if (!cognitoSession) return null;
  if (!cognitoSession.groups.includes("admins")) return null;
  if (!(await adminHasAuthenticator(cognitoSession))) return null;

  try {
    return await resolveAdminRow(cognitoSession);
  } catch {
    return null;
  }
}

export async function resolveAdminRow(session: ServerSession): Promise<AdminSession | null> {
  const select = { id: true, email: true, name: true } as const;
  const toSession = (row: { id: string; email: string; name: string | null }) =>
    ({ sub: row.id, email: row.email, name: row.name });

  const bySub = await prisma.admin.findUnique({ where: { cognitoSub: session.sub }, select });
  if (bySub) return toSession(bySub);

  const email = session.email;
  if (!email) return null;

  if (session.bypass) {
    const seeded = await prisma.admin.findUnique({ where: { email }, select });
    return seeded ? toSession(seeded) : null;
  }

  if (!session.emailTrusted) return null;

  const row = await prisma.admin.upsert({
    where:  { email },
    update: { cognitoSub: session.sub },
    create: { cognitoSub: session.sub, email },
    select,
  });
  return toSession(row);
}
