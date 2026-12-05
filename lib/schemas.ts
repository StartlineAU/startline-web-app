import { teamSizeOf, MIN_TEAM_SIZE, MAX_TEAM_SIZE } from "@/lib/team-tickets";
import { z } from "zod";
import { assetUrl, documentUrl, externalUrl } from "@/lib/asset-url";
import { MAX_GALLERY_PHOTOS } from "@/lib/upload-limits";

export const idParams = z.object({ id: z.string().min(1).max(255) });
export const checkinParams = z.object({
  eventId: z.string().min(1).max(255),
  shortCode: z.string().min(1).max(255),
});
export const organiserIdParams = z.object({ organiserId: z.string().min(1).max(255) });
export const usernameParams = z.object({ username: z.string().min(1).max(100) });
export const idAnnouncementIdParams = z.object({
  id: z.string().min(1).max(255),
  announcementId: z.string().min(1).max(255),
});

export const eventPayloadSchema = z
  .object({
    submit: z.boolean().optional(),
    title: z.string().max(200).optional(),
    discipline: z.string().max(80).optional(),
    description: z.string().max(10000).nullable().optional(),
    eventDate: z.string().max(20).optional(),
    endDate: z.string().max(20).nullable().optional(),
    startTime: z.string().max(10).optional(),
    endTime: z.string().max(10).optional(),
    venue: z.string().max(200).optional(),
    address: z.string().max(300).nullable().optional(),
    city: z.string().max(100).optional(),
    state: z.string().max(50).optional(),
    latitude: z.number().min(-90).max(90).nullable().optional(),
    longitude: z.number().min(-180).max(180).nullable().optional(),
    format: z.string().max(100).optional(),
    level: z.string().max(100).optional(),
    categories: z.unknown().optional(),
    cap: z.number().int().min(1).max(1000000).nullable().optional(),
    minAge: z.number().int().min(0).max(150).nullable().optional(),
    waves: z.unknown().optional(),
    inclusions: z.string().max(10000).nullable().optional(),
    extras: z.string().max(10000).nullable().optional(),
    activations: z.string().max(10000).nullable().optional(),
    refundTiers: z
      .array(
        z.object({
          daysBefore: z.number().int().min(0).max(999),
          percent: z.number().int().min(0).max(100),
        }),
      )
      .max(10)
      .refine(
        (tiers) => new Set(tiers.map((t) => t.daysBefore)).size === tiers.length,
        { message: "Two refund rules cannot cover the same day." },
      )
      .nullable()
      .optional(),
    refundPolicy: z.string().max(10000).nullable().optional(),
    refundFollowsOrg: z.boolean().optional(),
    registrationType: z.enum(["startline", "external"]).optional(),
    feeStructure: z.enum(["athlete", "organiser"]).optional(),
    registrationUrl: externalUrl(2000).nullable().optional(),
    accessibilityInfo: z.string().max(10000).nullable().optional(),
    coverImageUrl: assetUrl(2000).nullable().optional(),
    coverPosition: z
      .string()
      .regex(/^(?:100|\d{1,2})(?:\.\d+)?% (?:100|\d{1,2})(?:\.\d+)?%$/, "Invalid cover position.")
      .nullable()
      .optional(),
    informationPdfs: z
      .array(
        z.object({
          url: documentUrl(2000),
          label: z.string().max(120).nullable().optional(),
          name: z.string().max(255).nullable().optional(),
        }),
      )
      .max(20)
      .optional(),
    photos: z.array(assetUrl(3000)).max(MAX_GALLERY_PHOTOS, `An event can have up to ${MAX_GALLERY_PHOTOS} gallery photos.`).optional(),
    showContactName: z.boolean().nullable().optional(),
    showContactEmail: z.boolean().nullable().optional(),
    showContactPhone: z.boolean().nullable().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.eventDate && data.endDate && data.endDate < data.eventDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["endDate"],
        message: "End date must be on or after the start date.",
      });
    }
    const sameLocalDay =
      !data.eventDate || !data.endDate || data.endDate === data.eventDate;
    if (sameLocalDay && data.startTime && data.endTime && data.endTime <= data.startTime) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["endTime"],
        message: "End time must be after start time.",
      });
    }
    if (Array.isArray(data.waves)) {
      data.waves.forEach((w: unknown, i: number) => {
        if (!w || typeof w !== "object" || !("teamSize" in w)) return;
        const size = (w as { teamSize: unknown }).teamSize;
        if (size == null) return;
        if (teamSizeOf({ teamSize: size }) == null) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["waves", i, "teamSize"],
            message: `A team ticket needs between ${MIN_TEAM_SIZE} and ${MAX_TEAM_SIZE} people per team.`,
          });
        }
      });
    }
    const maxClose = data.endDate || data.eventDate;
    if (maxClose && Array.isArray(data.waves)) {
      data.waves.forEach((w: unknown, i: number) => {
        if (w && typeof w === "object" && "closes" in w && typeof (w as { closes: unknown }).closes === "string") {
          const closes = (w as { closes: string }).closes;
          if (closes && closes > maxClose) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ["waves", i, "closes"],
              message: "A ticket category cannot close after the event ends.",
            });
          }
        }
      });
    }
  });

export const adminEventPayloadSchema = eventPayloadSchema.extend({
  organiserId: z.string().min(1).max(255),
});

export const organiserEventPayloadSchema = eventPayloadSchema.extend({
  organiserId: z.string().min(1).max(255).optional(),
});
