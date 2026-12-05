import { getAdminSession, getOrganiserSession, getUserSession } from "@/lib/amplify-server";
import type { UploadType } from "@/lib/upload-limits";

export async function uploadOwner(type: UploadType): Promise<{ sub: string } | null> {
  if (type === "avatar") {
    const user = await getUserSession();
    return user ? { sub: user.sub } : null;
  }

  const organiser = await getOrganiserSession();
  if (organiser && organiser.status !== "SUSPENDED") return { sub: organiser.sub };

  const admin = await getAdminSession();
  return admin ? { sub: admin.sub } : null;
}

export const PENDING_PREFIX = "pending";
export const SERVED_PREFIX = "uploads";

export function pendingKey(sub: string, type: UploadType, filename: string): string {
  return `${PENDING_PREFIX}/${sub}/${type}/${filename}`;
}

export function servedKeyFor(pending: string): string {
  return `${SERVED_PREFIX}/${pending.slice(PENDING_PREFIX.length + 1)}`;
}
