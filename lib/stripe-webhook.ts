import type Stripe from "stripe";
import type { CompactParticipant } from "@/lib/registration-form";

export function parseParticipantsFromMetadata(meta: Stripe.Metadata): CompactParticipant[] {
  const participantCount = parseInt(meta.participantCount ?? "0", 10);
  if (participantCount > 0) {
    const participants: CompactParticipant[] = [];
    for (let i = 0; i < participantCount; i++) {
      const raw = meta[`participant${i}`];
      if (!raw) continue;
      participants.push(JSON.parse(raw) as CompactParticipant);
    }
    if (participants.length > 0) return participants;
  }

  if (meta.firstName || meta.userName) {
    return [{
      fn: meta.firstName ?? meta.userName?.split(" ")[0] ?? "",
      ln: meta.lastName ?? meta.userName?.split(" ").slice(1).join(" ") ?? "",
      dob: meta.dateOfBirth ?? "",
      em: (meta.userEmail ?? "").toLowerCase(),
      mob: meta.mobile ?? "",
      ecn: meta.emergencyContactName ?? "",
      ecp: meta.emergencyContactPhone ?? "",
    }];
  }

  return [];
}

export function parseTeamNamesFromMetadata(meta: Stripe.Metadata): string[] {
  if (!meta.teams) return [];
  try {
    const parsed: unknown = JSON.parse(meta.teams);
    return Array.isArray(parsed) ? parsed.map((n) => (typeof n === "string" ? n : "")) : [];
  } catch {
    return [];
  }
}

export const STRIPE_METADATA_MAX_KEYS = 50;
export const STRIPE_METADATA_MAX_VALUE_CHARS = 500;

export const SELF_FLAGS_METADATA_KEY = "selfFlags";

const METADATA_KEYS_ADDED_LATER = 1;

export function assertMetadataBudget(meta: Record<string, string>): void {
  const keys = Object.keys(meta);
  if (keys.length > STRIPE_METADATA_MAX_KEYS - METADATA_KEYS_ADDED_LATER) {
    throw new Error(
      `PaymentIntent metadata needs ${keys.length} keys, over Stripe's limit of ${STRIPE_METADATA_MAX_KEYS}.`,
    );
  }
  for (const key of keys) {
    if (meta[key].length > STRIPE_METADATA_MAX_VALUE_CHARS) {
      throw new Error(
        `PaymentIntent metadata key "${key}" is ${meta[key].length} characters, ` +
          `over Stripe's limit of ${STRIPE_METADATA_MAX_VALUE_CHARS}.`,
      );
    }
  }
}
