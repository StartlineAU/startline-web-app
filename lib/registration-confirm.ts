import { randomUUID } from "crypto";
import { describeTiersWithDates, parseTiers } from "@/lib/refund-policy";
import { receiptRefundNotes } from "@/lib/refund-itemisation";
import type { Prisma, RegistrationStatus } from "@prisma/client";
import prisma from "@/lib/prisma";
import { entryClaimUrl, entryRefundUrl, sendRegistrationConfirmationEmail, sendTeamDetailsNeededEmail } from "@/lib/email";
import { signEntryClaim, signEntryRefund } from "@/lib/entry-claim-token";
import { googleCalendarUrl } from "@/lib/email-format";
import { formatEventPlace } from "@/lib/event-place";
import { getCapacityError, hasCappedWave } from "@/lib/registration-capacity";
import { lockEventEntries } from "@/lib/event-entry-lock";
import { HOLDS_PLACE_WHERE } from "@/lib/registration-status";
import {
  createEmptyParticipant,
  expandCompactParticipant,
  athleteNameFromParticipant,
  splitFullName,
  type CompactParticipant,
  type RegistrationFormData,
} from "@/lib/registration-form";
import { ensureAthleteCognitoUser } from "@/lib/athlete-accounts";
import {
  confirmedUnitsByWave,
  pendingMemberName,
  pendingMemberNumbers,
  requestedUnitsByWave,
  type OrderTeam,
} from "@/lib/team-tickets";
import { findTakenTeamNames } from "@/lib/team-entries";
import { BLOCKED_ENTRY_MESSAGE, findOrganiserBlock } from "@/lib/organiser-blocks";
import { reportCaught } from "@/lib/error-reporting";

export interface PricedEntry {
  participant: CompactParticipant;
  waveLabel: string | null;
  priceCents: number;
  platformFeeCents: number;
  stripeFeeCents?: number;
  team?: number;
}

export interface ConfirmEvent {
  id: string;
  title: string;
  feeStructure: string;
  waves: unknown;
  cap: number | null;
  eventDate: string;
  startTime: string;
  venue: string;
  city: string;
  state: string;
  startsAtUtc?: Date | string | null;
  refundTiers?: unknown;
  endsAtUtc?: Date | string | null;
}

const formatCents = (c: number) => `$${(c / 100).toFixed(2)}`;
const normalizeEmail = (email: string | undefined) => (email ?? "").trim().toLowerCase();

export const RSVP_DUPLICATE_STATUSES: RegistrationStatus[] = ["CONFIRMED", "REFUND_REQUESTED"];

export function entryIdentityKey(email: string, first: string, last: string, dob: string): string {
  return `${normalizeEmail(email)}|${first.trim().toLowerCase()}|${last.trim().toLowerCase()}|${dob}`;
}

export function rsvpParticipantFromSession(session: { email: string; name?: string | null }): RegistrationFormData {
  const accountName = session.name?.trim() || session.email;
  const { firstName, lastName } = splitFullName(accountName);
  return {
    ...createEmptyParticipant(),
    firstName: firstName || accountName,
    lastName,
    email: session.email,
    waiverAccepted: true,
  };
}

export async function findBlockingRsvpRegistration(opts: {
  eventId: string;
  userId: string;
  participant: RegistrationFormData;
}): Promise<{ id: string } | null> {
  const existingForAccount = await prisma.registration.findFirst({
    where: {
      eventId: opts.eventId,
      userId: opts.userId,
      status: { in: RSVP_DUPLICATE_STATUSES },
    },
    select: { id: true },
  });
  if (existingForAccount) return existingForAccount;

  const email = normalizeEmail(opts.participant.email);
  if (!email) return null;

  const existing = await prisma.registration.findMany({
    where: {
      eventId: opts.eventId,
      status: { in: RSVP_DUPLICATE_STATUSES },
      athleteEmail: { in: [email], mode: "insensitive" },
    },
    select: {
      id: true,
      athleteEmail: true,
      firstName: true,
      lastName: true,
      dateOfBirth: true,
    },
  });
  const key = entryIdentityKey(
    opts.participant.email,
    opts.participant.firstName,
    opts.participant.lastName,
    opts.participant.dateOfBirth,
  );
  return (
    existing.find(
      (row) =>
        entryIdentityKey(
          row.athleteEmail,
          row.firstName ?? "",
          row.lastName ?? "",
          row.dateOfBirth ?? "",
        ) === key,
    ) ?? null
  );
}

export async function ensureParticipantUsers(
  entries: PricedEntry[],
): Promise<Record<string, string>> {
  const userIdByEmail: Record<string, string> = {};
  const seen = new Set<string>();
  for (const { participant } of entries) {
    if (participant.pnd) continue;
    const email = normalizeEmail(participant.em);
    if (!email || seen.has(email)) continue;
    seen.add(email);

    try {
      const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
      if (existing) continue;

      const cognitoSub = await ensureAthleteCognitoUser(email);
      if (!cognitoSub) continue;

      const name = athleteNameFromParticipant(participant);
      const user = await prisma.user.create({
        data: { email, name: name || undefined, cognitoSub },
        select: { id: true },
      });
      userIdByEmail[email] = user.id;
    } catch (err) {
      console.error("Guest account creation failed:", err);
      reportCaught(err, "registration:guest-account");
    }
  }
  return userIdByEmail;
}

export type ConfirmOutcome =
  | { ok: true; registrationIds: string[]; alreadyRecorded?: boolean }
  | { ok: false; error: string; reason: "capacity" | "duplicate" | "stale" | "blocked" };

export async function insertConfirmedRegistrations(opts: {
  event: ConfirmEvent;
  organiserId: string;
  entries: PricedEntry[];
  buyerUserId: string;
  userIdByEmail: Record<string, string>;
  stripePaymentIntentId: string | null;
  termsAccepted: boolean;
  rejectExistingEntries?: boolean;
  rejectExistingUserEntries?: boolean;
  duplicateStatuses?: RegistrationStatus[];
  teams?: OrderTeam[];
  beforeInsert?: (tx: Prisma.TransactionClient) => Promise<string | null>;
  afterInsert?: () => Promise<void>;
}): Promise<ConfirmOutcome> {
  const { event, organiserId, entries, buyerUserId, userIdByEmail, stripePaymentIntentId } = opts;
  const waves = Array.isArray(event.waves) ? (event.waves as { label: string; qty?: number }[]) : [];
  const registrationIds = entries.map(() => randomUUID());
  const duplicateStatus = opts.duplicateStatuses
    ? { in: opts.duplicateStatuses }
    : { notIn: ["CANCELLED", "REMOVED"] as RegistrationStatus[] };

  return prisma.$transaction(async (tx) => {
    await lockEventEntries(tx, event.id);

    if (stripePaymentIntentId) {
      const recorded = await tx.registration.count({ where: { stripePaymentIntentId } });
      if (recorded > 0) return { ok: true as const, registrationIds: [], alreadyRecorded: true };
    }

    if (opts.beforeInsert) {
      const stale = await opts.beforeInsert(tx);
      if (stale) return { ok: false as const, reason: "stale" as const, error: stale };
    }

    const block = await findOrganiserBlock(
      organiserId,
      {
        userIds: [buyerUserId, ...Object.values(userIdByEmail)],
        emails: entries.filter((e) => !e.participant.pnd).map((e) => e.participant.em),
      },
      tx,
    );
    if (block) return { ok: false as const, reason: "blocked" as const, error: BLOCKED_ENTRY_MESSAGE };

    if (opts.rejectExistingUserEntries && buyerUserId) {
      const existingForAccount = await tx.registration.findFirst({
        where: { eventId: event.id, userId: buyerUserId, status: duplicateStatus },
        select: { id: true },
      });
      if (existingForAccount) {
        return {
          ok: false as const,
          reason: "duplicate" as const,
          error: "You are already registered for this event.",
        };
      }
    }

    if (opts.rejectExistingEntries) {
      const named = entries.filter((e) => !e.participant.pnd);
      const emails = [...new Set(named.map((e) => normalizeEmail(e.participant.em)).filter(Boolean))];
      const existing = await tx.registration.findMany({
        where: { eventId: event.id, status: duplicateStatus, athleteEmail: { in: emails, mode: "insensitive" } },
        select: { athleteEmail: true, firstName: true, lastName: true, dateOfBirth: true },
      });
      const taken = new Set(
        existing.map((r) =>
          entryIdentityKey(r.athleteEmail, r.firstName ?? "", r.lastName ?? "", r.dateOfBirth ?? ""),
        ),
      );
      for (const { participant } of named) {
        const key = entryIdentityKey(participant.em, participant.fn, participant.ln, participant.dob);
        if (taken.has(key)) {
          return {
            ok: false as const,
            reason: "duplicate" as const,
            error: `${athleteNameFromParticipant(participant)} is already registered for this event.`,
          };
        }
        taken.add(key);
      }
    }

    const teams = opts.teams ?? [];
    if (teams.length > 0) {
      const taken = await findTakenTeamNames(event.id, teams.map((t) => t.name), tx);
      if (taken) {
        return {
          ok: false as const,
          reason: "duplicate" as const,
          error: `A team called "${taken}" is already entered in this event.`,
        };
      }
    }

    const requestedByWave = requestedUnitsByWave(entries);
    const usedLabels = Object.keys(requestedByWave);
    const needsCapCheck = event.cap != null;
    const needsWaveCheck = hasCappedWave(waves, usedLabels);
    const confirmedTotal = needsCapCheck
      ? await tx.registration.count({ where: { eventId: event.id, ...HOLDS_PLACE_WHERE } })
      : 0;
    const confirmedRows = needsWaveCheck
      ? await tx.registration.groupBy({
          by: ["waveLabel", "teamId"],
          where: { eventId: event.id, ...HOLDS_PLACE_WHERE },
          _count: { _all: true },
        })
      : [];
    const confirmedByWave = confirmedUnitsByWave(confirmedRows);
    const capacityError = getCapacityError({
      cap: event.cap,
      confirmedTotal,
      requestedTotal: entries.length,
      waves,
      usedLabels,
      confirmedByWave,
      requestedByWave,
    });
    if (capacityError) {
      return { ok: false as const, reason: "capacity" as const, error: capacityError };
    }

    const teamIdByIndex = new Map<number, string>();
    for (const team of teams) {
      const id = randomUUID();
      teamIdByIndex.set(team.index, id);
      await tx.team.create({
        data: {
          id,
          eventId: event.id,
          name: team.name,
          ticketLabel: team.waveLabel,
          size: team.size,
          captainRegistrationId: registrationIds[team.members[0]],
        },
      });
    }

    const memberNumbers = pendingMemberNumbers(teams, (i) => entries[i]?.participant.pnd === 1);
    const athleteUserIds = athleteUserIdsFor(entries, buyerUserId, userIdByEmail);

    await tx.registration.createMany({
      data: entries.map(({ participant, waveLabel, priceCents, platformFeeCents, stripeFeeCents, team }, index) => {
        const email = normalizeEmail(participant.em);
        if (participant.pnd) {
          return {
            id: registrationIds[index],
            eventId: event.id,
            organiserId,
            userId: buyerUserId || userIdByEmail[email] || null,
            athleteName: pendingMemberName(memberNumbers.get(index) ?? index + 1),
            athleteEmail: email,
            detailsPending: true,
            waiverAccepted: true,
            waveLabel,
            amountCents: priceCents,
            platformFeeCents,
            stripeFeeCents: stripeFeeCents ?? 0,
            feeStructure: event.feeStructure,
            status: "CONFIRMED" as const,
            stripePaymentIntentId,
            teamId: team != null ? teamIdByIndex.get(team) ?? null : null,
          };
        }
        const expanded = expandCompactParticipant(participant);
        return {
          id: registrationIds[index],
          eventId: event.id,
          organiserId,
          userId: buyerUserId || userIdByEmail[email] || null,
          athleteUserId: athleteUserIds[index],
          athleteName: athleteNameFromParticipant(participant),
          athleteEmail: participant.em,
          firstName: expanded.firstName,
          lastName: expanded.lastName,
          dateOfBirth: expanded.dateOfBirth,
          gender: expanded.gender || null,
          mobile: expanded.mobile,
          emergencyContactName: expanded.emergencyContactName,
          emergencyContactPhone: expanded.emergencyContactPhone,
          medicalNotes: expanded.medicalNotes || null,
          waiverAccepted: opts.termsAccepted,
          estimatedFinishMinutes: participant.eft ?? null,
          waveLabel,
          amountCents: priceCents,
          platformFeeCents,
          stripeFeeCents: stripeFeeCents ?? 0,
          feeStructure: event.feeStructure,
          status: "CONFIRMED" as const,
          stripePaymentIntentId,
          teamId: team != null ? teamIdByIndex.get(team) ?? null : null,
        };
      }),
    });

    if (opts.afterInsert) await opts.afterInsert();

    return { ok: true as const, registrationIds };
  }, opts.afterInsert ? AFTER_INSERT_TRANSACTION : CONFIRM_TRANSACTION);
}

const CONFIRM_TRANSACTION = { maxWait: 10_000, timeout: 15_000 };

export function legacySelfIndex(
  participants: CompactParticipant[],
  buyer: { email: string; name: string | null },
): number | null {
  const email = normalizeEmail(buyer.email);
  if (!email) return null;
  const candidates = participants
    .map((participant, index) => ({ participant, index }))
    .filter(({ participant }) => !participant.pnd && normalizeEmail(participant.em) === email);
  if (candidates.length === 0) return null;
  const name = buyer.name?.trim().toLowerCase();
  const byName = name
    ? candidates.find(({ participant }) => athleteNameFromParticipant(participant).trim().toLowerCase() === name)
    : undefined;
  return (byName ?? candidates[0]).index;
}

export function athleteUserIdsFor(
  entries: Pick<PricedEntry, "participant">[],
  buyerUserId: string,
  userIdByEmail: Record<string, string>,
): (string | null)[] {
  if (buyerUserId) {
    let claimed = false;
    return entries.map(({ participant }) => {
      if (claimed || participant.me !== 1 || participant.pnd) return null;
      claimed = true;
      return buyerUserId;
    });
  }
  const seen = new Set<string>();
  return entries.map(({ participant }) => {
    if (participant.pnd) return null;
    const email = normalizeEmail(participant.em);
    if (!email || seen.has(email)) return null;
    seen.add(email);
    return userIdByEmail[email] ?? null;
  });
}

const AFTER_INSERT_TRANSACTION = { maxWait: 10_000, timeout: 20_000 };

export async function announceRegistrations(
  event: ConfirmEvent,
  organiserId: string,
  entries: PricedEntry[],
  teams: OrderTeam[] = [],
  registrationIds: string[] = [],
): Promise<void> {
  const named = entries.filter(({ participant }) => !participant.pnd);
  const pendingCount = entries.length - named.length;
  const names = named.map(({ participant }) => athleteNameFromParticipant(participant));
  const teamByIndex = new Map(teams.map((t) => [t.index, t]));
  const nameList = names.join(", ") + (pendingCount > 0 ? ` (+${pendingCount} to name later)` : "");
  const notificationBody = teams.length > 0
    ? `${teams.length === 1 ? `Team ${teams[0].name}` : `${teams.length} teams (${teams.map((t) => t.name).join(", ")})`} registered for ${event.title}: ${nameList}`
    : entries.length === 1
      ? `${names[0]} registered for ${event.title}`
      : `${entries.length} participants registered for ${event.title}: ${names.join(", ")}`;

  let notifyOrganiser = true;
  try {
    const organiser = await prisma.organiser.findUnique({
      where: { id: organiserId },
      select: { notifyNewRegistration: true },
    });
    notifyOrganiser = organiser?.notifyNewRegistration !== false;
  } catch (err) {
    console.error("Failed to read notification preferences:", err);
  }

  if (notifyOrganiser) {
    await prisma.notification.create({
      data: {
        organiserId,
        eventId: event.id,
        type: "NEW_REGISTRATION",
        title: teams.length > 0
          ? "New team registration"
          : entries.length === 1 ? "New registration" : "New group registration",
        body: notificationBody,
      },
    }).catch((err: unknown) => console.error("Failed to create notification:", err));
  }

  await Promise.all(entries.map(({ participant, waveLabel, priceCents, platformFeeCents, team }, index) => {
    const entryTeam = team != null ? teamByIndex.get(team) : undefined;
    if (!participant.em || participant.pnd) return Promise.resolve();
    return sendEntryConfirmation(event, {
      registrationId: registrationIds[index],
      email: participant.em,
      waveLabel,
      priceCents,
      platformFeeCents,
      team: entryTeam ? { name: entryTeam.name, size: entryTeam.size } : null,
    });
  }));

  if (pendingCount > 0) await askBuyerForTeamDetails(event, entries, teams, registrationIds);
}

async function askBuyerForTeamDetails(
  event: ConfirmEvent,
  entries: PricedEntry[],
  teams: OrderTeam[],
  registrationIds: string[],
): Promise<void> {
  const firstPending = entries.findIndex(({ participant }) => participant.pnd);
  const buyerEmail = normalizeEmail(entries[firstPending]?.participant.em);
  if (!buyerEmail) return;
  const summary = teams
    .map((t) => ({
      name: t.name,
      size: t.size,
      missing: t.members.filter((i) => entries[i]?.participant.pnd).length,
    }))
    .filter((t) => t.missing > 0);
  const missing = summary.reduce((sum, t) => sum + t.missing, 0);
  const buyer = entries.find(({ participant }) => !participant.pnd && normalizeEmail(participant.em) === buyerEmail);

  try {
    await sendTeamDetailsNeededEmail(buyerEmail, {
      buyerName: buyer ? athleteNameFromParticipant(buyer.participant) : null,
      eventId: event.id,
      eventTitle: event.title,
      eventDate: event.eventDate,
      teams: summary,
    });
  } catch (err) {
    console.error("Failed to send team details email:", err);
    reportCaught(err, "email:team-details-needed");
  }

  try {
    const placeId = registrationIds[firstPending];
    const place = placeId
      ? await prisma.registration.findUnique({ where: { id: placeId }, select: { userId: true } })
      : null;
    if (place?.userId) {
      await prisma.userNotification.create({
        data: {
          userId: place.userId,
          type: "TEAM_DETAILS_NEEDED",
          eventId: event.id,
          title: "Add your team's details",
          body: `${missing === 1 ? "One team member still needs" : `${missing} team members still need`} their details for ${event.title}. Add them from Activity.`,
        },
      });
    }
  } catch (err) {
    console.error("Failed to create team details notification:", err);
  }
}

export async function sendEntryConfirmation(
  event: ConfirmEvent,
  entry: {
    registrationId: string;
    email: string;
    waveLabel: string | null;
    priceCents: number;
    platformFeeCents: number;
    team?: { name: string; size: number } | null;
  },
): Promise<void> {
  try {
    const token = signEntryClaim({ registrationId: entry.registrationId, athleteEmail: entry.email });
    const claimUrl = token ? entryClaimUrl(token) : null;
    const refundToken = entry.priceCents > 0
      ? signEntryRefund({ registrationId: entry.registrationId, athleteEmail: entry.email })
      : null;
    const refundUrl = refundToken ? entryRefundUrl(refundToken, event.id) : null;
    const athletePaysFee = event.feeStructure === "athlete";
    const feeCents = athletePaysFee ? entry.platformFeeCents : 0;
    const location = formatEventPlace(event);
    const soldTiers = event.refundTiers !== undefined ? parseTiers(event.refundTiers) : [];
    const calendarUrl = googleCalendarUrl({
      title: event.title,
      startsAtUtc: event.startsAtUtc,
      endsAtUtc: event.endsAtUtc,
      location,
    });
    await sendRegistrationConfirmationEmail(entry.email, {
      eventId:          event.id,
      eventName:        event.title,
      eventDate:        event.eventDate,
      startTime:        event.startTime,
      category:         entry.waveLabel || "General",
      location,
      calendarUrl,
      claimUrl,
      refundUrl,
      refundPolicyLines: refundUrl && event.refundTiers !== undefined
        ? describeTiersWithDates(soldTiers, event.eventDate)
        : undefined,
      refundNotes: event.refundTiers !== undefined
        ? receiptRefundNotes({
            ticketCents: entry.priceCents,
            feeCents,
            policyRefunds: soldTiers.some((t) => t.percent > 0),
          })
        : undefined,
      ...(entry.team ? { team: `${entry.team.name} (team of ${entry.team.size})` } : {}),
      registrationFee:  formatCents(entry.priceCents),
      serviceFee:       formatCents(feeCents),
      total:            formatCents(entry.priceCents + feeCents),
      userEmail:        entry.email,
    });
  } catch (err) {
    console.error("Failed to send registration confirmation email:", err);
    reportCaught(err, "email:registration-confirmation");
  }
}
