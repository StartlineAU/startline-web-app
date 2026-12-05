
export const PASSWORD_RESET_NOTICE = "Password updated. Sign in with your new password.";

export function signInAfterResetHref(path: string, email: string): string {
  const params = new URLSearchParams({ signin: "true", reset: "1" });
  const trimmed = email.trim();
  if (trimmed) params.set("email", trimmed);
  return `${path}?${params.toString()}`;
}

export interface SignInRequest {
  email: string;
  afterReset: boolean;
}

export function readSignInRequest(search: string): SignInRequest | null {
  const params = new URLSearchParams(search);
  if (params.get("signin") !== "true") return null;
  return {
    email: params.get("email")?.trim() ?? "",
    afterReset: params.get("reset") === "1",
  };
}
