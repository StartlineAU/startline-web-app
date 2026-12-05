import { describe, expect, it } from "vitest";
import { render } from "@react-email/render";
import { RegistrationConfirmationEmail } from "@/emails/registration-confirmation";
import { WaitlistConfirmationEmail } from "@/emails/waitlist-confirmation";
import { ContactMessageEmail } from "@/emails/contact-message";
import { FeedbackSubmittedEmail } from "@/emails/feedback-submitted";
import { renderEmail } from "@/emails/render";
import {
  buildRegistrationConfirmationEmail,
  buildEventApprovedEmail,
  buildEventRejectedEmail,
  buildEventSubmittedForReviewEmail,
  buildReviewReportedEmail,
  buildTeamDetailsNeededEmail,
  buildFollowedOrganiserEventEmail,
  buildEventChangedEmail,
  buildEventEditPendingReviewEmail,
  buildEventEditDecisionEmail,
  buildRefundRequestEmail,
  buildRemovedFromEventEmail,
  buildRefundOverrideEmail,
  buildEventCancelledEmail,
  buildEventCancelledByStartlineEmail,
  buildEventFinishedEmail,
  buildEntryNotConfirmedEmail,
} from "@/lib/email";
import { formatEmailDate, formatEmailTime, googleCalendarUrl } from "@/lib/email-format";
import { formatEventPlace } from "@/lib/event-place";

// Every transactional email in the app goes through `render` from
// @react-email/render, which converts the HTML body to text with html-to-text.
// These tests cover both halves of that conversion, so an upgrade of either
// package is caught here rather than in a sent email.

const data = {
  eventId: "evt-42",
  eventName: "Green Valley Trail Run",
  eventDate: "Sun 15 Nov 2026",
  startTime: "7:00 AM",
  category: "21km",
  location: "Green Valley, NSW",
  bib: "1042",
  registrationFee: "$95.00",
  serviceFee: "$4.75",
  total: "$99.75",
  userEmail: "harper.jones@startline.test",
};

describe("registration confirmation email", () => {
  it("renders the HTML body", async () => {
    const html = await render(RegistrationConfirmationEmail(data));

    expect(html).toContain("Green Valley Trail Run");
    expect(html).toContain("$99.75");
    expect(html).toContain("harper.jones@startline.test");
  });

  it("renders a plain-text body", async () => {
    const text = await render(RegistrationConfirmationEmail(data), { plainText: true });

    expect(text).toContain("Green Valley Trail Run");
    expect(text).toContain("Green Valley, NSW");
    expect(text).toContain("#1042");
    expect(text).toContain("$99.75");
    expect(text).not.toContain("<");
  });

  // Issue #512: the email showed `2026-11-21`, `07:00` and `, Melbourne vic`.
  it("formats the stored date, time and place", async () => {
    const { subject, html, text } = await buildRegistrationConfirmationEmail({
      ...data,
      eventDate: "2026-11-21",
      startTime: "07:00",
      location: formatEventPlace({ venue: "", city: "Melbourne", state: "vic" }),
      category: "General admission",
    });

    expect(subject).toBe("You're registered for Green Valley Trail Run");
    expect(html).toContain("Sat, 21 Nov 2026");
    expect(html).toContain("7:00 AM");
    expect(html).toContain("Melbourne VIC");
    expect(html).not.toContain(", Melbourne");
    expect(html).toContain("General admission");
    expect(text).toContain("Sat, 21 Nov 2026");
  });

  it("offers a refund link for a paid entry, and none without one", async () => {
    const refundUrl = "https://startlineau.com/refunds?event=evt-1&t=tok";
    const html = await render(RegistrationConfirmationEmail({ ...data, refundUrl }));
    expect(html).toContain("Request a refund");
    expect(html).toContain("/refunds?event=evt-1&amp;t=tok");

    const without = await render(RegistrationConfirmationEmail(data));
    expect(without).not.toContain("Request a refund");
  });

  it("opens the ticket in Activity, and links to a calendar when there is a start time", async () => {
    const calendarUrl = googleCalendarUrl({
      title: data.eventName,
      startsAtUtc: new Date("2026-11-20T20:00:00Z"),
      endsAtUtc: new Date("2026-11-21T01:00:00Z"),
    });
    const html = await render(RegistrationConfirmationEmail({ ...data, calendarUrl }));

    expect(html).toContain("/activity?eventId=evt-42");
    expect(html).not.toContain("/events/evt-42");
    expect(html).toContain("Add to calendar");
    expect(html).toContain("calendar.google.com");

    const without = await render(RegistrationConfirmationEmail(data));
    expect(without).not.toContain("Add to calendar");
  });
});

describe("email formatting", () => {
  it("formats stored values and leaves anything else alone", () => {
    expect(formatEmailDate("2026-11-21")).toBe("Sat, 21 Nov 2026");
    expect(formatEmailDate("Sat, 21 Nov 2026")).toBe("Sat, 21 Nov 2026");
    expect(formatEmailDate(null)).toBeNull();
    expect(formatEmailTime("07:00")).toBe("7:00 AM");
    expect(formatEmailTime("18:30")).toBe("6:30 PM");
    expect(formatEmailTime("TBC")).toBe("TBC");
  });

  it("builds a calendar link from the UTC instants, or none without a start", () => {
    const url = googleCalendarUrl({
      title: "Harbour 10K",
      startsAtUtc: "2027-03-20T20:00:00.000Z",
      endsAtUtc: null,
      location: "Sydney NSW",
    });
    expect(url).toContain("dates=20270320T200000Z%2F20270320T210000Z");
    expect(url).toContain("text=Harbour+10K");
    expect(googleCalendarUrl({ title: "x", startsAtUtc: null })).toBeNull();
  });
});

// Every email, rendered the way it is sent. Guards the issue #512 regressions
// across the board: no SVG images (Gmail and Outlook drop them), no gradient
// CTA (Outlook paints nothing), the shared header and footer on every email.
const opts = { environment: "prod", siteUrl: "https://startlineau.com" };
const allEmails: [string, () => Promise<{ html: string; text: string }>][] = [
  ["registration", () => buildRegistrationConfirmationEmail({ ...data, eventDate: "2026-11-21", startTime: "07:00" })],
  ["approved", () => buildEventApprovedEmail("Harbour 10K", opts)],
  ["rejected", () => buildEventRejectedEmail("Harbour 10K", "Missing <course> map", opts)],
  ["submitted", () => buildEventSubmittedForReviewEmail(
    { eventId: "evt-1", eventTitle: "Harbour 10K", organiserName: "Apex", eventDate: "2027-03-21", city: "Sydney", state: "nsw", blocker: "No ABN on file" },
    opts,
  )],
  ["reported", () => buildReviewReportedEmail(
    { reviewTitle: "Great", reviewBody: "Loved it", reviewerName: "Harper", organiserName: "Apex", reason: "Spam", reportCount: 1 },
    opts,
  )],
  ["team details", () => buildTeamDetailsNeededEmail("harper@example.com", { buyerName: "Harper Jones", eventId: "evt-relay", eventTitle: "Harbour Relay", eventDate: "2027-03-21", teams: [{ name: "Fast Feet", size: 4, missing: 3 }] }, opts)],
  ["followed", () => buildFollowedOrganiserEventEmail("harper@example.com", { followerName: "Harper", organiserName: "Apex", eventTitle: "Harbour 10K", eventId: "evt-1", eventDate: "2027-03-21", city: "Sydney" }, opts)],
  ["changed", () => buildEventChangedEmail(
    { athleteName: "Harper", eventId: "evt-1", eventTitle: "Harbour 10K", organiserName: "Apex", changes: [{ label: "Start date", from: "14 Mar", to: "21 Mar" }] },
    opts,
  )],
  ["edit pending", () => buildEventEditPendingReviewEmail(
    { eventId: "evt-1", eventTitle: "Harbour 10K", organiserName: "Apex", changes: [{ label: "Venue", from: "A", to: "B" }] },
    opts,
  )],
  ["edit decision", () => buildEventEditDecisionEmail({ eventTitle: "Harbour 10K", approved: false, reason: "Too vague", eventUrl: "https://x.test/e" })],
  ["refund", () => buildRefundRequestEmail({ ticketId: "t1", athleteName: "Harper", athleteEmail: "h@x.test", eventTitle: "Harbour 10K", eventDate: "2027-03-21", reason: "Clash", eventUrl: "https://x.test/r", audience: "organiser", respondBy: new Date("2027-03-04T00:00:00Z") })],
  ["removed", () => buildRemovedFromEventEmail(
    { athleteName: "Harper", eventTitle: "Harbour 10K", organiserName: "Apex", reasonLabel: "Code of conduct", note: null, refundCents: 10540, noRefund: false, blocked: true },
    opts,
  )],
  ["finished", () => buildEventFinishedEmail(
    { eventId: "evt-1", eventTitle: "Harbour 10K", entries: 120, checkedIn: 104, withResults: 0 },
    opts,
  )],
  ["entry not confirmed", () => buildEntryNotConfirmedEmail(
    { athleteName: "Harper", eventId: "evt-1", eventTitle: "Harbour 10K", reason: "This event is sold out.", charged: false, amountCents: 10540 },
    opts,
  )],
  ["refund override", () => buildRefundOverrideEmail({ athleteName: "Harper", eventTitle: "Harbour 10K", organiserDecision: "declined", decision: "approved", note: "Date <moved>" })],
  ["waitlist", () => renderEmail(WaitlistConfirmationEmail())],
  ["contact", () => renderEmail(ContactMessageEmail({ name: "Harper", email: "h@x.test", subject: "Hi", message: "Line one\nLine <two>" }))],
  ["feedback", () => renderEmail(FeedbackSubmittedEmail({ reference: "SL-1234", type: "Bug", title: "Broken", details: "It broke", filenames: ["a.png"] }))],
];

describe.each(allEmails)("%s email", (_name, build) => {
  it("uses the shared layout and only email-safe assets", async () => {
    const { html, text } = await build();

    expect(html).toContain("/email/logo.png");
    expect(html).toContain("#B3E153");
    expect(html).not.toMatch(/<img[^>]+\.svg/);
    expect(html).not.toContain("linear-gradient");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("strava.com");
    expect(text.length).toBeGreaterThan(0);
    expect(text).not.toContain("<td");
  });
});

// #571: an athlete removed by the organiser is told why, and what happens to
// their money and to future entries.
describe("team details needed email", () => {
  it("opens the event's team places in Activity, not the bare Activity page (#622)", async () => {
    const { html, text } = await buildTeamDetailsNeededEmail(
      "harper@example.com",
      { buyerName: "Harper Jones", eventId: "evt-relay", eventTitle: "Harbour Relay", teams: [{ name: "Fast Feet", size: 4, missing: 3 }] },
      { siteUrl: "https://startlineau.com" },
    );

    expect(html).toContain("https://startlineau.com/activity?eventId=evt-relay&amp;details=team");
    expect(text).toContain("https://startlineau.com/activity?eventId=evt-relay&details=team");
  });
});

describe("removed from event email", () => {
  const base = {
    athleteName: "Harper Jones",
    eventTitle: "Harbour 10K",
    organiserName: "Apex",
    reasonLabel: "Ineligible (age, category, medical)",
    refundCents: 0,
    noRefund: false,
    blocked: false,
  };

  it("names the event, the organiser and the reason", async () => {
    const { subject, text } = await buildRemovedFromEventEmail(base, opts);
    expect(subject).toBe("You've been removed from Harbour 10K");
    expect(text).toContain("Hi Harper,");
    expect(text).toContain("Apex has removed your entry from Harbour 10K");
    expect(text).toContain("Ineligible (age, category, medical)");
    expect(text).not.toContain("Refund on its way");
    expect(text).not.toContain("Future entries");
  });

  it("states the refund amount when there is one", async () => {
    const { text } = await buildRemovedFromEventEmail({ ...base, refundCents: 10540 }, opts);
    expect(text).toContain("$105.40");
    expect(text).toContain("Refund on its way");
  });

  it("says when nothing is refunded, and when future entries are blocked", async () => {
    const { text } = await buildRemovedFromEventEmail({ ...base, noRefund: true, blocked: true }, opts);
    expect(text).toContain("No refund");
    expect(text).toContain("won't accept further entries");
  });

  it("explains a place handed to someone else, with no refund due", async () => {
    const { text } = await buildRemovedFromEventEmail({ ...base, teamName: "Rockets" }, opts);
    expect(text).toContain("Your place was passed on");
    expect(text).toContain("team Rockets");
    expect(text).not.toContain("Refund on its way");
  });

  it("includes the organiser's note only when given, escaped", async () => {
    const without = await buildRemovedFromEventEmail(base, opts);
    expect(without.text).not.toContain("Note from the organiser");
    const withNote = await buildRemovedFromEventEmail({ ...base, note: "Missed the <b>briefing</b>" }, opts);
    expect(withNote.text).toContain("Note from the organiser");
    expect(withNote.html).not.toContain("<b>briefing</b>");
  });
});

describe("escaping", () => {
  it("escapes values from organisers and the public", async () => {
    const rejected = await buildEventRejectedEmail("A & B", "Missing <course> map", opts);
    expect(rejected.html).toContain("A &amp; B");
    expect(rejected.html).toContain("Missing &lt;course&gt; map");

    const contact = await renderEmail(ContactMessageEmail({ name: "<b>x</b>", email: "h@x.test", subject: "Hi", message: "m" }));
    expect(contact.html).not.toContain("<b>x</b>");
  });

  it("formats dates on athlete and admin emails", async () => {
    const submitted = await buildEventSubmittedForReviewEmail(
      { eventId: "e", eventTitle: "T", organiserName: "O", eventDate: "2027-03-21", city: "Sydney", state: "nsw" },
      opts,
    );
    expect(submitted.html).toContain("Sun, 21 Mar 2027");
    expect(submitted.html).toContain("Sydney NSW");
  });
});

describe("account security notice", () => {
  it("names the change and how to get help, escaping what it is given", async () => {
    const { buildAccountSecurityNoticeEmail } = await import("@/lib/email");
    const email = await buildAccountSecurityNoticeEmail("Your sign-in email was changed to <b>x@example.com</b>.");
    expect(email.subject).toMatch(/security change/i);
    expect(email.text).toContain("Your sign-in email was changed to");
    expect(email.text).toContain("admin@startlineau.com");
    expect(email.html).not.toContain("<b>x@example.com</b>");
  });
});

describe("organiser invitation", () => {
  it("names the organisation and links to the invitation", async () => {
    const { buildOrganiserInviteEmail } = await import("@/lib/email");
    const email = await buildOrganiserInviteEmail({
      organisationName: "Apex Endurance Events",
      inviteUrl: "https://organiser.startlineau.com/organiser/invite?token=abc",
      expiresInDays: 7,
    });
    expect(email.subject).toContain("Apex Endurance Events");
    expect(email.html).toContain("https://organiser.startlineau.com/organiser/invite?token=abc");
    expect(email.text).toMatch(/Nothing changes unless you accept/);
  });
});

describe("event cancelled", () => {
  it("tells a paid entrant what is coming back", async () => {
    const email = await buildEventCancelledEmail({ eventId: "evt-1", eventTitle: "Harbour 10K", eventDate: null, refundCents: 5495, reason: null });
    expect(email.text).toContain("$54.95");
    expect(email.text).toMatch(/refund/i);
  });

  it("does not mention a refund to a free entrant", async () => {
    const email = await buildEventCancelledEmail({ eventId: "evt-1", eventTitle: "Harbour 10K", eventDate: null, refundCents: 0, reason: null });
    expect(email.text).toContain("your entry has been cancelled");
    expect(email.text).not.toMatch(/refund/i);
  });

  it("links to the cancelled event, not the Activity page (#596)", async () => {
    const email = await buildEventCancelledEmail({ eventId: "evt 1", eventTitle: "Harbour 10K", eventDate: null, refundCents: 5495, reason: null });
    expect(email.html).toContain("/events/evt%201");
    expect(email.html).not.toContain("/activity");
    expect(email.text).toMatch(/view cancelled event/i);
  });
});

describe("event finished email (#561)", () => {
  it("links the organiser to the event's dashboard and asks for results", async () => {
    const { html, text, subject } = await buildEventFinishedEmail(
      { eventId: "evt-1", eventTitle: "Harbour 10K", entries: 120, checkedIn: 104, withResults: 30 },
      opts,
    );
    expect(subject).toBe('"Harbour 10K" has finished');
    expect(html).toContain("/organiser/events/evt-1/dashboard");
    expect(text).toContain("Enter results");
    expect(text).toContain("30 of 120");
    expect(text).toContain("104");
  });

  it("does not ask for results once they are all posted", async () => {
    const { text } = await buildEventFinishedEmail(
      { eventId: "evt-1", eventTitle: "Harbour 10K", entries: 2, checkedIn: 0, withResults: 2 },
      opts,
    );
    expect(text).not.toContain("Enter results");
    expect(text).not.toContain("Checked in");
  });
});

describe("event cancelled by Startline, to the organisation (#636)", () => {
  const cancelled = {
    eventId: "evt-1",
    eventTitle: "Harbour 10K",
    eventDate: "2027-03-21",
    reason: "The venue lost its permit.",
    effect: "Every athlete who paid is refunded everything they paid, booking fee included.",
    paidEntries: 2,
    refundCents: 21080,
    releasedEntries: 1,
  };

  it("gives the reason, the refund effect and the totals", async () => {
    const email = await buildEventCancelledByStartlineEmail(cancelled);
    expect(email.subject).toBe('Startline cancelled your event "Harbour 10K"');
    expect(email.text).toContain("The venue lost its permit.");
    expect(email.text).toContain("booking fee included");
    expect(email.text).toContain("2 paid entries, $210.80 in all");
    expect(email.html).toContain("/organiser/events/evt-1");
  });

  it("says where to ask when no reason was recorded", async () => {
    const email = await buildEventCancelledByStartlineEmail({ ...cancelled, reason: null });
    expect(email.text).toMatch(/No reason was recorded\. Contact .+@.+ to ask\./);
  });

  it("attributes the athletes' reason to Startline", async () => {
    const email = await buildEventCancelledEmail({
      eventId: "evt-1", eventTitle: "Harbour 10K", eventDate: null, refundCents: 5495, reason: "Weather.", cancelledBy: "admin",
    });
    expect(email.text).toMatch(/from startline/i);
    expect(email.text).not.toMatch(/from the organiser/i);
  });
});

describe("receipt itemises the refund (#492)", () => {
  it("shows the ticket, booking fee and total with what comes back of each", async () => {
    const text = await render(
      RegistrationConfirmationEmail({
        ...data,
        refundNotes: {
          ticket: "If you cancel: a share back under the refund policy below. If the event is cancelled: all of it.",
          fee: "Not refunded if you cancel. If the event is cancelled: all of it.",
          total: "All $99.75 comes back if the event is cancelled.",
        },
      }),
      { plainText: true },
    );
    expect(text).toMatch(/ticket/i);
    expect(text).toMatch(/booking fee/i);
    expect(text).toContain("a share back under the refund policy below");
    expect(text).toContain("Not refunded if you cancel");
    expect(text).toContain("All $99.75 comes back if the event is cancelled.");
  });
});

describe("entry not confirmed (#569)", () => {
  const base = {
    athleteName: "Harper Jones",
    eventId: "evt 1",
    eventTitle: "Harbour 10K",
    reason: "This event is sold out.",
    amountCents: 10540,
  };

  it("tells an athlete whose hold was released that they were not charged", async () => {
    const email = await buildEntryNotConfirmedEmail({ ...base, charged: false });
    expect(email.subject).toMatch(/haven't been charged/i);
    expect(email.text).toContain("This event is sold out.");
    expect(email.text).toContain("$105.40");
    expect(email.text).toMatch(/released/i);
    expect(email.text).not.toMatch(/refund/i);
    expect(email.html).toContain("/events/evt%201");
  });

  it("tells an athlete who was charged that a refund is on its way", async () => {
    const email = await buildEntryNotConfirmedEmail({ ...base, charged: true });
    expect(email.subject).toMatch(/refund/i);
    expect(email.text).toMatch(/refund on its way/i);
    expect(email.text).not.toMatch(/haven't been charged/i);
  });
});
