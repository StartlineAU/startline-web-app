import { randomBytes } from "crypto";
import {
  CognitoIdentityProviderClient,
  AdminCreateUserCommand,
  AdminGetUserCommand,
  ListUsersCommand,
  UsernameExistsException,
} from "@aws-sdk/client-cognito-identity-provider";

const region     = process.env.NEXT_PUBLIC_AWS_REGION ?? "ap-southeast-2";
const userPoolId = process.env.NEXT_PUBLIC_COGNITO_USER_POOL_ID ?? "";
const client     = new CognitoIdentityProviderClient({ region });

function generateTempPassword(): string {
  const rand = randomBytes(8).toString("hex");
  return rand + "A!";
}

function subAttribute(attributes: { Name?: string; Value?: string }[] | undefined): string | null {
  return attributes?.find((attribute) => attribute.Name === "sub")?.Value ?? null;
}

export async function ensureAthleteCognitoUser(email: string): Promise<string | null> {
  const normalized = email.toLowerCase().trim();

  if (await findCognitoUserByEmail(normalized)) return null;

  try {
    const created = await client.send(new AdminCreateUserCommand({
      UserPoolId: userPoolId,
      Username: normalized,
      TemporaryPassword: generateTempPassword(),
      MessageAction: "SUPPRESS",
    }));
    return subAttribute(created.User?.Attributes);
  } catch (err) {
    if (err instanceof UsernameExistsException) return null;
    throw err;
  }
}

export async function findCognitoUserByEmail(
  email: string,
): Promise<{ username: string; status: string | null } | null> {
  const normalized = email.toLowerCase().trim();

  try {
    const result = await client.send(new AdminGetUserCommand({
      UserPoolId: userPoolId,
      Username: normalized,
    }));
    return { username: result.Username ?? normalized, status: result.UserStatus ?? null };
  } catch (err) {
    if ((err as { name?: string }).name !== "UserNotFoundException") throw err;
  }

  const escaped = normalized.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const result = await client.send(new ListUsersCommand({
    UserPoolId: userPoolId,
    Filter: `email = "${escaped}"`,
    Limit: 1,
  }));
  const user = result.Users?.[0];
  if (!user?.Username) return null;
  return { username: user.Username, status: user.UserStatus ?? null };
}

export async function getCognitoUserStatus(email: string): Promise<{ exists: boolean; status: string | null }> {
  const user = await findCognitoUserByEmail(email);
  if (!user) return { exists: false, status: null };
  return { exists: true, status: user.status === "UNCONFIRMED" ? "UNCONFIRMED" : "CONFIRMED" };
}
