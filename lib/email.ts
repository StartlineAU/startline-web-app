import { Resend } from "resend";
import { renderEmail, type RenderedEmail } from "@/emails/render";
import { RegistrationConfirmationEmail } from "@/emails/registration-confirmation";
import { EventApprovedEmail } from "@/emails/event-approved";
import { EventRejectedEmail } from "@/emails/event-rejected";
import { EventFinishedEmail } from "@/emails/event-finished";
import { EventSubmittedForReviewEmail } from "@/emails/event-submitted-for-review";
import { ReviewReportedEmail } from "@/emails/review-reported";
import { TeamDetailsNeededEmail } from "@/emails/team-details-needed";
import { FollowedOrganiserEventEmail } from "@/emails/followed-organiser-event";
import { ReviewReminderEmail } from "@/emails/review-reminder";
import { EventChangedEmail } from "@/emails/event-changed";
import { EventAnnouncementEmail } from "@/emails/event-announcement";
import { RemovedFromEventEmail } from "@/emails/removed-from-event";
import { EventEditPendingReviewEmail } from "@/emails/event-edit-pending-review";
import { EventEditDecisionEmail } from "@/emails/event-edit-decision";
import { RefundRequestEmail } from "@/emails/refund-request";
import { RefundOverrideEmail } from "@/emails/refund-override";
import { RefundDecisionEmail, type RefundDecisionOutcome } from "@/emails/refund-decision";
import { EventCancelledEmail } from "@/emails/event-cancelled";
import { EventCancelledByStartlineEmail } from "@/emails/event-cancelled-by-startline";
import { AccountSecurityNoticeEmail } from "@/emails/account-security-notice";
import { OrganiserInviteEmail } from "@/emails/organiser-invite";
import { OrganiserClaimEmail } from "@/emails/organiser-claim";
import { PaymentAdjustmentEmail } from "@/emails/payment-adjustment";
import { EntryNotConfirmedEmail } from "@/emails/entry-not-confirmed";
import { SUPPORT_EMAIL } from "@/lib/contact";
import { formatEmailDate, formatEmailTime } from "@/lib/email-format";
import { formatEventPlace } from "@/lib/event-place";
import { adminUrl, organiserUrl } from "@/lib/portal-domains";
import { reportCaught } from "@/lib/error-reporting";
import { reviewFormPath } from "@/lib/review-helpers";
import { activityEntryUrl } from "@/lib/activity-links";

// Every email is a React Email template under emails/, rendered to HTML plus
// a plain-text part. Templates escape whatever they are given, so nothing here
// builds HTML by hand.

const getResend = () => {
  if (!process.env.RESEND_API_KEY) return null;
  return new Resend(process.env.RESEND_API_KEY);
};

const FROM = "Startline <events@startlineau.com>";
const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

function getEmailFrom(): string {
  return process.env.RESEND_FROM ?? FROM;
}

export interface BuiltEmail extends RenderedEmail {
  subject: string;
}

const firstNameGreeting = (name?: string | null) => {
  const first = name?.trim().split(/\s+/)[0];
  return first ? `Hi ${first},` : "Hi,";
};

/**
 * Send one email, and throw if Resend did not accept it.
 *
 * The Resend SDK never throws: a 429, an outage or a refused address comes
 * back as `{ error }`. Checking it here means every caller's existing catch
 * sees the failure and reports it.
 */
async function sendOne(to: string | string[], { subject, html, text }: BuiltEmail) {
  const resend = getResend();
  if (!resend) return;
  const { error } = await resend.emails.send({ from: getEmailFrom(), to, subject, html, text });
  if (error) {
    throw new Error(`Resend refused "${subject}": ${error.name ?? "error"}: ${error.message}`);
  }
}

/** Resend's batch endpoint takes at most this many messages per call. */
const BATCH_LIMIT = 100;

/**
 * Send a set of personalised emails with one Resend call per 100 messages.
 *
 * Fan-outs (followers, entrants, wave changes) used to send one request per
 * person. That held the organiser's request open for every send, and a burst
 * over Resend's per-second limit dropped the rest with a 429. A failed chunk is
 * logged and skipped so the next chunk still goes. Returns how many were
 * accepted.
 */
export async function sendEmailBatch(
  messages: { to: string; email: BuiltEmail }[],
  what: string,
): Promise<number> {
  if (messages.length === 0) return 0;
  const resend = getResend();
  if (!resend) {
    console.warn(`RESEND_API_KEY not configured — skipping ${what}`);
    return 0;
  }
  const from = getEmailFrom();
  let sent = 0;
  for (let i = 0; i < messages.length; i += BATCH_LIMIT) {
    const chunk = messages.slice(i, i + BATCH_LIMIT);
    try {
      const result = await resend.batch.send(
        chunk.map(({ to, email: { subject, html, text } }) => ({ from, to, subject, html, text })),
      );
      if (result.error) throw new Error(result.error.message);
      sent += chunk.length;
    } catch (err) {
      console.error(`Resend batch failed for ${what}:`, err);
      reportCaught(err, "email:batch");
    }
  }
  return sent;
}

// ── Registration Confirmation ─────────────────────────────────────────────────
export interface RegistrationEmailData {
  eventId: string;
  eventName: string;
  eventSeries?: string;
  /** `yyyy-mm-dd` as stored, or already formatted. */
  eventDate: string;
  /** `HH:mm` as stored, or already formatted. */
  startTime: string;
  category: string;
  /** Display-ready; see formatEventPlace. */
  location: string;
  bib?: string;
  /** Team entry, display-ready: "Harbour Hustlers (team of 4)". */
  team?: string;
  registrationFee: string;
  serviceFee: string;
  total: string;
  userEmail: string;
  calendarUrl?: string | null;
  /** The entry's "Add to my profile" link, when one could be signed. */
  claimUrl?: string | null;
  /** The entry's "Request a refund" link, for a paid entry when one could be signed. */
  refundUrl?: string | null;
  /** The change-of-mind policy the entry was sold under, as dated lines. */
  refundPolicyLines?: string[];
  /** What part of the ticket, fee and total comes back (#492). */
  refundNotes?: { ticket: string | null; fee: string | null; total: string | null };
}

export async function buildRegistrationConfirmationEmail(data: RegistrationEmailData): Promise<BuiltEmail> {
  const rendered = await renderEmail(
    RegistrationConfirmationEmail({
      ...data,
      eventDate: formatEmailDate(data.eventDate),
      startTime: formatEmailTime(data.startTime),
    }),
  );
  return { subject: `You're registered for ${data.eventName}`, ...rendered };
}

/** Where an entry's "Request a refund" link lands: the refund form, with that entry chosen. */
export function entryRefundUrl(token: string, eventId: string, { siteUrl = SITE } = {}): string {
  return `${siteUrl}/refunds?event=${encodeURIComponent(eventId)}&t=${encodeURIComponent(token)}`;
}

/** Where an entry's "Add to my profile" link lands (#598). */
export function entryClaimUrl(token: string, { siteUrl = SITE } = {}): string {
  return `${siteUrl}/race/claim?t=${encodeURIComponent(token)}`;
}

export async function sendRegistrationConfirmationEmail(to: string, data: RegistrationEmailData) {
  if (!getResend()) return;
  await sendOne(to, await buildRegistrationConfirmationEmail(data));
}

// ── Event approved / rejected (organiser) ─────────────────────────────────────
// `to` is every recipient on one message. They all belong to the same
// organisation, so seeing each other's address is expected.
export async function buildEventApprovedEmail(eventTitle: string, { siteUrl = SITE } = {}): Promise<BuiltEmail> {
  const rendered = await renderEmail(
    EventApprovedEmail({ eventTitle, dashboardUrl: organiserUrl("/organiser/dashboard", siteUrl) }),
  );
  return { subject: `Your event "${eventTitle}" is now live`, ...rendered };
}

export async function sendEventApprovedEmail(email: string | string[], eventTitle: string) {
  if (!getResend()) return;
  await sendOne(email, await buildEventApprovedEmail(eventTitle));
}

// ── Event finished (organisers, #561) ─────────────────────────────────────────
export interface EventFinishedEmailData {
  eventId: string;
  eventTitle: string;
  entries: number;
  checkedIn: number;
  withResults: number;
}

export async function buildEventFinishedEmail(
  { eventId, ...data }: EventFinishedEmailData,
  { siteUrl = SITE } = {},
): Promise<BuiltEmail> {
  const rendered = await renderEmail(
    EventFinishedEmail({
      ...data,
      // A finished event's dashboard opens on results.
      dashboardUrl: organiserUrl(`/organiser/events/${encodeURIComponent(eventId)}/dashboard`, siteUrl),
    }),
  );
  return { subject: `"${data.eventTitle}" has finished`, ...rendered };
}

export async function sendEventFinishedEmail(email: string | string[], data: EventFinishedEmailData) {
  if (!getResend()) return;
  await sendOne(email, await buildEventFinishedEmail(data));
}

export async function buildEventRejectedEmail(
  eventTitle: string,
  reason?: string,
  { siteUrl = SITE } = {},
): Promise<BuiltEmail> {
  const rendered = await renderEmail(
    EventRejectedEmail({ eventTitle, reason, dashboardUrl: organiserUrl("/organiser/dashboard", siteUrl) }),
  );
  return { subject: `Update on your event "${eventTitle}"`, ...rendered };
}

export async function sendEventRejectedEmail(email: string | string[], eventTitle: string, reason?: string) {
  if (!getResend()) return;
  await sendOne(email, await buildEventRejectedEmail(eventTitle, reason));
}

// ── Event submitted for review (admins) ───────────────────────────────────────
export interface EventSubmittedForReviewEmailData {
  eventId: string;
  eventTitle: string;
  organiserName: string;
  eventDate?: string | null;
  city?: string | null;
  state?: string | null;
  discipline?: string | null;
  /** From approvalBlocker(): why approve will be unavailable, if it will be. */
  blocker?: string | null;
}

interface AdminEmailOptions {
  environment?: string;
  siteUrl?: string;
}

// Staging shares the Resend key, so without the tag a test submission there
// reads exactly like a real organiser waiting on prod.
const stagingTag = (environment: string | undefined) => (environment === "staging" ? "[Staging] " : "");

export async function buildEventSubmittedForReviewEmail(
  data: EventSubmittedForReviewEmailData,
  { environment = process.env.ENV, siteUrl = SITE }: AdminEmailOptions = {},
): Promise<BuiltEmail> {
  const tag = stagingTag(environment);
  const rendered = await renderEmail(
    EventSubmittedForReviewEmail({
      tag,
      eventTitle: data.eventTitle,
      organiserName: data.organiserName,
      eventDate: formatEmailDate(data.eventDate),
      location: formatEventPlace({ city: data.city, state: data.state }) || null,
      discipline: data.discipline,
      blocker: data.blocker,
      previewUrl: adminUrl(`/admin/events/${encodeURIComponent(data.eventId)}`, siteUrl),
      queueUrl: adminUrl("/admin/events?status=PENDING", siteUrl),
    }),
  );
  return { subject: `${tag}New event to review: ${data.eventTitle}`, ...rendered };
}

/**
 * One email per admin rather than one to all of them, so each lands as a
 * personal notification. Resend's batch endpoint takes up to 100 per call and
 * keeps a burst of sends clear of its per-second rate limit.
 */
export async function sendEventSubmittedForReviewEmails(
  recipients: string[],
  data: EventSubmittedForReviewEmailData,
) {
  if (recipients.length === 0) return;
  await sendToEachAdmin(recipients, await buildEventSubmittedForReviewEmail(data), "admin review notification");
}

async function sendToEachAdmin(recipients: string[], { subject, html, text }: BuiltEmail, what: string) {
  if (recipients.length === 0) return;
  const resend = getResend();
  if (!resend) {
    console.warn(`RESEND_API_KEY not configured — skipping ${what}`);
    return;
  }
  const from = getEmailFrom();
  for (let i = 0; i < recipients.length; i += BATCH_LIMIT) {
    const chunk = recipients.slice(i, i + BATCH_LIMIT);
    const result = await resend.batch.send(chunk.map((to) => ({ from, to, subject, html, text })));
    if (result.error) throw new Error(`Resend error: ${result.error.message}`);
  }
}

// ── Review reported (admins) ──────────────────────────────────────────────────
export interface ReviewReportedEmailData {
  reviewTitle: string;
  reviewBody: string;
  reviewerName: string;
  organiserName: string;
  eventTitle?: string | null;
  reason: string;
  /** Reports on this review so far, including this one. */
  reportCount: number;
}

export async function buildReviewReportedEmail(
  data: ReviewReportedEmailData,
  { environment = process.env.ENV, siteUrl = SITE }: AdminEmailOptions = {},
): Promise<BuiltEmail> {
  const tag = stagingTag(environment);
  const count = data.reportCount > 1 ? ` (${data.reportCount} reports)` : "";
  const rendered = await renderEmail(
    ReviewReportedEmail({
      tag,
      count,
      reviewTitle: data.reviewTitle,
      reviewerName: data.reviewerName,
      about: [data.organiserName, data.eventTitle].filter(Boolean).join(" · "),
      excerpt: data.reviewBody.length > 300 ? `${data.reviewBody.slice(0, 300)}…` : data.reviewBody,
      reason: data.reason,
      queueUrl: adminUrl("/admin/reviews?filter=reported", siteUrl),
    }),
  );
  return { subject: `${tag}Review reported: ${data.reviewTitle}${count}`, ...rendered };
}

export async function sendReviewReportedEmails(recipients: string[], data: ReviewReportedEmailData) {
  if (recipients.length === 0) return;
  await sendToEachAdmin(recipients, await buildReviewReportedEmail(data), "review report notification");
}

// ── Refund or dispute in Stripe (admins) ──────────────────────────────────────
export interface PaymentAdjustmentEmailData {
  heading: string;
  tone: "success" | "info" | "danger" | "warning";
  title: string;
  sub: string;
  eventTitle: string;
  organiserName: string;
  items: { label: string; value: string }[];
}

export async function buildPaymentAdjustmentEmail(
  data: PaymentAdjustmentEmailData,
  { environment = process.env.ENV, siteUrl = SITE }: AdminEmailOptions = {},
): Promise<BuiltEmail> {
  const tag = stagingTag(environment);
  const rendered = await renderEmail(
    PaymentAdjustmentEmail({
      tag,
      ...data,
      payoutsUrl: adminUrl("/admin/payouts", siteUrl),
    }),
  );
  return { subject: `${tag}${data.heading}: ${data.eventTitle}`, ...rendered };
}

export async function sendPaymentAdjustmentEmails(recipients: string[], data: PaymentAdjustmentEmailData) {
  if (recipients.length === 0) return;
  await sendToEachAdmin(recipients, await buildPaymentAdjustmentEmail(data), "payment adjustment alert");
}

// ── Team details needed (buyer) ───────────────────────────────────────────────
export interface TeamDetailsNeededEmailData {
  buyerName?: string | null;
  /** The button opens this event's team places in Activity (#622). */
  eventId: string;
  eventTitle: string;
  eventDate?: string | null;
  teams: { name: string; size: number; missing: number }[];
}

export async function buildTeamDetailsNeededEmail(
  to: string,
  data: TeamDetailsNeededEmailData,
  { siteUrl = SITE } = {},
): Promise<BuiltEmail> {
  const rendered = await renderEmail(
    TeamDetailsNeededEmail({
      greeting: firstNameGreeting(data.buyerName),
      eventTitle: data.eventTitle,
      eventDate: formatEmailDate(data.eventDate),
      teams: data.teams,
      activityUrl: activityEntryUrl(siteUrl, data.eventId, "team-details"),
      sentTo: to,
    }),
  );
  return { subject: `Add your team's details for ${data.eventTitle}`, ...rendered };
}

export async function sendTeamDetailsNeededEmail(to: string, data: TeamDetailsNeededEmailData) {
  if (!getResend()) return;
  await sendOne(to, await buildTeamDetailsNeededEmail(to, data));
}

// ── Followed organiser event live ─────────────────────────────────────────────
export interface FollowedOrganiserEventEmailData {
  followerName?: string | null;
  organiserName: string;
  eventTitle: string;
  eventId: string;
  eventDate?: string | null;
  city?: string | null;
}

export async function buildFollowedOrganiserEventEmail(
  to: string,
  data: FollowedOrganiserEventEmailData,
  { siteUrl = SITE } = {},
): Promise<BuiltEmail> {
  const rendered = await renderEmail(
    FollowedOrganiserEventEmail({
      greeting: firstNameGreeting(data.followerName),
      organiserName: data.organiserName,
      eventTitle: data.eventTitle,
      eventDate: formatEmailDate(data.eventDate),
      city: data.city,
      eventUrl: `${siteUrl}/events/${encodeURIComponent(data.eventId)}`,
      sentTo: to,
    }),
  );
  return { subject: `${data.organiserName} posted ${data.eventTitle}`, ...rendered };
}

export async function sendFollowedOrganiserEventEmails(
  items: { to: string; data: FollowedOrganiserEventEmailData }[],
) {
  if (items.length === 0 || !getResend()) return 0;
  const messages = await Promise.all(
    items.map(async ({ to, data }) => ({ to, email: await buildFollowedOrganiserEventEmail(to, data) })),
  );
  return sendEmailBatch(messages, "followed organiser event emails");
}

// ── Review reminder (athlete) ─────────────────────────────────────────────────
// The morning after a race: review the organiser (#637). Links straight to the
// review form for that event; a signed-out athlete signs in on the way.
export interface ReviewReminderEmailData {
  athleteName?: string | null;
  eventId: string;
  eventTitle: string;
  organiserId: string;
  organiserName: string;
}

export async function buildReviewReminderEmail(
  to: string,
  data: ReviewReminderEmailData,
  { siteUrl = SITE } = {},
): Promise<BuiltEmail> {
  const rendered = await renderEmail(
    ReviewReminderEmail({
      greeting: firstNameGreeting(data.athleteName),
      eventTitle: data.eventTitle,
      organiserName: data.organiserName,
      reviewUrl: `${siteUrl}${reviewFormPath(data.organiserId, data.eventId)}`,
      alertsUrl: `${siteUrl}/?settings=alerts`,
      sentTo: to,
    }),
  );
  return { subject: `How was ${data.eventTitle}? Review ${data.organiserName}`, ...rendered };
}

export async function sendReviewReminderEmails(
  items: { to: string; data: ReviewReminderEmailData }[],
) {
  if (items.length === 0 || !getResend()) return 0;
  const messages = await Promise.all(
    items.map(async ({ to, data }) => ({ to, email: await buildReviewReminderEmail(to, data) })),
  );
  return sendEmailBatch(messages, "review reminder emails");
}

// ── Event changed (athlete) ───────────────────────────────────────────────────
// The organiser moved the date, time or venue, or changed the type of an event
// this athlete had already entered. There is no automatic refund: anyone
// affected is told to raise it through Support, where the organiser decides
// and Startline issues the refund.
export interface EventChangeLine {
  label: string;
  from: string;
  to: string;
}

export interface EventChangedEmailData {
  athleteName?: string | null;
  eventId: string;
  eventTitle: string;
  organiserName: string;
  changes: EventChangeLine[];
}

export async function buildEventChangedEmail(
  data: EventChangedEmailData,
  { siteUrl = SITE }: { siteUrl?: string } = {},
): Promise<BuiltEmail> {
  const rendered = await renderEmail(
    EventChangedEmail({
      greeting: firstNameGreeting(data.athleteName),
      eventTitle: data.eventTitle,
      organiserName: data.organiserName,
      changes: data.changes,
      supportUrl: `${siteUrl}/refunds?event=${encodeURIComponent(data.eventId)}`,
    }),
  );
  return { subject: `${data.eventTitle} has changed`, ...rendered };
}

export async function sendEventChangedEmails(items: { to: string; data: EventChangedEmailData }[]) {
  if (items.length === 0 || !getResend()) return 0;
  const messages = await Promise.all(
    items.map(async ({ to, data }) => ({ to, email: await buildEventChangedEmail(data) })),
  );
  return sendEmailBatch(messages, "event changed emails");
}

// ── Event announcement (athletes) ─────────────────────────────────────────────
// The organiser posted an announcement for an event this athlete has entered.
// It is also on their ticket in Activity, so the email links there.
export interface EventAnnouncementEmailData {
  athleteName?: string | null;
  eventTitle: string;
  organiserName: string;
  announcementTitle: string;
  /** Plain text, one line per paragraph or list item. */
  body: string;
}

export async function buildEventAnnouncementEmail(
  data: EventAnnouncementEmailData,
  { siteUrl = SITE }: { siteUrl?: string } = {},
): Promise<BuiltEmail> {
  const rendered = await renderEmail(
    EventAnnouncementEmail({
      greeting: firstNameGreeting(data.athleteName),
      eventTitle: data.eventTitle,
      organiserName: data.organiserName,
      announcementTitle: data.announcementTitle,
      body: data.body,
      activityUrl: `${siteUrl}/activity`,
    }),
  );
  return { subject: `${data.eventTitle}: ${data.announcementTitle}`, ...rendered };
}

export async function sendEventAnnouncementEmails(
  items: { to: string; data: EventAnnouncementEmailData }[],
): Promise<number> {
  if (items.length === 0 || !getResend()) return 0;
  const messages = await Promise.all(
    items.map(async ({ to, data }) => ({ to, email: await buildEventAnnouncementEmail(data) })),
  );
  return sendEmailBatch(messages, "event announcement");
}

// ── Organiser removed an athlete's entry (#571) ───────────────────────────────
export interface RemovedFromEventEmailData {
  athleteName?: string | null;
  eventTitle: string;
  organiserName: string;
  reasonLabel: string;
  note?: string | null;
  refundCents: number;
  noRefund: boolean;
  blocked: boolean;
  /** Set when the place on this team was given to someone else. */
  teamName?: string | null;
}

export async function buildRemovedFromEventEmail(
  data: RemovedFromEventEmailData,
  { siteUrl = SITE }: { siteUrl?: string } = {},
): Promise<BuiltEmail> {
  const rendered = await renderEmail(
    RemovedFromEventEmail({
      greeting: firstNameGreeting(data.athleteName),
      eventTitle: data.eventTitle,
      organiserName: data.organiserName,
      reasonLabel: data.reasonLabel,
      note: data.note,
      refundAmount: data.refundCents > 0 ? `$${(data.refundCents / 100).toFixed(2)}` : null,
      noRefund: data.noRefund,
      blocked: data.blocked,
      replacedOnTeam: data.teamName ?? null,
      activityUrl: `${siteUrl}/activity`,
      supportUrl: `${siteUrl}/contact`,
    }),
  );
  return { subject: `You've been removed from ${data.eventTitle}`, ...rendered };
}

export async function sendRemovedFromEventEmail(to: string, data: RemovedFromEventEmailData) {
  if (!to || !getResend()) return;
  await sendOne(to, await buildRemovedFromEventEmail(data));
}

// ── Edit of a published event waiting for review (admins) ─────────────────────
// An unverified organiser cannot change a live listing in place. Admins get
// this while the approved version stays on sale.
export interface EventEditPendingReviewEmailData {
  eventId: string;
  eventTitle: string;
  organiserName: string;
  changes: EventChangeLine[];
}

export async function buildEventEditPendingReviewEmail(
  data: EventEditPendingReviewEmailData,
  { environment = process.env.ENV, siteUrl = SITE }: AdminEmailOptions = {},
): Promise<BuiltEmail> {
  const tag = stagingTag(environment);
  const rendered = await renderEmail(
    EventEditPendingReviewEmail({
      tag,
      eventTitle: data.eventTitle,
      organiserName: data.organiserName,
      changes: data.changes,
      eventUrl: adminUrl(`/admin/events/${encodeURIComponent(data.eventId)}`, siteUrl),
    }),
  );
  return { subject: `${tag}Event edit to review: ${data.eventTitle}`, ...rendered };
}

export async function sendEventEditPendingReviewEmails(
  recipients: string[],
  data: EventEditPendingReviewEmailData,
) {
  if (recipients.length === 0) return;
  await sendToEachAdmin(recipients, await buildEventEditPendingReviewEmail(data), "event edit review notification");
}

// ── Edit decision (organiser) ─────────────────────────────────────────────────
export interface EventEditDecisionEmailData {
  eventTitle: string;
  approved: boolean;
  reason?: string;
  eventUrl: string;
}

export async function buildEventEditDecisionEmail(data: EventEditDecisionEmailData): Promise<BuiltEmail> {
  const rendered = await renderEmail(EventEditDecisionEmail(data));
  return {
    subject: data.approved
      ? `Your changes to ${data.eventTitle} are live`
      : `Changes to ${data.eventTitle} were not approved`,
    ...rendered,
  };
}

export async function sendEventEditDecisionEmail(to: string, data: EventEditDecisionEmailData) {
  if (!getResend()) return;
  await sendOne(to, await buildEventEditDecisionEmail(data));
}

// ── Refund request (organiser and admins) ─────────────────────────────────────
// The organiser decides on a refund ticket and Startline issues the refund
// (#570). Admins are told too, so they can issue it or step in once the
// organiser's window has passed. Nothing is issued from the form.
export interface RefundRequestEmailData {
  ticketId: string;
  athleteName: string;
  athleteEmail: string;
  eventTitle: string;
  eventDate: string | null;
  reason: string;
  eventUrl: string;
  audience: "organiser" | "admin";
  /** When the organiser's window to respond closes. */
  respondBy: Date;
}

const RESPOND_BY_FORMAT = new Intl.DateTimeFormat("en-AU", {
  weekday: "long",
  day: "numeric",
  month: "long",
  timeZone: "Australia/Sydney",
});

export async function buildRefundRequestEmail(data: RefundRequestEmailData): Promise<BuiltEmail> {
  const rendered = await renderEmail(
    RefundRequestEmail({
      ...data,
      eventDate: formatEmailDate(data.eventDate),
      respondBy: RESPOND_BY_FORMAT.format(data.respondBy),
    }),
  );
  return { subject: `Refund request: ${data.eventTitle}`, ...rendered };
}

export async function sendRefundRequestEmail(to: string, data: RefundRequestEmailData) {
  if (!getResend()) return;
  await sendOne(to, await buildRefundRequestEmail(data));
}

// ── Refund request outcome (athlete) ──────────────────────────────────────────
// Where the athlete's own refund request has got to (#492). Always sent: the
// athlete asked, so they hear back whatever the organisation's settings.
export interface RefundDecisionEmailData {
  outcome: RefundDecisionOutcome;
  athleteName?: string | null;
  eventTitle: string;
  organiserName: string;
  /** The refund issued, or the policy quote on a request. Null to leave it out. */
  amountCents: number | null;
  full: boolean;
  reasonLabel?: string | null;
  note?: string | null;
  respondBy?: string | null;
  /** Who decided: the organiser (default) or Startline. */
  decidedBy?: "organiser" | "startline";
  ticketId: string;
}

const REFUND_DECISION_SUBJECT: Record<RefundDecisionOutcome, (title: string) => string> = {
  requested: (t) => `Refund request received: ${t}`,
  refunded: (t) => `Your refund is on its way: ${t}`,
  approved: (t) => `Refund approved: ${t}`,
  declined: (t) => `Refund request declined: ${t}`,
};

export async function buildRefundDecisionEmail(
  data: RefundDecisionEmailData,
  { siteUrl = SITE }: { siteUrl?: string } = {},
): Promise<BuiltEmail> {
  const rendered = await renderEmail(
    RefundDecisionEmail({
      outcome: data.outcome,
      greeting: firstNameGreeting(data.athleteName),
      eventTitle: data.eventTitle,
      organiserName: data.organiserName,
      amount: data.amountCents != null ? `$${(data.amountCents / 100).toFixed(2)}` : null,
      full: data.full,
      reasonLabel: data.reasonLabel ?? null,
      note: data.note ?? null,
      respondBy: data.respondBy ?? null,
      decidedBy: data.decidedBy ?? "organiser",
      ticketRef: data.ticketId.slice(0, 8),
      activityUrl: `${siteUrl}/activity`,
      // "Need help from Startline?" is a question, not a new refund request.
      supportUrl: `${siteUrl}/contact`,
    }),
  );
  return { subject: REFUND_DECISION_SUBJECT[data.outcome](data.eventTitle), ...rendered };
}

export async function sendRefundDecisionEmail(to: string, data: RefundDecisionEmailData) {
  if (!to || !getResend()) return;
  await sendOne(to, await buildRefundDecisionEmail(data));
}

// ── Refund override (organiser) ───────────────────────────────────────────────
// Startline decided a refund ticket over the organisation's head. Always sent:
// an override is the exception the organisation must hear about.
export interface RefundOverrideEmailData {
  athleteName: string;
  eventTitle: string;
  organiserDecision: "approved" | "declined" | null;
  decision: "approved" | "declined";
  note: string;
}

export async function buildRefundOverrideEmail(data: RefundOverrideEmailData): Promise<BuiltEmail> {
  const rendered = await renderEmail(
    RefundOverrideEmail({ ...data, refundsUrl: organiserUrl("/organiser/refunds", SITE) }),
  );
  return { subject: `Startline changed a refund decision: ${data.eventTitle}`, ...rendered };
}

export async function sendRefundOverrideEmails(to: string[], data: RefundOverrideEmailData): Promise<number> {
  if (to.length === 0) return 0;
  const email = await buildRefundOverrideEmail(data);
  return sendEmailBatch(to.map((addr) => ({ to: addr, email })), "refund override");
}

// ── Event cancelled (athletes) ────────────────────────────────────────────────
// The event is off. Says how much is coming back so the athlete can check it
// against what they paid: everything, booking fee included.
export interface EventCancelledEmailData {
  eventId: string;
  eventTitle: string;
  eventDate: string | null;
  /** Cents being returned to this athlete. 0 for a free entry. */
  refundCents: number;
  reason: string | null;
  /** Who called it off, so the reason is attributed to them. Default organiser. */
  cancelledBy?: "organiser" | "admin";
}

export async function buildEventCancelledEmail(data: EventCancelledEmailData): Promise<BuiltEmail> {
  const rendered = await renderEmail(
    EventCancelledEmail({
      eventTitle: data.eventTitle,
      eventDate: formatEmailDate(data.eventDate),
      refundAmount: data.refundCents > 0 ? `$${(data.refundCents / 100).toFixed(2)}` : null,
      reason: data.reason,
      reasonFrom: data.cancelledBy === "admin" ? "Startline" : "the organiser",
      // The event page, not Activity: it says the event is cancelled and that
      // everyone is refunded in full, and it reads the same signed out (#596).
      eventUrl: `${SITE}/events/${encodeURIComponent(data.eventId)}`,
    }),
  );
  return { subject: `Cancelled: ${data.eventTitle}`, ...rendered };
}

export async function sendEventCancelledEmails(
  items: { to: string; data: EventCancelledEmailData }[],
): Promise<number> {
  const messages = await Promise.all(
    items.map(async ({ to, data }) => ({ to, email: await buildEventCancelledEmail(data) })),
  );
  return sendEmailBatch(messages, "event cancelled");
}

// ── Event cancelled by Startline (organisation, #636) ───────────────────────
// A required notice: an admin called the organiser's event off, and the
// organiser has to hear it from more than the in-app feed. Never gated by the
// organisation's notification preferences. One message to every recipient:
// they all belong to the same organisation.
export interface EventCancelledByStartlineEmailData {
  eventId: string;
  eventTitle: string;
  eventDate: string | null;
  reason: string | null;
  /** From organiserCancellationEffect in lib/event-cancellation.ts. */
  effect: string;
  paidEntries: number;
  refundCents: number;
  releasedEntries: number;
}

export async function buildEventCancelledByStartlineEmail(
  data: EventCancelledByStartlineEmailData,
  { siteUrl = SITE } = {},
): Promise<BuiltEmail> {
  const rendered = await renderEmail(
    EventCancelledByStartlineEmail({
      eventTitle: data.eventTitle,
      eventDate: formatEmailDate(data.eventDate),
      reason: data.reason,
      effect: data.effect,
      refunds: data.paidEntries > 0
        ? `${data.paidEntries} paid ${data.paidEntries === 1 ? "entry" : "entries"}, $${(data.refundCents / 100).toFixed(2)} in all`
        : null,
      released: data.releasedEntries,
      eventUrl: organiserUrl(`/organiser/events/${encodeURIComponent(data.eventId)}`, siteUrl),
      supportEmail: SUPPORT_EMAIL,
    }),
  );
  return { subject: `Startline cancelled your event "${data.eventTitle}"`, ...rendered };
}

export async function sendEventCancelledByStartlineEmail(
  to: string[],
  data: EventCancelledByStartlineEmailData,
): Promise<void> {
  if (to.length === 0 || !getResend()) return;
  await sendOne(to, await buildEventCancelledByStartlineEmail(data));
}

// ── Paid entry not confirmed (#569) ──────────────────────────────────────────
// The athlete paid, but the order could not become entries: the event filled,
// closed or changed while they were at the card form. Usually the card was only
// authorised and the hold is released; an older or already-captured payment is
// refunded instead.
export interface EntryNotConfirmedEmailData {
  athleteName?: string | null;
  eventId: string;
  eventTitle: string;
  reason: string;
  charged: boolean;
  amountCents: number;
}

export async function buildEntryNotConfirmedEmail(
  data: EntryNotConfirmedEmailData,
  { siteUrl = SITE }: { siteUrl?: string } = {},
): Promise<BuiltEmail> {
  const rendered = await renderEmail(
    EntryNotConfirmedEmail({
      greeting: firstNameGreeting(data.athleteName),
      eventTitle: data.eventTitle,
      reason: data.reason,
      charged: data.charged,
      amount: `$${(data.amountCents / 100).toFixed(2)}`,
      eventUrl: `${siteUrl}/events/${encodeURIComponent(data.eventId)}`,
      supportUrl: `${siteUrl}/support`,
    }),
  );
  const subject = data.charged
    ? `Your entry for ${data.eventTitle} wasn't confirmed: refund on its way`
    : `Your entry for ${data.eventTitle} wasn't confirmed: you haven't been charged`;
  return { subject, ...rendered };
}

export async function sendEntryNotConfirmedEmail(to: string, data: EntryNotConfirmedEmailData) {
  if (!to || !getResend()) return;
  await sendOne(to, await buildEntryNotConfirmedEmail(data));
}

// ── Account security notice ──────────────────────────────────────────────────
// Something that controls access to the account changed. Sent so that a change
// made with a stolen session reaches the owner. Never throws: the change has
// already happened and must not be reported as failed over an email.
export async function buildAccountSecurityNoticeEmail(change: string): Promise<BuiltEmail> {
  const rendered = await renderEmail(AccountSecurityNoticeEmail({ change, supportEmail: SUPPORT_EMAIL }));
  return { subject: "A security change was made to your Startline account", ...rendered };
}

export async function sendAccountSecurityNotice(to: string | null | undefined, change: string): Promise<void> {
  if (!to || !to.includes("@") || !getResend()) return;
  try {
    await sendOne(to, await buildAccountSecurityNoticeEmail(change));
  } catch (err) {
    console.error("Account security notice failed:", err);
    reportCaught(err, "email:security-notice");
  }
}

// ── Organiser invitation ─────────────────────────────────────────────────────
export interface OrganiserInviteEmailData {
  organisationName: string;
  inviteUrl: string;
  expiresInDays: number;
}

export async function buildOrganiserInviteEmail(data: OrganiserInviteEmailData): Promise<BuiltEmail> {
  const rendered = await renderEmail(OrganiserInviteEmail(data));
  return { subject: `You're invited to help run ${data.organisationName} on Startline`, ...rendered };
}

export async function sendOrganiserInviteEmail(to: string, data: OrganiserInviteEmailData): Promise<void> {
  if (!getResend()) return;
  await sendOne(to, await buildOrganiserInviteEmail(data));
}

// ── Organiser claim invitation ───────────────────────────────────────────────
// An admin set the organisation up; this invites the organiser to own it.
export async function buildOrganiserClaimEmail(data: OrganiserInviteEmailData): Promise<BuiltEmail> {
  const rendered = await renderEmail(OrganiserClaimEmail(data));
  return { subject: `Claim ${data.organisationName} on Startline`, ...rendered };
}

export async function sendOrganiserClaimEmail(to: string, data: OrganiserInviteEmailData): Promise<void> {
  if (!getResend()) return;
  await sendOne(to, await buildOrganiserClaimEmail(data));
}
