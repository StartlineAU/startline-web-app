import { NextResponse } from "next/server";
import { requireOrganiser } from "@/lib/organiser-api-auth";
import prisma from "@/lib/prisma";
import { organiserUrl } from "@/lib/portal-domains";
import { getStripe, isStripeConfigured } from "@/lib/stripe";
import {
  createConnectedAccount, createOnboardingLink, ensureManualPayouts, individualPrefill, prefillExistingAccount,
} from "@/lib/stripe-connect";

const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

const GENERIC_ERROR = "Failed to create Stripe onboarding link.";

const STALE_ACCOUNT_CODES = new Set(["resource_missing", "account_invalid"]);

function stripeErrorCode(err: unknown): string | undefined {
  return typeof err === "object" && err !== null && "code" in err
    ? String((err as { code: unknown }).code)
    : undefined;
}

function logStripeError(step: string, err: unknown) {
  const e = err as
    | { type?: string; code?: string; param?: string; requestId?: string; message?: string }
    | undefined;
  console.error(`Stripe connect error (${step}):`, {
    type:      e?.type,
    code:      e?.code,
    param:     e?.param,
    requestId: e?.requestId,
    message:   e?.message ?? String(err),
  });
}

const ONBOARDING_URLS = {
  refreshUrl: organiserUrl("/organiser/payments?refresh=1", SITE),
  returnUrl:  organiserUrl("/organiser/payments/return", SITE),
};

export async function POST() {
  const auth = await requireOrganiser();
  if (auth.error) return auth.error;
  const session = auth.session;
  if (session.role !== "OWNER") {
    return NextResponse.json(
      { error: "Only an Owner can set up or change payouts." },
      { status: 403 },
    );
  }

  if (!isStripeConfigured()) {
    console.error("Stripe connect error: STRIPE_SECRET_KEY is not set on this environment.");
    return NextResponse.json(
      { error: "Payments are not available yet. Please contact Startline support." },
      { status: 503 },
    );
  }

  const stripe = getStripe();

  const organiser = await prisma.organiser
    .findUnique({
      where:  { id: session.sub },
      select: { stripeAccountId: true, email: true, legalName: true, dob: true, stripeOnboardingComplete: true },
    })
    .catch((err: unknown) => {
      console.error("Stripe connect error (organiser lookup):", err);
      return undefined;
    });

  if (organiser === undefined) return NextResponse.json({ error: GENERIC_ERROR }, { status: 503 });
  if (!organiser) return NextResponse.json({ error: "Organiser not found." }, { status: 404 });

  const prefill = individualPrefill(organiser.legalName, organiser.dob);

  const newAccount = async (replacing: string | null) => {
    const account = await createConnectedAccount(stripe, organiser.email);
    const stored = await prisma.organiser.updateMany({
      where: { id: session.sub, stripeAccountId: replacing },
      data:  { stripeAccountId: account.id, stripeOnboardingComplete: false },
    });
    if (stored.count === 1) return account.id;
    console.error("Stripe connect: another request stored an account first; unused account", account.id);
    const current = await prisma.organiser.findUnique({
      where: { id: session.sub },
      select: { stripeAccountId: true },
    });
    if (!current?.stripeAccountId) throw new Error("Connected account could not be stored.");
    return current.stripeAccountId;
  };

  let accountId: string;
  try {
    accountId = organiser.stripeAccountId ?? (await newAccount(null));
  } catch (err) {
    logStripeError("create account", err);
    return NextResponse.json({ error: GENERIC_ERROR }, { status: 503 });
  }

  if (organiser.stripeAccountId && !organiser.stripeOnboardingComplete) {
    try {
      await prefillExistingAccount(stripe, organiser.stripeAccountId, prefill);
    } catch (err) {
      logStripeError("prefill", err);
    }
  }

  const onboardingLink = async (id: string) => {
    await ensureManualPayouts(stripe, id);
    return createOnboardingLink(stripe, id, ONBOARDING_URLS);
  };

  try {
    const link = await onboardingLink(accountId);
    return NextResponse.json({ url: link.url });
  } catch (err) {
    const stale = organiser.stripeAccountId !== null && STALE_ACCOUNT_CODES.has(stripeErrorCode(err) ?? "");
    logStripeError(stale ? "stale account, replacing" : "account link", err);
    if (!stale) return NextResponse.json({ error: GENERIC_ERROR }, { status: 503 });
  }

  try {
    const link = await onboardingLink(await newAccount(organiser.stripeAccountId));
    return NextResponse.json({ url: link.url });
  } catch (err) {
    logStripeError("replace account", err);
    return NextResponse.json({ error: GENERIC_ERROR }, { status: 503 });
  }
}
