export async function resolveSignInUsername(email: string): Promise<string> {
  try {
    const res = await fetch("/api/user/signin-username", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
    if (!res.ok) return email;
    const data = (await res.json().catch(() => ({}))) as { username?: unknown };
    return typeof data.username === "string" && data.username ? data.username : email;
  } catch {
    return email;
  }
}
