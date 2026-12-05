import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getUserSession } from "@/lib/amplify-server";
import { validateUsername } from "@/lib/username-validation";
import { containsProfanity } from "@/lib/profanity";
import { getOrganiserRatings } from "@/lib/reviews";
import {
  PROFILE_HISTORY_EVENT_SELECT, countCompletedRaces, profileHistoryWhere, withRacePhase,
} from "@/lib/profile-history";
import { GENDER_OPTIONS } from "@/lib/registration-form";
import { isAtLeastYearsOld, MIN_AGE } from "@/lib/age";
import { z } from "zod";
import { assetUrl } from "@/lib/asset-url";
import {
  CONTACT_NAME_HINT,
  PERSON_NAME_HINT,
  PHONE_HINT,
  isValidContactName,
  isValidPersonName,
  isValidPhone,
} from "@/lib/text-input-rules";

function badRequest(msg: string) {
  return NextResponse.json({ error: msg }, { status: 400 });
}

// Optional fields: blank clears them, anything else must pass the rule.
const blankOr = (rule: (v: string) => boolean) => (v: string) => !v.trim() || rule(v);

const profileUpdateSchema = z.object({
  name: z.string().max(200).refine(blankOr(isValidPersonName), `Name: ${PERSON_NAME_HINT}`).nullable().optional(),
  username: z.string().max(50).optional(),
  bio: z.string().max(2000).nullable().optional(),
  profilePicUrl: assetUrl().nullable().optional(),
  isPublic: z.boolean().optional(),
  city: z.string().max(100).nullable().optional(),
  state: z.string().max(100).nullable().optional(),
  mobile: z.string().max(50).refine(blankOr(isValidPhone), PHONE_HINT).nullable().optional(),
  dateOfBirth: z.string().max(20).nullable().optional(),
  gender: z.string().max(50).nullable().optional(),
  emergencyContactName: z
    .string()
    .max(200)
    .refine(blankOr(isValidContactName), `Emergency contact name: ${CONTACT_NAME_HINT}`)
    .nullable()
    .optional(),
  emergencyContactPhone: z.string().max(50).refine(blankOr(isValidPhone), PHONE_HINT).nullable().optional(),
  notifyFollowedOrganiserEvents: z.boolean().optional(),
  notifyReviewReminders: z.boolean().optional(),
});

const privateSelect = {
  mobile: true,
  dateOfBirth: true,
  gender: true,
  emergencyContactName: true,
  emergencyContactPhone: true,
} as const;

const profileSelect = {
  id: true,
  email: true,
  name: true,
  username: true,
  bio: true,
  profilePicUrl: true,
  isPublic: true,
  city: true,
  state: true,
  createdAt: true,
  notifyFollowedOrganiserEvents: true,
  notifyReviewReminders: true,
  ...privateSelect,
} as const;

function normalizeOptionalString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

export async function GET() {
  const session = await getUserSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorised." }, { status: 401 });
  }

  const user = await prisma.user.findUnique({
    where: { id: session.sub },
    select: {
      ...profileSelect,
      memberships: {
        select: {
          organiser: {
            select: { id: true, orgName: true, logoUrl: true, verified: true },
          },
        },
        take: 1,
        orderBy: { createdAt: "asc" },
      },
    },
  });
  if (!user) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }

  const registrations = await prisma.registration.findMany({
    where: profileHistoryWhere(user),
    orderBy: { event: { eventDate: "asc" } },
    select: {
      id: true,
      resultDistance: true,
      resultTime: true,
      resultPlacement: true,
      isPersonalBest: true,
      isTopResult: true,
      category: true,
      event: { select: PROFILE_HISTORY_EVENT_SELECT },
    },
  });
  const history = withRacePhase(registrations);

  const completed = countCompletedRaces(history);
  const ratings = await getOrganiserRatings(
    registrations.map((r) => r.event.organiser.id),
  );
  const historyRegistrations = history.map((r) => ({
    ...r,
    event: {
      ...r.event,
      organiser: {
        ...r.event.organiser,
        rating: ratings.get(r.event.organiser.id) ?? null,
      },
    },
  }));

  const { memberships, ...profile } = user;
  return NextResponse.json({
    ...profile,
    organiser: memberships[0]?.organiser ?? null,
    // Prefer profile-saved values; fall back to Cognito attributes for older accounts.
    mobile: user.mobile ?? session.phoneNumber ?? null,
    dateOfBirth: user.dateOfBirth ?? session.birthdate ?? null,
    history: {
      completed,
      registrations: historyRegistrations,
    },
  });
}

export async function PUT(req: Request) {
  const session = await getUserSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorised." }, { status: 401 });
  }

  const parsed = profileUpdateSchema.safeParse(await req.json());
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input." },
      { status: 400 },
    );
  }
  const body = parsed.data;
  const data: Record<string, unknown> = {};

  if ("name" in body) {
    const name = normalizeOptionalString(body.name);
    // The display name renders on the public profile alongside the username,
    // so it gets the same filter rather than being a way around it.
    if (name && containsProfanity(name)) {
      return badRequest("That display name isn't allowed. Please choose another.");
    }
    data.name = name;
  }

  if ("username" in body) {
    const username = body.username?.trim()?.toLowerCase() || null;
    if (username) {
      const current = await prisma.user.findUnique({
        where: { id: session.sub },
        select: { username: true },
      });
      // Allow keeping an existing handle even if it later became reserved
      // (e.g. seed users created before the reserved list grew).
      if (current?.username !== username) {
        const validation = validateUsername(username);
        if (!validation.valid) return badRequest(validation.reason);

        const existing = await prisma.user.findUnique({ where: { username } });
        if (existing && existing.id !== session.sub) {
          return badRequest("This username is already taken.");
        }
      }
    }
    data.username = username;
  }

  if ("bio" in body) data.bio = normalizeOptionalString(body.bio);
  if ("profilePicUrl" in body) data.profilePicUrl = body.profilePicUrl || null;
  if ("isPublic" in body) data.isPublic = body.isPublic;
  if ("notifyFollowedOrganiserEvents" in body) data.notifyFollowedOrganiserEvents = body.notifyFollowedOrganiserEvents;
  if ("notifyReviewReminders" in body) data.notifyReviewReminders = body.notifyReviewReminders;
  if ("city" in body) data.city = normalizeOptionalString(body.city);
  if ("state" in body) data.state = normalizeOptionalString(body.state);

  if ("mobile" in body) data.mobile = normalizeOptionalString(body.mobile);
  if ("dateOfBirth" in body) {
    const dob = normalizeOptionalString(body.dateOfBirth);
    if (dob && !/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
      return badRequest("Date of birth must be YYYY-MM-DD.");
    }
    // The age gate lives here as well as in the forms: a client-side check is
    // only a courtesy, and this is the one write that stores the answer.
    if (dob && !isAtLeastYearsOld(dob)) {
      return badRequest(`You must be at least ${MIN_AGE} years old to use Startline.`);
    }
    data.dateOfBirth = dob;
  }
  if ("gender" in body) {
    const gender = normalizeOptionalString(body.gender);
    if (gender && !(GENDER_OPTIONS as readonly string[]).includes(gender)) {
      return badRequest("Invalid gender option.");
    }
    data.gender = gender;
  }
  if ("emergencyContactName" in body) {
    data.emergencyContactName = normalizeOptionalString(body.emergencyContactName);
  }
  if ("emergencyContactPhone" in body) {
    data.emergencyContactPhone = normalizeOptionalString(body.emergencyContactPhone);
  }

  const user = await prisma.user.update({
    where: { id: session.sub },
    data,
    select: profileSelect,
  });
  return NextResponse.json(user);
}
