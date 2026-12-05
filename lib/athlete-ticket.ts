import prisma from "@/lib/prisma";
import type { UserSession } from "@/lib/amplify-server";
import { sanitizeHtml } from "@/lib/sanitize-html";
import { getOrganiserRatings, type OrganiserRating } from "@/lib/reviews";
import {
  eventContactSelect, organiserContactSelect, resolveOrganiserContact, type OrganiserContact,
} from "@/lib/organiser-contact";
import { RACE_FEATURES_SELECT, athleteSeesBibs, athleteSeesWaves, type RaceFeatures } from "@/lib/race-features";
import { entryBib } from "@/lib/team-entries";

export const TICKET_ANNOUNCEMENT_LIMIT = 3;

export type TicketEntryStatus = "CONFIRMED" | "REFUND_REQUESTED" | "REFUNDED";

export type TicketEntry = {
  id: string;
  athleteName: string;
  status: TicketEntryStatus;
  ticketLabel: string | null;
  waveLabel: string | null;
  waveStartTime: string | null;
  bibNumber: string | null;
  checkedInAt: Date | null;
};

export type TicketAnnouncement = {
  id: string;
  title: string;
  bodyHtml: string;
  createdAt: Date;
};

export type AthleteTicket = {
  event: {
    id: string;
    title: string;
    discipline: string;
    status: string;
    eventDate: string;
    endDate: string | null;
    startTime: string;
    endTime: string;
    timeZone: string;
    venue: string;
    address: string | null;
    city: string;
    state: string;
    coverImageUrl: string | null;
    showsWaves: boolean;
    showsBibs: boolean;
    organiser: {
      id: string;
      orgName: string | null;
      logoUrl: string | null;
      rating: OrganiserRating | null;
      contact: OrganiserContact | null;
    };
  };
  entries: TicketEntry[];
  announcements: TicketAnnouncement[];
};

type EntryRow = {
  id: string;
  athleteName: string;
  status: string;
  waveLabel: string | null;
  startWaveLabel: string | null;
  bibNumber: string | null;
  checkedInAt: Date | null;
  startWave: { label: string; startTime: string | null } | null;
  team: { name: string; bibNumber: string | null } | null;
};

export function toTicketEntry(row: EntryRow, eventStartTime: string, features: RaceFeatures): TicketEntry {
  const waveLabel = athleteSeesWaves(features)
    ? row.startWave?.label ?? row.startWaveLabel ?? null
    : null;
  return {
    id: row.id,
    athleteName: row.athleteName,
    status: row.status as TicketEntryStatus,
    ticketLabel: row.waveLabel,
    waveLabel,
    waveStartTime: waveLabel ? row.startWave?.startTime ?? eventStartTime : null,
    bibNumber: athleteSeesBibs(features) ? entryBib(row) : null,
    checkedInAt: row.checkedInAt,
  };
}

export async function loadAthleteTicket(
  session: UserSession,
  eventId: string,
): Promise<AthleteTicket | null> {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      title: true,
      discipline: true,
      status: true,
      eventDate: true,
      endDate: true,
      startTime: true,
      endTime: true,
      timeZone: true,
      venue: true,
      address: true,
      city: true,
      state: true,
      coverImageUrl: true,
      ...RACE_FEATURES_SELECT,
      ...eventContactSelect,
      organiser: { select: { id: true, orgName: true, logoUrl: true, ...organiserContactSelect } },
      registrations: {
        where: {
          status: { in: ["CONFIRMED", "REFUND_REQUESTED", "REFUNDED"] },
          OR: [
            { userId: session.sub },
            { athleteEmail: { equals: session.email, mode: "insensitive" } },
          ],
        },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          athleteName: true,
          status: true,
          waveLabel: true,
          startWaveLabel: true,
          bibNumber: true,
          checkedInAt: true,
          startWave: { select: { label: true, startTime: true } },
          team: { select: { name: true, bibNumber: true } },
        },
      },
      announcements: {
        orderBy: { createdAt: "desc" },
        take: TICKET_ANNOUNCEMENT_LIMIT,
        select: { id: true, title: true, body: true, createdAt: true },
      },
    },
  });

  if (!event || event.registrations.length === 0) return null;

  const {
    registrations, announcements, organiser, waveMode, bibMode,
    showContactName, showContactEmail, showContactPhone, ...rest
  } = event;
  const features: RaceFeatures = { waveMode, bibMode };
  const ratings = await getOrganiserRatings([organiser.id]);
  return {
    event: {
      ...rest,
      showsWaves: athleteSeesWaves(features),
      showsBibs: athleteSeesBibs(features),
      organiser: {
        id: organiser.id,
        orgName: organiser.orgName,
        logoUrl: organiser.logoUrl,
        rating: ratings.get(organiser.id) ?? null,
        contact: resolveOrganiserContact(organiser, { showContactName, showContactEmail, showContactPhone }),
      },
    },
    entries: registrations.map((row) => toTicketEntry(row, event.startTime, features)),
    announcements: announcements.map((a) => ({
      id: a.id,
      title: a.title,
      bodyHtml: sanitizeHtml(a.body),
      createdAt: a.createdAt,
    })),
  };
}
