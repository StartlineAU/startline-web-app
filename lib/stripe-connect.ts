import type Stripe from "stripe";


type Account = Stripe.V2.Core.Account;

const CONFIGURATIONS = ["merchant", "recipient"] as const;

const INCLUDE = ["configuration.merchant", "configuration.recipient", "requirements"] as const;

export type IndividualPrefill = {
  given_name?:    string;
  surname?:       string;
  date_of_birth?: { day: number; month: number; year: number };
};

export function individualPrefill(legalName: string | null, dob: string | null): IndividualPrefill {
  const prefill: IndividualPrefill = {};

  const words = (legalName ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    prefill.given_name = words.slice(0, -1).join(" ");
    prefill.surname    = words[words.length - 1];
  }

  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob ?? "");
  if (m) {
    const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const date = new Date(Date.UTC(year, month - 1, day));
    const real = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
    const adult = new Date(Date.UTC(year + 18, month - 1, day)).getTime() <= Date.now();
    if (real && adult) prefill.date_of_birth = { day, month, year };
  }

  return prefill;
}

function isEmpty(prefill: IndividualPrefill): boolean {
  return Object.keys(prefill).length === 0;
}

export async function createConnectedAccount(stripe: Stripe, email: string): Promise<Account> {
  return stripe.v2.core.accounts.create({
    contact_email: email,
    dashboard:     "express",
    identity: { country: "AU" },
    defaults: {
      currency: "aud",
      responsibilities: { fees_collector: "application", losses_collector: "application" },
    },
    configuration: {
      merchant:  { capabilities: { card_payments: { requested: true } } },
      recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } },
    },
    include: [...INCLUDE],
  });
}

export async function prefillExistingAccount(
  stripe: Stripe,
  accountId: string,
  prefill: IndividualPrefill,
): Promise<void> {
  if (isEmpty(prefill)) return;
  const account = await stripe.v2.core.accounts.retrieve(accountId, { include: ["identity"] });
  if (account.identity?.entity_type !== "individual") return;
  const held = account.identity?.individual;

  const missing: IndividualPrefill = {};
  if (prefill.given_name && !held?.given_name) missing.given_name = prefill.given_name;
  if (prefill.surname && !held?.surname) missing.surname = prefill.surname;
  if (prefill.date_of_birth && !held?.date_of_birth) missing.date_of_birth = prefill.date_of_birth;
  if (isEmpty(missing)) return;

  await stripe.v2.core.accounts.update(accountId, { identity: { individual: missing } });
}

export async function createOnboardingLink(
  stripe: Stripe,
  accountId: string,
  urls: { returnUrl: string; refreshUrl: string },
): Promise<{ url: string }> {
  return stripe.v2.core.accountLinks.create({
    account:  accountId,
    use_case: {
      type: "account_onboarding",
      account_onboarding: {
        // @ts-expect-error v23 types describe the newer API; the pinned version still accepts this.
        configurations: [...CONFIGURATIONS],
        return_url:     urls.returnUrl,
        refresh_url:    urls.refreshUrl,
      },
    },
  });
}

export async function ensureManualPayouts(stripe: Stripe, accountId: string): Promise<void> {
  await stripe.balanceSettings.update(
    { payments: { payouts: { schedule: { interval: "manual" } } } },
    { stripeAccount: accountId },
  );
}

export type ConnectStatus = { chargesEnabled: boolean; payoutsEnabled: boolean };

export function connectStatusFromAccount(account: Account): ConnectStatus {
  const merchant  = account.configuration?.merchant?.capabilities;
  const recipient = account.configuration?.recipient?.capabilities;

  const cardPayments = merchant?.card_payments?.status === "active";
  const transfers    = recipient?.stripe_balance?.stripe_transfers?.status === "active";
  const payouts =
    recipient?.stripe_balance?.payouts?.status === "active" ||
    merchant?.stripe_balance?.payouts?.status === "active";

  return { chargesEnabled: cardPayments && transfers, payoutsEnabled: payouts };
}

export function isOnboardingComplete(status: ConnectStatus): boolean {
  return status.chargesEnabled && status.payoutsEnabled;
}

export function actionRequiredFromAccount(account: Account): boolean {
  return (account.requirements?.entries ?? []).some(
    (entry) =>
      entry.awaiting_action_from === "user" &&
      entry.minimum_deadline?.status !== "eventually_due",
  );
}

export type ConnectProgress = ConnectStatus & { actionRequired: boolean };

export async function retrieveConnectStatus(stripe: Stripe, accountId: string): Promise<ConnectProgress> {
  const account = await stripe.v2.core.accounts.retrieve(accountId, { include: [...INCLUDE] });
  return { ...connectStatusFromAccount(account), actionRequired: actionRequiredFromAccount(account) };
}

export const ACCOUNT_EVENT_TYPES = [
  "v2.core.account[configuration.merchant].capability_status_updated",
  "v2.core.account[configuration.recipient].capability_status_updated",
  "v2.core.account[requirements].updated",
] as const;
