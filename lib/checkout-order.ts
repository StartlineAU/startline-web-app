import { z } from "zod";
import { isDevDirectCharge } from "@/lib/stripe-direct-charge";
import prisma from "@/lib/prisma";
import {
  applicationFeeCents,
  calculateTotalWithFee,
  estimateStripeFeeCents,
} from "@/lib/platform-fee";
import { getUserSession } from "@/lib/amplify-server";
import {
  validateParticipants,
  athleteNameFromParticipant,
  MAX_REGISTRATION_PARTICIPANTS,
  applySharedEmergencyContact,
  MAX_MEDICAL_NOTES_LENGTH,
  compactParticipant,
  createEmptyParticipant,
  type CompactParticipant,
  type RegistrationFormData,
  type EmergencyContact,
} from "@/lib/registration-form";
import { getCapacityError, hasCappedWave } from "@/lib/registration-capacity";
import {
  confirmedUnitsByWave,
  groupOrderTeams,
  requestedUnitsByWave,
  MAX_TEAM_NAME_LENGTH,
  type OrderTeam,
} from "@/lib/team-tickets";
import { findTakenTeamNames } from "@/lib/team-entries";
import { todayIso } from "@/lib/event-types";
import { ACTIVE_ORGANISER_WHERE, registrationOpenAt } from "@/lib/event-lifecycle";
import { BLOCKED_ENTRY_MESSAGE, isBlockedByOrganiser } from "@/lib/organiser-blocks";

export type CheckoutParticipant = RegistrationFormData & {
  waveLabel?: string;
  team?: number;
  detailsLater?: boolean;
  isSelf?: boolean;
};

export type CheckoutWave = {
  label: string;
  price: string;
  qty?: number;
  closes?: string;
  date?: string;
  teamSize?: number;
};

const NAME_MAX = 100;
const EMAIL_MAX = 254;
const PHONE_MAX = 32;
const SHORT_MAX = 40;

const participantSchema = z.object({
  firstName: z.string().max(NAME_MAX),
  lastName: z.string().max(NAME_MAX),
  dateOfBirth: z.string().max(SHORT_MAX),
  gender: z.string().max(SHORT_MAX),
  email: z.string().max(EMAIL_MAX),
  mobile: z.string().max(PHONE_MAX),
  emergencyContactName: z.string().max(NAME_MAX),
  emergencyContactPhone: z.string().max(PHONE_MAX),
  medicalNotes: z.string().max(MAX_MEDICAL_NOTES_LENGTH),
  estimatedFinish: z.string().max(SHORT_MAX),
  waiverAccepted: z.boolean(),
  waveLabel: z.string().max(255).optional(),
  team: z.number().int().min(0).max(MAX_REGISTRATION_PARTICIPANTS).optional(),
  detailsLater: z.boolean().optional(),
  isSelf: z.boolean().optional(),
});

export const checkoutSchema = z.object({
  eventId: z.string().max(255).optional(),
  waveLabel: z.string().max(255).optional(),
  groupRegistration: z.boolean().optional(),
  emergencyContact: z.object({ name: z.string().max(NAME_MAX), phone: z.string().max(PHONE_MAX) }).optional(),
  turnstileToken: z.string().max(4000).optional(),
  participants: z
    .array(participantSchema)
    .max(MAX_REGISTRATION_PARTICIPANTS, `An order can hold at most ${MAX_REGISTRATION_PARTICIPANTS} tickets.`)
    .optional(),
  teams: z
    .array(z.object({ name: z.string().max(MAX_TEAM_NAME_LENGTH * 2) }))
    .max(MAX_REGISTRATION_PARTICIPANTS)
    .optional(),
  acceptedTerms: z.boolean().optional(),
  firstName: z.string().max(NAME_MAX).optional(),
  lastName: z.string().max(NAME_MAX).optional(),
  dateOfBirth: z.string().max(SHORT_MAX).optional(),
  gender: z.string().max(SHORT_MAX).optional(),
  email: z.string().max(EMAIL_MAX).optional(),
  mobile: z.string().max(PHONE_MAX).optional(),
  emergencyContactName: z.string().max(NAME_MAX).optional(),
  emergencyContactPhone: z.string().max(PHONE_MAX).optional(),
  medicalNotes: z.string().max(MAX_MEDICAL_NOTES_LENGTH).optional(),
  estimatedFinish: z.string().max(SHORT_MAX).optional(),
  waiverAccepted: z.boolean().optional(),
});

export type CheckoutBody = z.infer<typeof checkoutSchema>;

export interface OrderEvent {
  id: string;
  title: string;
  status: string;
  feeStructure: string;
  registrationType: string;
  waves: unknown;
  cap: number | null;
  eventDate: string;
  startTime: string;
  startsAtUtc: Date | string | null;
  endsAtUtc: Date | string | null;
  venue: string;
  city: string;
  state: string;
  organiser: {
    id: string;
    stripeAccountId: string | null;
    stripeOnboardingComplete: boolean;
  };
}

export interface ResolvedOrder {
  event: OrderEvent;
  waves: CheckoutWave[];
  participants: CheckoutParticipant[];
  waveLabels: string[];
  teams: OrderTeam[];
  wavePricing: Record<string, { p: number; f: number }>;
  totalCents: number;
  platformFeeCents: number;
  stripeFeeCents: number;
  applicationFeeCents: number;
  groupRegistration: boolean;
  userSession: { sub: string; email: string } | null;
  athleteName: string;
  athleteEmail: string;
}

export type OrderFailure = { error: string; status: number };

export function isOrderFailure(result: ResolvedOrder | OrderFailure): result is OrderFailure {
  return "error" in result;
}

function normalizeParticipants(body: CheckoutBody): CheckoutParticipant[] {
  if (Array.isArray(body.participants) && body.participants.length > 0) {
    return body.participants as CheckoutParticipant[];
  }

  return [{
    firstName: String(body.firstName ?? ""),
    lastName: String(body.lastName ?? ""),
    dateOfBirth: String(body.dateOfBirth ?? ""),
    gender: String(body.gender ?? ""),
    email: String(body.email ?? ""),
    mobile: String(body.mobile ?? ""),
    emergencyContactName: String(body.emergencyContactName ?? ""),
    emergencyContactPhone: String(body.emergencyContactPhone ?? ""),
    medicalNotes: String(body.medicalNotes ?? ""),
    estimatedFinish: String(body.estimatedFinish ?? ""),
    waiverAccepted: body.waiverAccepted === true,
  }];
}

function normalizeSharedEmergencyContact(body: CheckoutBody): EmergencyContact | undefined {
  const raw = body.emergencyContact;
  if (raw && typeof raw === "object") {
    return { name: String(raw.name ?? ""), phone: String(raw.phone ?? "") };
  }

  if (body.emergencyContactName || body.emergencyContactPhone) {
    return {
      name: String(body.emergencyContactName ?? ""),
      phone: String(body.emergencyContactPhone ?? ""),
    };
  }

  return undefined;
}

export async function resolveCheckoutOrder(
  body: CheckoutBody,
): Promise<ResolvedOrder | OrderFailure> {
  const { eventId, waveLabel } = body;

  const participants = normalizeParticipants(body);
  const groupRegistration = body.groupRegistration === true;
  const sharedEmergencyContact = groupRegistration
    ? normalizeSharedEmergencyContact(body)
    : undefined;

  const named = participants.filter((p) => !p.detailsLater);
  if (named.length === 0) return { error: "Enter your own details to register.", status: 400 };
  const { firstMessage } = validateParticipants(named, {
    groupRegistration,
    sharedEmergencyContact,
    includeWaiver: false,
  });
  if (firstMessage) return { error: firstMessage, status: 400 };

  const waveLabels = participants.map((p) => p.waveLabel || waveLabel || "");
  if (!eventId || waveLabels.some((label) => !label)) {
    return { error: "Missing required fields.", status: 400 };
  }

  const event = await prisma.event.findUnique({
    where: { id: eventId, ...ACTIVE_ORGANISER_WHERE },
    select: {
      id: true, title: true, status: true, feeStructure: true, registrationType: true,
      waves: true, cap: true, eventDate: true, startTime: true,
      startsAtUtc: true, endsAtUtc: true, refundTiers: true,
      venue: true, city: true, state: true,
      organiser: { select: { id: true, stripeAccountId: true, stripeOnboardingComplete: true } },
    },
  });

  if (!event) return { error: "Event not found.", status: 404 };
  if (!registrationOpenAt(event)) {
    return { error: "This event is not currently accepting registrations.", status: 409 };
  }
  if (event.registrationType !== "startline") {
    return { error: "This event uses external registration.", status: 400 };
  }

  const waves = event.waves as CheckoutWave[] | null;
  if (!Array.isArray(waves)) return { error: "No ticket tiers configured.", status: 400 };

  const usedLabels = [...new Set(waveLabels)];
  const wavePricing: Record<string, { p: number; f: number }> = {};
  for (const label of usedLabels) {
    const wave = waves.find((w) => w.label === label);
    if (!wave) return { error: "Selected ticket tier not found.", status: 400 };

    const waveCloses = wave.closes || wave.date;
    if (waveCloses && waveCloses < todayIso()) {
      return { error: `Ticket tier "${label}" has closed.`, status: 409 };
    }

    const priceCents = Math.round(parseFloat(wave.price || "0") * 100);
    if (!Number.isFinite(priceCents) || priceCents < 0) {
      return { error: "Invalid ticket price.", status: 400 };
    }

    const pricing = calculateTotalWithFee(priceCents, event.feeStructure);
    wavePricing[label] = { p: priceCents, f: pricing.platformFeeCents };
  }

  const grouped = groupOrderTeams(
    participants.map((p, i) => ({ waveLabel: waveLabels[i], team: p.team, pending: p.detailsLater === true })),
    waves,
    (body.teams ?? []).map((t) => t.name),
  );
  if ("error" in grouped) return { error: grouped.error, status: 400 };
  const { teams } = grouped;
  if (teams.length > 0) {
    const taken = await findTakenTeamNames(event.id, teams.map((t) => t.name));
    if (taken) return { error: `A team called "${taken}" is already entered in this event.`, status: 409 };
  }

  let totalCents = 0;
  let platformFeeCents = 0;
  for (const label of waveLabels) {
    const { p, f } = wavePricing[label];
    totalCents += event.feeStructure === "athlete" ? p + f : p;
    platformFeeCents += f;
  }
  const stripeFeeCents = estimateStripeFeeCents(totalCents);

  const isDirectCharge = isDevDirectCharge();
  if (totalCents > 0 && !isDirectCharge) {
    if (!event.organiser.stripeOnboardingComplete || !event.organiser.stripeAccountId) {
      return { error: "This event is not ready to accept payments.", status: 409 };
    }
  }

  const requestedByWave = requestedUnitsByWave(
    participants.map((p, i) => ({ waveLabel: waveLabels[i], team: p.team })),
  );
  const needsCapCheck = event.cap != null;
  const needsWaveCheck = hasCappedWave(waves, usedLabels);
  if (needsCapCheck || needsWaveCheck) {
    const confirmedWhere = { eventId, status: "CONFIRMED" as const };
    const confirmedTotal = needsCapCheck
      ? await prisma.registration.count({ where: confirmedWhere })
      : 0;
    const confirmedRows = needsWaveCheck
      ? await prisma.registration.groupBy({
          by: ["waveLabel", "teamId"],
          where: confirmedWhere,
          _count: { _all: true },
        })
      : [];
    const confirmedByWave = confirmedUnitsByWave(confirmedRows);
    const capacityError = getCapacityError({
      cap: event.cap,
      confirmedTotal,
      requestedTotal: participants.length,
      waves,
      usedLabels,
      confirmedByWave,
      requestedByWave,
    });
    if (capacityError) return { error: capacityError, status: 409 };
  }

  const userSession = await getUserSession();

  if (
    await isBlockedByOrganiser(event.organiser.id, {
      userIds: [userSession?.sub],
      emails: [userSession?.email, ...named.map((p) => p.email)],
    })
  ) {
    return { error: BLOCKED_ENTRY_MESSAGE, status: 403 };
  }

  const withContact =
    groupRegistration && sharedEmergencyContact
      ? applySharedEmergencyContact(participants, sharedEmergencyContact)
      : participants;

  const primary = withContact[0];
  const buyerEmail = primary.email.trim().toLowerCase();

  const selfIndex = buyersOwnTicket(participants, Boolean(userSession));
  const resolvedParticipants: CheckoutParticipant[] = withContact.map((p, i) => {
    const { waveLabel: label, team, detailsLater } = participants[i];
    return detailsLater
      ? { ...createEmptyParticipant(), email: buyerEmail, waiverAccepted: true, waveLabel: label, team, detailsLater: true }
      : { ...p, waveLabel: label, team, isSelf: i === selfIndex || undefined };
  });

  return {
    event,
    waves,
    participants: resolvedParticipants,
    waveLabels,
    teams,
    wavePricing,
    totalCents,
    platformFeeCents,
    stripeFeeCents,
    applicationFeeCents: applicationFeeCents(totalCents, platformFeeCents, stripeFeeCents),
    groupRegistration,
    userSession: userSession ? { sub: userSession.sub, email: userSession.email } : null,
    athleteName: athleteNameFromParticipant(primary),
    athleteEmail: buyerEmail,
  };
}

export function compactOrderParticipant(participant: CheckoutParticipant): CompactParticipant {
  return {
    ...compactParticipant(participant),
    ...(participant.detailsLater ? { pnd: 1 as const } : {}),
    ...(participant.isSelf && !participant.detailsLater ? { me: 1 as const } : {}),
  };
}

export function buyersOwnTicket(
  participants: Pick<CheckoutParticipant, "isSelf" | "detailsLater">[],
  signedIn: boolean,
): number | null {
  if (!signedIn) return null;
  const index = participants.findIndex((p) => p.isSelf === true && !p.detailsLater);
  return index >= 0 ? index : null;
}
