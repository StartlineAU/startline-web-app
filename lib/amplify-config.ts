import { ResourcesConfig } from "aws-amplify";

const poolId   = process.env.NEXT_PUBLIC_COGNITO_USER_POOL_ID ?? "";
const clientId = process.env.NEXT_PUBLIC_COGNITO_CLIENT_ID    ?? "";
const domain   = process.env.NEXT_PUBLIC_COGNITO_DOMAIN       ?? "";

function oauthConfig() {
  if (!domain || typeof window === "undefined") return undefined;
  const origin = window.location.origin;
  return {
    domain,
    scopes: ["openid", "email", "profile", "aws.cognito.signin.user.admin"],
    redirectSignIn: [`${origin}/auth/callback`],
    redirectSignOut: [`${origin}/`],
    responseType: "code" as const,
  };
}

export const amplifyConfig: ResourcesConfig = {
  Auth: {
    Cognito: {
      userPoolId: poolId,
      userPoolClientId: clientId,
      loginWith: { email: true, oauth: oauthConfig() },
      authenticationFlowType: "USER_SRP_AUTH",
    },
  },
} as ResourcesConfig;
