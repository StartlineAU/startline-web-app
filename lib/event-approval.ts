import { hasAbn } from "@/lib/abn";
import { isFreeEvent } from "@/lib/event-types";

export function takesPayments(registrationType: string | null | undefined, waves: unknown): boolean {
  return (registrationType ?? "startline") === "startline" && !isFreeEvent(waves);
}

export interface ApprovalCandidate {
  registrationType: string | null;
  waves: unknown;
  organiser: {
    abn: string | null;
    stripeOnboardingComplete: boolean;
  };
}

export function approvalBlocker(event: ApprovalCandidate): string | null {
  if (!takesPayments(event.registrationType, event.waves)) return null;
  if (!hasAbn(event.organiser.abn)) return "No ABN on file";
  if (!event.organiser.stripeOnboardingComplete) return "Stripe onboarding incomplete";
  return null;
}
