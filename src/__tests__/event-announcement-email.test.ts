import { describe, it, expect } from "vitest";
import { buildEventAnnouncementEmail } from "@/lib/email";
import { announcementNotificationUserIds, announcementRecipients } from "@/lib/notify-event-announcement";
import { richTextToPlainText } from "@/lib/sanitize-html";

describe("event announcement email", () => {
  it("names the organiser, event and announcement, and links to Activity", async () => {
    const { subject, html, text } = await buildEventAnnouncementEmail(
      {
        athleteName: "Harper Jones",
        eventTitle: "Harbour 10K",
        organiserName: "Apex <Endurance>",
        announcementTitle: "Start times <changed>",
        body: "Line one.\n\nLine two.",
      },
      { siteUrl: "https://startlineau.com" },
    );

    expect(subject).toBe("Harbour 10K: Start times <changed>");
    expect(html).toContain("Hi Harper,");
    expect(html).toContain("Line one.");
    expect(html).toContain("Line two.");
    expect(html).toContain("https://startlineau.com/activity");
    expect(text).toContain("Line one.");
    // Organiser-controlled text is escaped.
    expect(html).toContain("Apex &lt;Endurance&gt;");
    expect(html).toContain("Start times &lt;changed&gt;");
  });
});

describe("announcementRecipients", () => {
  it("sends one email per address, even when a family entered several athletes", () => {
    const recipients = announcementRecipients([
      { athleteEmail: "harper@example.com", athleteName: "Harper Jones" },
      { athleteEmail: "HARPER@example.com ", athleteName: "Harper Jones" },
      { athleteEmail: "jade@example.com", athleteName: "Jade Nguyen" },
    ]);

    expect(recipients).toEqual([
      { email: "harper@example.com", name: "Harper Jones" },
      { email: "jade@example.com", name: "Jade Nguyen" },
    ]);
  });

  it("skips missing and malformed addresses", () => {
    const recipients = announcementRecipients([
      { athleteEmail: null, athleteName: "No Email" },
      { athleteEmail: "   ", athleteName: "Blank Email" },
      { athleteEmail: "not-an-address", athleteName: "Bad Email" },
      { athleteEmail: "real@example.com", athleteName: "Real Email" },
    ]);

    expect(recipients).toEqual([{ email: "real@example.com", name: "Real Email" }]);
  });
});

describe("announcementNotificationUserIds (#625)", () => {
  it("flags the announcement once per account that sees the entry in Activity", () => {
    const ids = announcementNotificationUserIds(
      [
        // Bought by a parent for a child with their own linked account.
        { userId: "parent", athleteUserId: "child", athleteEmail: "child@example.com" },
        // A second entry on the parent's account.
        { userId: "parent", athleteUserId: null, athleteEmail: "parent@example.com" },
        // Bought by a guest; the athlete has an account under that email.
        { userId: null, athleteUserId: null, athleteEmail: " Harper@Example.com " },
        // A guest with no account anywhere.
        { userId: null, athleteUserId: null, athleteEmail: "guest@example.com" },
      ],
      [
        { id: "harper", email: "harper@example.com" },
        { id: "child", email: "child@example.com" },
      ],
    );

    expect(ids.sort()).toEqual(["child", "harper", "parent"]);
  });

  it("is empty when no entrant has an account", () => {
    expect(
      announcementNotificationUserIds([{ userId: null, athleteUserId: null, athleteEmail: null }], []),
    ).toEqual([]);
  });
});

describe("richTextToPlainText", () => {
  it("keeps paragraph and list breaks and decodes entities", () => {
    expect(
      richTextToPlainText("<p>A &amp; B</p><ul><li>One</li><li>Two</li></ul>"),
    ).toBe("A & B\nOne\nTwo");
  });

  it("drops markup the allow-list refuses", () => {
    expect(
      richTextToPlainText('<p>Safe</p><script>alert(1)</script><img src=x onerror="alert(2)">'),
    ).toBe("Safe");
  });
});
