import { CognitoIdentityProviderClient } from "@aws-sdk/client-cognito-identity-provider";
import { getRequestAccessToken } from "./amplify-server";

const region = process.env.NEXT_PUBLIC_AWS_REGION ?? "ap-southeast-2";

export const cognito = new CognitoIdentityProviderClient({ region });

export async function getAccessToken(): Promise<string | null> {
  return getRequestAccessToken();
}

export function describeCognitoError(err: unknown): { status: number; error: string } {
  const name = err instanceof Error ? err.name : "";
  switch (name) {
    case "NotAuthorizedException":
      return { status: 400, error: "Your current password is incorrect." };
    case "InvalidPasswordException":
      return { status: 400, error: "That password does not meet the requirements." };
    case "CodeMismatchException":
    case "EnableSoftwareTokenMFAException":
      return { status: 400, error: "That code did not match. Check it and try again." };
    case "ExpiredCodeException":
      return { status: 400, error: "That code has expired. Request a new one." };
    case "AliasExistsException":
    case "UsernameExistsException":
      return { status: 409, error: "That email address is already used by another account." };
    case "InvalidParameterException":
      return { status: 400, error: "That does not look like a valid email address." };
    case "LimitExceededException":
    case "TooManyRequestsException":
      return { status: 429, error: "Too many attempts. Please wait a few minutes and try again." };
    default:
      console.error("Cognito request failed:", err);
      return { status: 500, error: "Something went wrong. Please try again." };
  }
}
