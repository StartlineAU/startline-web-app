import prisma from "@/lib/prisma";

export interface OwnedOrganisation {
  organiserId: string;
  name: string;
  otherMembers: number;
  registrations: number;
}

export interface OrganisationSummary {
  organiserId: string;
  name: string | null;
  role: "OWNER" | "MANAGER";
  owners: number;
  members: number;
  registrations: number;
}

export function organisationsBlockingDeletion(memberships: OrganisationSummary[]): OwnedOrganisation[] {
  return memberships
    .filter(m => m.role === "OWNER" && m.owners <= 1)
    .map(m => ({
      organiserId:   m.organiserId,
      name:          m.name ?? "Organisation",
      otherMembers:  Math.max(0, m.members - 1),
      registrations: m.registrations,
    }));
}

export function organisationDeletionBlocker(registrations: number): string | null {
  if (registrations === 0) return null;
  return "This organisation has taken entries, so its records have to be kept. Transfer ownership to another member, or contact support to close it.";
}

export async function organisationRegistrationCount(organiserId: string): Promise<number> {
  return prisma.registration.count({ where: { organiserId } });
}

export interface AccountDeletionStatus {
  blockers: OwnedOrganisation[];
  upcomingEntries: number;
}

export async function accountDeletionStatus(userId: string): Promise<AccountDeletionStatus> {
  const memberships = await prisma.organiserMember.findMany({
    where: { userId },
    select: {
      role: true,
      organiser: {
        select: {
          id: true,
          orgName: true,
          members: { select: { role: true } },
          _count: { select: { registrations: true } },
        },
      },
    },
  });

  const blockers = organisationsBlockingDeletion(memberships.map(m => ({
    organiserId:   m.organiser.id,
    name:          m.organiser.orgName,
    role:          m.role,
    owners:        m.organiser.members.filter(x => x.role === "OWNER").length,
    members:       m.organiser.members.length,
    registrations: m.organiser._count.registrations,
  })));

  const today = new Date().toISOString().slice(0, 10);
  const upcomingEntries = await prisma.registration.count({
    where: { userId, status: "CONFIRMED", event: { eventDate: { gte: today } } },
  });

  return { blockers, upcomingEntries };
}
