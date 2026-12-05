import type { OrganiserRole } from "@prisma/client";

export function pickActiveMembership<T extends { organiserId: string; role: OrganiserRole }>(
  memberships: T[],
  activeId?: string | null,
): T | null {
  if (memberships.length === 0) return null;
  if (memberships.length === 1) return memberships[0];
  return (
    memberships.find((m) => m.organiserId === activeId) ??
    memberships.find((m) => m.role === "OWNER") ??
    memberships[0]
  );
}
