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
import { placesTaken } from "@/lib/registration-holds";
import {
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
  /** Index into the order's `teams`, for a member of a team ticket. */
  team?: number;
  /**
   * A team member whose details the buyer will add later. The resolved order
   * carries a placeholder for them: blank details and the buyer's email.
   */
  detailsLater?: boolean;
  /**
   * The signed-in buyer's own ticket. The resolved order keeps it on at most
   * one named participant, and only when the buyer is signed in.
   */
  isSelf?: boolean;
};

export type CheckoutWave = {
  label: string;
  price: string;
  qty?: number;
  closes?: string;
  date?: string;
  /** Set on a team ticket: members per team. `price` stays per person. */
  teamSize?: number;
};

// Every field is bounded. The client caps the order at
// MAX_REGISTRATION_PARTICIPANTS, but only the server's limit counts: each
// participant can mean a Cognito lookup, an account and a row.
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
  // Team tickets: one entry per team in the order, referenced by each
  // member's `team` index.
  teams: z
    .array(z.object({ name: z.string().max(MAX_TEAM_NAME_LENGTH * 2) }))
    .max(MAX_REGISTRATION_PARTICIPANTS)
    .optional(),
  // The athlete ticked the terms and waiver on the review step. Required by the
  // free path, which commits; checkout records it on the PaymentIntent instead.
  acceptedTerms: z.boolean().optional(),
  // Legacy single-participant payload fields (pre multi-ticket).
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

/** A validated, priced order: everything both the paid and the free path need. */
export interface ResolvedOrder {
  event: OrderEvent;
  waves: CheckoutWave[];
  /** Participants with the shared emergency contact already applied. */
  participants: CheckoutParticipant[];
  /** Ticket tier per participant, aligned by index. */
  waveLabels: string[];
  /** Teams in the order, each with the indexes of its members. */
  teams: OrderTeam[];
  /** Per-tier price (p) and platform fee (f), both in cents. */
  wavePricing: Record<string, { p: number; f: number }>;
  /**
   * What the athlete pays for the whole order, in cents. Zero means free.
   */
  totalCents: number;
  /** Startline's cut of the whole order, in cents. */
  platformFeeCents: number;
  /**
   * Estimated Stripe processing fee on the whole charge, in cents. The
   * organiser absorbs it (#470), so it is added to the application fee.
   */
  stripeFeeCents: number;
  /** application_fee_amount: platform fee plus the Stripe fee estimate. */
  applicationFeeCents: number;
  groupRegistration: boolean;
  userSession: { sub: string; email: string } | null;
  athleteName: string;
  athleteEmail: string;
  /**
   * What a checkout hold for this order takes (#639). `needsHold` is false on
   * an uncapped event, which takes none.
   */
  hold: {
    needsHold: boolean;
    usedLabels: string[];
    /** Units per tier: tickets, or teams for a team tier. */
    tierUnits: Record<string, number>;
  };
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

/**
 * Validate and price a registration order.
 *
 * Shared by the paid checkout (which turns this into a Stripe PaymentIntent)
 * and the free path (which writes the registrations straight out), so a free
 * entry passes exactly the same tier, capacity and guest checks a paid one does. Whether an order is free is read off the resolved
 * totalCents, never off the request.
 */
export async function resolveCheckoutOrder(
  body: CheckoutBody,
): Promise<ResolvedOrder | OrderFailure> {
  const { eventId, waveLabel } = body;

  const participants = normalizeParticipants(body);
  const groupRegistration = body.groupRegistration === true;
  const sharedEmergencyContact = groupRegistration
    ? normalizeSharedEmergencyContact(body)
    : undefined;

  // A member left for later has no details to check; everyone else does.
  const named = participants.filter((p) => !p.detailsLater);
  if (named.length === 0) return { error: "Enter your own details to register.", status: 400 };
  const { firstMessage } = validateParticipants(named, {
    groupRegistration,
    sharedEmergencyContact,
    // Waiver/terms acceptance is gated client-side by the terms checkbox on the
    // review step (which precedes the actual charge), so the order is priced
    // without requiring it here.
    includeWaiver: false,
  });
  if (firstMessage) return { error: firstMessage, status: 400 };

  // Every ticket resolves to a tier: its own waveLabel (mixed-tier orders) or
  // the order-level waveLabel (legacy single-tier payloads).
  const waveLabels = participants.map((p) => p.waveLabel || waveLabel || "");
  if (!eventId || waveLabels.some((label) => !label)) {
    return { error: "Missing required fields.", status: 400 };
  }

  const event = await prisma.event.findUnique({
    // A suspended organisation takes no new entries.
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
  // Registration closes at the advertised start time, regardless of whether the
  // background worker has already moved the row to IN_PROGRESS.
  if (!registrationOpenAt(event)) {
    return { error: "This event is not currently accepting registrations.", status: 409 };
  }
  if (event.registrationType !== "startline") {
    return { error: "This event uses external registration.", status: 400 };
  }

  const waves = event.waves as CheckoutWave[] | null;
  if (!Array.isArray(waves)) return { error: "No ticket tiers configured.", status: 400 };

  // Validate and price each tier used by the order.
  const usedLabels = [...new Set(waveLabels)];
  const wavePricing: Record<string, { p: number; f: number }> = {};
  for (const label of usedLabels) {
    const wave = waves.find((w) => w.label === label);
    if (!wave) return { error: "Selected ticket tier not found.", status: 400 };

    // Reject tiers whose sales window has closed (legacy waves store the close
    // date in `date`). Guards against a stale client or a hand-crafted request.
    const waveCloses = wave.closes || wave.date;
    if (waveCloses && waveCloses < todayIso()) {
      return { error: `Ticket tier "${label}" has closed.`, status: 409 };
    }

    // A free tier prices at zero and carries no platform fee. Only a negative
    // or unparseable price is invalid.
    const priceCents = Math.round(parseFloat(wave.price || "0") * 100);
    if (!Number.isFinite(priceCents) || priceCents < 0) {
      return { error: "Invalid ticket price.", status: 400 };
    }

    const pricing = calculateTotalWithFee(priceCents, event.feeStructure);
    wavePricing[label] = { p: priceCents, f: pricing.platformFeeCents };
  }

  // Team tickets: every member names a team of exactly the tier's size.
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

  // Each member is charged the per-person price, so a team costs price x size.
  let totalCents = 0;
  let platformFeeCents = 0;
  for (const label of waveLabels) {
    const { p, f } = wavePricing[label];
    totalCents += event.feeStructure === "athlete" ? p + f : p;
    platformFeeCents += f;
  }
  // Stripe charges its fixed component once per PaymentIntent, so the estimate
  // runs on the whole order rather than per ticket.
  const stripeFeeCents = estimateStripeFeeCents(totalCents);

  // Only an order that actually charges needs somewhere to send the money. A
  // free event is registerable whether or not its organiser has connected
  // Stripe, so this gate sits after pricing rather than before it.
  const isDirectCharge = isDevDirectCharge();
  if (totalCents > 0 && !isDirectCharge) {
    if (!event.organiser.stripeOnboardingComplete || !event.organiser.stripeAccountId) {
      return { error: "This event is not ready to accept payments.", status: 409 };
    }
  }

  // Capacity guard — never sell past the event cap or a tier's quantity. The
  // authoritative check runs again, atomically, when the registrations are
  // written; this one just fails fast with a useful message.
  // Tier quantities count tickets, or teams for a team tier; the event cap
  // counts people.
  const requestedByWave = requestedUnitsByWave(
    participants.map((p, i) => ({ waveLabel: waveLabels[i], team: p.team })),
  );
  // Places held by other checkouts count as taken (#639).
  const needsCapCheck = event.cap != null;
  const needsWaveCheck = hasCappedWave(waves, usedLabels);
  if (needsCapCheck || needsWaveCheck) {
    const taken = await placesTaken(prisma, event.id, {
      countTotal: needsCapCheck,
      countWaves: needsWaveCheck,
    });
    const capacityError = getCapacityError({
      cap: event.cap,
      confirmedTotal: taken.total,
      requestedTotal: participants.length,
      waves,
      usedLabels,
      confirmedByWave: taken.byWave,
      requestedByWave,
    });
    if (capacityError) return { error: capacityError, status: 409 };
  }

  const userSession = await getUserSession();

  // Someone this organisation has blocked (#571) is refused before a card is
  // charged. The insert checks again under the event lock.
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

  // The first participant is always named: an individual ticket, or the
  // first member of a team, neither of which can be left for later.
  const primary = withContact[0];
  const buyerEmail = primary.email.trim().toLowerCase();

  // A member left for later becomes a placeholder: no details of their own,
  // and the buyer's email, so the place sits with the buyer (and shows in
  // their Activity) until someone adds the member's details.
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
    hold: { needsHold: needsCapCheck || needsWaveCheck, usedLabels, tierUnits: requestedByWave },
  };
}

/**
 * A resolved participant in the compact form the confirm step reads: as
 * stored in PaymentIntent metadata, or handed straight over on the free path.
 * A member left for later carries `pnd` so the entry is written as pending.
 */
export function compactOrderParticipant(participant: CheckoutParticipant): CompactParticipant {
  return {
    ...compactParticipant(participant),
    ...(participant.detailsLater ? { pnd: 1 as const } : {}),
    ...(participant.isSelf && !participant.detailsLater ? { me: 1 as const } : {}),
  };
}

/**
 * Which ticket is the buyer's own, or null. Only a signed-in buyer has one,
 * a place left for later names nobody, and a request marking several keeps
 * the first: one person races once per event.
 */
export function buyersOwnTicket(
  participants: Pick<CheckoutParticipant, "isSelf" | "detailsLater">[],
  signedIn: boolean,
): number | null {
  if (!signedIn) return null;
  const index = participants.findIndex((p) => p.isSelf === true && !p.detailsLater);
  return index >= 0 ? index : null;
}
