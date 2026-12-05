import type { Prisma, RegistrationStatus } from "@prisma/client";

export const CAPACITY_COUNTING_STATUSES: RegistrationStatus[] = ["CONFIRMED"];

export function countsAgainstCapacity(status: RegistrationStatus): boolean {
  return CAPACITY_COUNTING_STATUSES.includes(status);
}

export const HOLDS_PLACE_WHERE: Prisma.RegistrationWhereInput = {
  OR: [
    { status: { in: CAPACITY_COUNTING_STATUSES } },
    { status: "REFUND_REQUESTED", supportTickets: { some: { status: { in: ["OPEN", "APPROVED"] } } } },
  ],
};
