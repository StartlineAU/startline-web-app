import {
  CognitoIdentityProviderClient,
  ListUsersInGroupCommand,
} from "@aws-sdk/client-cognito-identity-provider";

const region = process.env.NEXT_PUBLIC_AWS_REGION ?? "ap-southeast-2";
const client = new CognitoIdentityProviderClient({ region });

const ADMIN_GROUP = "admins";

const UNDELIVERABLE_TLDS = [".test", ".example", ".invalid", ".localhost"];

export function adminReviewRecipients(emails: (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  for (const raw of emails) {
    const email = raw?.trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) continue;
    if (UNDELIVERABLE_TLDS.some((tld) => email.endsWith(tld))) continue;
    seen.add(email);
  }
  return [...seen];
}

type AdminGroupUser = {
  Enabled?: boolean;
  Attributes?: { Name?: string; Value?: string }[];
};

export async function listAdminReviewRecipients(): Promise<string[]> {
  const userPoolId = process.env.NEXT_PUBLIC_COGNITO_USER_POOL_ID ?? "";
  if (!userPoolId) {
    console.warn("NEXT_PUBLIC_COGNITO_USER_POOL_ID not configured — skipping admin email notification");
    return [];
  }

  try {
    const emails: (string | undefined)[] = [];
    let nextToken: string | undefined;

    do {
      const page = await client.send(
        new ListUsersInGroupCommand({
          UserPoolId: userPoolId,
          GroupName: ADMIN_GROUP,
          NextToken: nextToken,
        }),
      );

      for (const user of (page.Users ?? []) as AdminGroupUser[]) {
        if (user.Enabled === false) continue;
        const email = user.Attributes?.find((attribute) => attribute.Name === "email")?.Value;
        if (email) emails.push(email);
      }

      nextToken = page.NextToken;
    } while (nextToken);

    return adminReviewRecipients(emails);
  } catch (err) {
    console.error("Cognito admin recipient lookup failed:", err);
    return [];
  }
}
