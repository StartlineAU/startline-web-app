export function isOwnEntry(
  entry: { athleteUserId: string | null; athleteEmail: string; detailsPending: boolean },
  account: { sub: string; email: string },
): boolean {
  if (entry.athleteUserId) return entry.athleteUserId === account.sub;
  return !entry.detailsPending && entry.athleteEmail.toLowerCase() === account.email.toLowerCase();
}

export function canRequestRefund(
  entry: { userId: string | null; athleteUserId: string | null; athleteEmail: string; detailsPending: boolean },
  account: { sub: string; email: string },
): boolean {
  return entry.userId === account.sub || isOwnEntry(entry, account);
}

export function ownEntryWhere(account: { sub: string; email: string }) {
  return {
    OR: [
      { athleteUserId: account.sub },
      {
        athleteUserId: null,
        detailsPending: false,
        athleteEmail: { equals: account.email, mode: "insensitive" as const },
      },
    ],
  };
}
